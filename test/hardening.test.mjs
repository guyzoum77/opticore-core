// Hardening regression tests (CORS, security headers, crash exit, .env precedence, masked request logs, raw bodies),
// run against the BUILT package (dist/).
//
// Run:  npm run build && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const distEntry = path.resolve(here, "../dist/index.mjs");
const core = await import(distEntry);

async function freePort() {
    const srv = net.createServer();
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const { port } = srv.address();
    await new Promise((resolve) => srv.close(resolve));
    return port;
}

/**
 * Runs an ES module script in a scratch directory holding `envFile` as .env; resolves with its exit code and its
 * stdout + stderr (colours stripped).
 */
async function runScript(script, { envFile = "", env = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opticore-core-hardening-"));
    fs.writeFileSync(path.join(dir, ".env"), envFile);
    const childEnv = { ...process.env, ...env };
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete childEnv[key];
    }
    try {
        return await new Promise((resolve, reject) => {
            const child = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, env: childEnv });
            let out = "";
            child.stdout.on("data", (d) => { out += d; });
            child.stderr.on("data", (d) => { out += d; });
            const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("timeout:\n" + out)); }, 20_000);
            child.on("exit", (code) => { clearTimeout(timer); resolve({ code, output: out.replace(/\x1b\[[0-9;]*m/g, "") }); });
        });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

function resultOf(output) {
    const line = output.split("\n").find((l) => l.startsWith("RESULT"));
    assert.ok(line, "the child produced a result:\n" + output);
    return JSON.parse(line.slice("RESULT".length));
}

/** A CoreApplication built with `ctorArgs` (source code) serving GET /ping; the script then runs `probe` (source code). */
async function withCoreApp(ctorArgs, probe, envFileExtra = "", env = {}) {
    const port = await freePort();
    return runScript(`
        const { CoreApplication, express } = await import(${JSON.stringify(distEntry)});
        const router = express.Router();
        router.get("/", (req, res) => res.json({ ok: true }));
        let app;
        try {
            app = new CoreApplication(express(), ${ctorArgs});
        } catch (error) {
            process.stdout.write("RESULT" + JSON.stringify({ thrown: error.message }) + "\\n");
            process.exit(0);
        }
        const server = app.onStartServer([{ featureRoute: [{ path: "/ping", handler: router }] }]);
        server.once("listening", async () => {
            const base = "http://127.0.0.1:${port}";
            const result = await (async () => { ${probe} })();
            process.stdout.write("RESULT" + JSON.stringify(result) + "\\n");
            process.exit(0);
        });
    `, { envFile: `APP_HOST=127.0.0.1\nAPP_PORT=${port}\n${envFileExtra}`, env });
}

/* ------------------------------------------------------------------ CORS */

test("no CORS header is sent when corsOriginOptions is not given", async () => {
    const { output } = await withCoreApp("", `
        const res = await fetch(base + "/ping", { headers: { origin: "https://evil.example" } });
        const preflight = await fetch(base + "/ping", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
        return { status: res.status, acao: res.headers.get("access-control-allow-origin"), preflight: preflight.headers.get("access-control-allow-origin") };
    `);
    const result = resultOf(output);
    assert.equal(result.status, 200);
    assert.equal(result.acao, null);
    assert.equal(result.preflight, null);
});

test("CORS with an exact origin list and credentials answers the listed origin only", async () => {
    const { output } = await withCoreApp(`{ origin: ["https://app.example"], credentials: true }`, `
        const good = await fetch(base + "/ping", { headers: { origin: "https://app.example" } });
        const bad = await fetch(base + "/ping", { headers: { origin: "https://evil.example" } });
        return { good: good.headers.get("access-control-allow-origin"), bad: bad.headers.get("access-control-allow-origin") };
    `);
    assert.deepEqual(resultOf(output), { good: "https://app.example", bad: null });
});

for (const [label, origin] of [
    ["origin: true (reflected)", "true"],
    ["origin: \"*\"", "\"*\""],
    ["no origin (cors defaults to *)", "undefined"],
    ["a catch-all RegExp", "/.*/"],
    ["a list holding a catch-all RegExp", "[\"https://app.example\", /^https?:\\/\\//]"],
]) {
    test(`credentials: true with ${label} is refused at start`, async () => {
        const { output } = await withCoreApp(`{ origin: ${origin}, credentials: true }`, "return {};");
        assert.match(resultOf(output).thrown ?? "", /credentials: true/);
    });
}

