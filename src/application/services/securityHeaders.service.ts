/**
 * The security headers set on every response — by name, the value to send, or `false` to send none.
 */
export type TSecurityHeaders = Record<string, string | false>;

/** One year: the HSTS lifetime recommended for production. */
const HSTS_MAX_AGE_SECONDS: number = 31_536_000;

const isProduction = (env: NodeJS.ProcessEnv = process.env): boolean => /^prod(uction)?$/i.test((env.NODE_ENV ?? "").trim());

/**
 * The defaults (same as opticore-webApp):
 *
 * - `X-Content-Type-Options: nosniff` — a browser never runs an upload or a JSON answer as a script or a page;
 * - `X-Frame-Options: SAMEORIGIN` and CSP `frame-ancestors 'self'` — no other site can frame the app (clickjacking);
 * - CSP `base-uri 'self'; object-src 'none'` — no `<base>` hijacking, no plugins; scripts and styles are left to
 *   the app, a stricter policy is one override away;
 * - `Referrer-Policy: no-referrer` — URLs (tokens in a query string...) never leak to another site;
 * - `Strict-Transport-Security` — in production only (NODE_ENV=production). `includeSubDomains` is not set: the
 *   framework cannot know that every sub-domain serves HTTPS.
 *
 * @param env
 */
export const defaultSecurityHeaders = (env: NodeJS.ProcessEnv = process.env): TSecurityHeaders => ({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "base-uri 'self'; object-src 'none'; frame-ancestors 'self'",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": isProduction(env) ? `max-age=${HSTS_MAX_AGE_SECONDS}` : false,
});

/**
 * The headers to send: the defaults, with `overrides` applied over them (`false` removes one). `false` as a whole
 * sends none.
 *
 * @param overrides
 * @param env
 */
export const resolveSecurityHeaders = (overrides?: TSecurityHeaders | false, env: NodeJS.ProcessEnv = process.env): [string, string][] => {
    if (overrides === false) {
        return [];
    }
    // header names are case-insensitive: "x-frame-options: false" removes the default "X-Frame-Options"
    const merged: Map<string, [string, string | false]> = new Map();
    for (const [name, value] of [...Object.entries(defaultSecurityHeaders(env)), ...Object.entries(overrides ?? {})]) {
        merged.set(name.toLowerCase(), [name, value]);
    }
    return [...merged.values()].filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "");
};
