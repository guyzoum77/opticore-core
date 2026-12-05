/**
 * Turns the received body into `req.body`: `rawBody` is the body decoded as UTF-8, `buffer` the bytes as received
 * (what a binary parser — raw, webhooks checking an HMAC — must use).
 */
export type ParseFunctionType = (rawBody: string, buffer: Buffer) => any;