test("credentials: true with an anchored RegExp is accepted", async () => {
    const { output } = await withCoreApp(`{ origin: /^https:\\/\\/[a-z]+\\.app\\.example$/, credentials: true }`, `
        const res = await fetch(base + "/ping", { headers: { origin: "https://eu.app.example" } });
        return { acao: res.headers.get("access-control-allow-origin") };
    `);
    assert.deepEqual(resultOf(output), { acao: "https://eu.app.example" });
});

/* ------------------------------------------------------------------ security headers */

test("default security headers are sent, HSTS only in production, and they can be overridden", async () => {
    const probe = `
        const res = await fetch(base + "/ping");
        return Object.fromEntries(["x-content-type-options", "x-frame-options", "content-security-policy", "referrer-policy", "strict-transport-security", "x-powered-by"].map((h) => [h, res.headers.get(h)]));
    `;
    const dev = resultOf((await withCoreApp("", probe, "", { NODE_ENV: "development" })).output);
    assert.equal(dev["x-content-type-options"], "nosniff");
    assert.equal(dev["x-frame-options"], "SAMEORIGIN");
    assert.match(dev["content-security-policy"], /frame-ancestors 'self'/);
    assert.equal(dev["referrer-policy"], "no-referrer");
    assert.equal(dev["strict-transport-security"], null);
    assert.equal(dev["x-powered-by"], null);

    const prod = resultOf((await withCoreApp("", probe, "", { NODE_ENV: "production" })).output);
    assert.equal(prod["strict-transport-security"], "max-age=31536000");

    const overridden = resultOf((await withCoreApp(`undefined, { "x-frame-options": false, "Referrer-Policy": "same-origin" }`, probe)).output);
    assert.equal(overridden["x-frame-options"], null);
    assert.equal(overridden["referrer-policy"], "same-origin");
    assert.equal(overridden["x-content-type-options"], "nosniff");

    const none = resultOf((await withCoreApp(`undefined, false`, probe)).output);
    assert.equal(none["x-content-type-options"], null);
});

test("defaultSecurityHeaders and resolveSecurityHeaders are exported", () => {
    assert.equal(core.defaultSecurityHeaders({ NODE_ENV: "production" })["Strict-Transport-Security"], "max-age=31536000");
    assert.deepEqual(core.resolveSecurityHeaders(false), []);
});

/* ------------------------------------------------------------------ routes mounted before listening */

test("the routes and the error handler are mounted before the server listens", async () => {
    const port = await freePort();
    const { output } = await runScript(`
        const { CoreApplication, express } = await import(${JSON.stringify(distEntry)});
        const router = express.Router();
        router.get("/", () => { throw new Error("secret detail"); });
        const app = new CoreApplication(express());
        const server = app.onStartServer([{ featureRoute: [{ path: "/boom", handler: router }] }]);
        // inspected synchronously, before "listening": the routes and the error handler are already in the stack
        const stack = app.expressApp.router.stack;
        const result = { listeningYet: server.listening, layers: stack.length, lastIsErrorHandler: stack.at(-1).handle.length === 4 };
        process.stdout.write("RESULT" + JSON.stringify(result) + "\\n");
        process.exit(0);
    `, { envFile: `APP_HOST=127.0.0.1\nAPP_PORT=${port}\n` });
    const result = resultOf(output);
    assert.equal(result.listeningYet, false);
    assert.equal(result.lastIsErrorHandler, true);
});

/* ------------------------------------------------------------------ crash: log, shutdown tasks, exit(1) */

for (const [label, trigger] of [
    ["an uncaught exception", `setTimeout(() => { throw new Error("boom"); }, 10);`],
    ["an unhandled rejection", `setTimeout(() => { Promise.reject(new Error("boom")); }, 10);`],
]) {
    test(`${label} runs the shutdown tasks then exits with 1`, async () => {
        const { code, output } = await runScript(`
            const { CoreApplication, SShutdown, express } = await import(${JSON.stringify(distEntry)});
            new CoreApplication(express());
            SShutdown.register(async () => { process.stdout.write("SHUTDOWN-TASK-RAN\\n"); });
            ${trigger}
            setInterval(() => {}, 1000); // keeps the process alive: only the crash handler can end it
        `);
        assert.equal(code, 1, output);
        assert.match(output, /SHUTDOWN-TASK-RAN/);
    });
}

