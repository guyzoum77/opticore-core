import express from "express";
import {bodyParserMiddleware} from "../middleware/bodyParser.middleware";
import {BodyParserOptionsInterface} from "../interfaces/bodyParserOptions.interface";

/**
 *
 * @param options
 *
 * Use by this: rawBodyParserType({ type: 'application/vnd.custom-type' })
 *
 * It returns the middleware (older versions returned nothing, which made it unusable).
 * Bodies larger than `options.limit` bytes (default 100 KiB) are rejected with 413.
 * `req.body` is the Buffer of the bytes received, untouched (it used to go through a UTF-8 decoding and back to
 * "binary", which replaced every non UTF-8 byte and broke binary payloads and webhook HMACs).
 *
 * in express, it can be used like this: app.use(rawBodyParserType({ type: 'application/vnd.custom-type' }));
 *
 */
export function rawBodyParserType(options: BodyParserOptionsInterface): express.RequestHandler {
    return bodyParserMiddleware((_rawBody: string, buffer: Buffer) => buffer, options);
}