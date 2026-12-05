/** What replaces a sensitive value in the logs. */
export const MASKED_VALUE: string = "***";

/**
 * Parameter names whose value must never reach a log: tokens (reset, access, refresh, id), passwords, secrets, API
 * keys, signatures, OAuth codes, sessions, OTPs.
 */
const SENSITIVE_NAME: RegExp = /pass|pwd|secret|token|api[-_]?key|^key$|auth(?!or)|^sig$|signature|session|jwt|^code$|(^|[-_])otp($|[-_])|credential|nonce/i;

/**
 * Whether the parameter `name` holds a secret.
 *
 * @param name
 */
export const isSensitiveName = (name: string): boolean => SENSITIVE_NAME.test(name);

/**
 * The URL (path + query string) with the value of every sensitive query parameter replaced by `***`:
 * `/reset?token=abc&lang=fr` → `/reset?token=***&lang=fr`. The rest is kept as is.
 *
 * @param url
 */
export function maskSensitiveUrl(url: unknown): string {
    const value: string = typeof url === "string" ? url : String(url ?? "");
    const queryStart: number = value.indexOf("?");
    if (queryStart === -1) {
        return value;
    }
    const hashStart: number = value.indexOf("#", queryStart);
    const query: string = value.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart);
    const masked: string = query.split("&").map((pair: string): string => {
        const equal: number = pair.indexOf("=");
        if (equal === -1) {
            return pair;
        }
        let name: string = pair.slice(0, equal);
        try { name = decodeURIComponent(name.replace(/\+/g, " ")); } catch { /* keep the raw name */ }
        return isSensitiveName(name) ? `${pair.slice(0, equal)}=${MASKED_VALUE}` : pair;
    }).join("&");
    return value.slice(0, queryStart + 1) + masked + (hashStart === -1 ? "" : value.slice(hashStart));
}

/**
 * A copy of `values` (a parsed query string, route params) with every sensitive value replaced by `***`, nested
 * objects included.
 *
 * @param values
 */
export function maskSensitiveValues(values: unknown, depth: number = 0): unknown {
    if (values === null || typeof values !== "object" || depth > 5) {
        return values;
    }
    if (Array.isArray(values)) {
        return values.map((item: unknown): unknown => maskSensitiveValues(item, depth + 1));
    }
    const result: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(values as Record<string, unknown>)) {
        result[name] = isSensitiveName(name) ? MASKED_VALUE : maskSensitiveValues(value, depth + 1);
    }
    return result;
}