test("a shutdown task that never settles does not keep the crashed process alive", async () => {
    const started = Date.now();
    const { code, output } = await runScript(`
        const { CoreApplication, SShutdown, express } = await import(${JSON.stringify(distEntry)});
        new CoreApplication(express());
        SShutdown.register(() => new Promise(() => {}));
        setTimeout(() => { throw new Error("boom"); }, 10);
        setInterval(() => {}, 1000);
    `);
    assert.equal(code, 1, output);
    assert.ok(Date.now() - started < 15_000);
});

/* ------------------------------------------------------------------ .env never overrides the environment */

test(".env never replaces a variable the process already has, and keeps values holding a #", async () => {
    const { output } = await runScript(`
        const { UtilityUtils } = await import(${JSON.stringify(distEntry)});
        new UtilityUtils().getServerRunningMode("development", "production");
        process.stdout.write("RESULT" + JSON.stringify({
            nodeEnv: process.env.NODE_ENV,
            secret: process.env.API_SECRET,
            quoted: process.env.DB_PASS,
            fresh: process.env.ONLY_IN_FILE,
        }) + "\\n");
    `, {
        envFile: `NODE_ENV=development\nAPI_SECRET=from-file\nDB_PASS="ab#cd"\nONLY_IN_FILE=yes # comment\n`,
        env: { NODE_ENV: "production", API_SECRET: "from-orchestrator", DB_PASS: undefined, ONLY_IN_FILE: undefined },
    });
    assert.deepEqual(resultOf(output), { nodeEnv: "production", secret: "from-orchestrator", quoted: "ab#cd", fresh: "yes" });
});

/* ------------------------------------------------------------------ request logs */

test("sensitive query parameters and params are masked", () => {
    assert.equal(
        core.maskSensitiveUrl("/reset?token=abc123&lang=fr&access_token=xyz&password=p%40ss&author=bob#frag"),
        "/reset?token=***&lang=fr&access_token=***&password=***&author=bob#frag"
    );
    assert.equal(core.maskSensitiveUrl("/plain/path"), "/plain/path");
    assert.deepEqual(
        core.maskSensitiveValues({ api_key: "k", page: "2", nested: { refreshToken: "r" }, code: "c" }),
        { api_key: "***", page: "2", nested: { refreshToken: "***" }, code: "***" }
    );
});

test("the request log never contains a token from the query string", async () => {
    const { output } = await runScript(`
        const { requestCallsEvent } = await import(${JSON.stringify(distEntry)});
        const req = { method: "GET", originalUrl: "/reset?token=SuperSecretResetToken&lang=fr", query: { token: "SuperSecretResetToken", lang: "fr" }, params: {} };
        requestCallsEvent(req, { statusCode: 200 }, "127.0.0.1", 3000, "now");
        setTimeout(() => process.exit(0), 100);
    `);
    assert.match(output, /\/reset\?token=\*\*\*&lang=fr/);
    assert.ok(!output.includes("SuperSecretResetToken"), output);
});

/* ------------------------------------------------------------------ raw body parser */

test("the raw body parser hands over the exact bytes received (webhook HMACs stay valid)", async () => {
    const { express, rawBodyParserType } = core;
    const app = express();
    app.use(rawBodyParserType({ type: "application/octet-stream" }));
    app.post("/", (req, res) => res.json({
        isBuffer: Buffer.isBuffer(req.body),
        hex: req.body.toString("hex"),
        hmac: crypto.createHmac("sha256", "k").update(req.body).digest("hex"),
    }));
    const payload = Buffer.from([0xff, 0x00, 0x80, 0xc3, 0x28, 0xe2, 0x82, 0xac, 0xfe]);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/`, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: payload,
        });
        const json = await res.json();
        assert.equal(json.isBuffer, true);
        assert.equal(json.hex, payload.toString("hex"));
        assert.equal(json.hmac, crypto.createHmac("sha256", "k").update(payload).digest("hex"));
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
