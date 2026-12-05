import "reflect-metadata";
import {IncomingMessage, ServerResponse, Server as serverWebApp} from "node:http";
import corsOrigin, {CorsOptions} from "cors";
import express from "express";
import {
    eventErrorOnListeningServer,
    eventName,
    eventProcessHandler,
    ExceptionHandlerError as ErrorHandler,
    getEnvVariable,
    requestCallsEvent,
    UtilityUtils,
    currentDate, IRouteDefinition, HttpStatusCodesConstant as status, LogMessageUtils
} from "../index";
import StackTraceError from "./handlers/errors/base/stackTraceError";
import {coreListenerEventLoaderModuleService} from "@/application/services/coreListenerEvent.service";
import {KernelModuleType} from "./types/kernelModule.type";
import {maskSensitiveUrl} from "./utils/maskSensitive.utils";
import {resolveSecurityHeaders, TSecurityHeaders} from "@/application/services/securityHeaders.service";



export class CoreApplication {
    private serverUtility: UtilityUtils = new UtilityUtils();
    private expressApp = express();
    private readonly routerExpressApp: express.Application;
    private readonly port: number;
    private readonly host: string;

    /**
     * @param app
     * @param corsOriginOptions CORS is only mounted when given (see `mountCors`).
     * @param securityHeaders overrides of the default security headers (`false` for one header removes it, `false`
     *        as a whole sends none) — see `defaultSecurityHeaders()`.
     */
    constructor(app: express.Application, corsOriginOptions?: Partial<CorsOptions> | null, securityHeaders?: TSecurityHeaders | false) {
        this.port = Number(getEnvVariable.appPort);
        this.host = getEnvVariable.appHost;
        this.routerExpressApp = app;

        this.applySecurityDefaults(securityHeaders);
        this.expressApp.use(express.json());
        this.expressApp.use(express.raw());
        this.expressApp.use(express.text());
        this.expressApp.use(express.urlencoded({ extended: true }));
        this.mountCors(corsOriginOptions);

        this.stackTraceErrorHandling();
    }

    /**
     * Mounts the routes and the error handler, THEN listens: a mounting failure throws and the server never starts.
     * (They used to be mounted in the `listen` callback, an error was only logged and the server kept answering
     * without its routes and without the error handler — Express's own printing the stack trace in HTML.)
     *
     * @param routers
     */
    public onStartServer(routers: { featureRoute: IRouteDefinition[] }[]) {
        if (this.host === "" && this.port === 0) {
            eventErrorOnListeningServer.hostPortUndefined();
        } else if (this.host === "") {
            eventErrorOnListeningServer.hostUndefined();
        } else if (this.port === 0) {
            eventErrorOnListeningServer.portUndefined();
        }

        try {
            this.registerRoutes(routers);
        } catch (err: any) {
            const stackTrace: StackTraceError = this.traceError(err.message, "Error", status.NOT_ACCEPTABLE);
            LogMessageUtils.error("Routes registration", "Error", stackTrace.stack, err.message, status.NOT_ACCEPTABLE);
            throw err;
        }

        // Express 5 also calls the callback with the error when the server cannot listen (EADDRINUSE...): the error
        // is reported by the server's "error" listener.
        return this.expressApp.listen(this.port, this.host, (): void => {});
    }

    public onListeningOnServerEvent(serverWeb: serverWebApp, kernelModule: KernelModuleType): void {
        serverWeb.on(eventName.error, (err: Error): void => {
            eventErrorOnListeningServer.onEventError(err);
        }).on(eventName.close, (): void => {
            eventErrorOnListeningServer.serverClosing();
        }).on(eventName.drop, (): void => {
            eventErrorOnListeningServer.dropNewConnection();
        }).on(eventName.listening, (): void => {
            this.infoWebApp();
            coreListenerEventLoaderModuleService(kernelModule);
        });
    }

    public onRequestOnServerEvent(serverWeb: serverWebApp): void {
        serverWeb.on(eventName.request, (req: IncomingMessage, res: ServerResponse): void => {
            requestCallsEvent(req, res, this.host, this.port, currentDate);
        });
    }

    public kernelModules(registerRouter: { featureRoute: IRouteDefinition[] }[], dbConnection: () => void): KernelModuleType {
       return [registerRouter, dbConnection] as KernelModuleType
    }

    /**
     * Mounts every feature router on its path, then the last-resort error handler.
     * Paths follow Express 5 (path-to-regexp 8) syntax: a legacy pattern such as `*`, `/:id?` or `/(.*)` is
     * refused with an error naming the route and the Express 5 equivalent (`/*splat`, `{/:id}`).
     */
    private registerRoutes(allFeatureRoutes: { featureRoute: IRouteDefinition[] }[]) {
        allFeatureRoutes.forEach((router) => {
            router.featureRoute.forEach((route) => {
                try {
                    this.expressApp.use(route.path, route.handler);
                } catch (error: any) {
                    throw new TypeError(
                        `Invalid route path "${String(route.path)}" for Express 5: ${error?.message}. ` +
                        `Use "/*splat" instead of "*", "{/:param}" instead of "/:param?", and no inline regular expressions.`
                    );
                }
            });
        });
        this.expressApp.use(CoreApplication.errorHandler);
    }

    /**
     * Last-resort error handler, registered after the feature routes.
     * Express' default handler prints the stack trace in the response whenever NODE_ENV is not
     * "production" (including when it is unset); this one never returns stacks or internal
     * messages, except for client errors (4xx) raised by body parsers, and only logs the details.
     */
    private static errorHandler(err: any, req: express.Request, res: express.Response, next: express.NextFunction): void {
        if (res.headersSent) {
            next(err);
            return;
        }
        const httpStatus: number = Number(err?.status ?? err?.statusCode);
        const isClientError: boolean = Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus < 500;
        const responseStatus: number = isClientError ? httpStatus : status.INTERNAL_SERVER_ERROR;
        if (!isClientError) {
            console.error(`[CoreApplication] ${req.method} ${maskSensitiveUrl(req.originalUrl)} failed:`, err);
        }
        res.status(responseStatus).json({
            errorMessage: isClientError && err?.expose !== false ? String(err?.message ?? "Bad Request") : "Internal Server Error",
            responseStatus: responseStatus
        });
    }
    /**
     * Hardening applied to every response, ahead of any parser or route: no `X-Powered-By: Express` banner
     * (fingerprinting) and the security headers of `securityHeaders.service` (nosniff, anti-framing, referrer policy,
     * HSTS in production...).
     *
     * @param overrides
     * @private
     */
    private applySecurityDefaults(overrides?: TSecurityHeaders | false): void {
        this.expressApp.disable("x-powered-by");
        const headers: [string, string][] = resolveSecurityHeaders(overrides);
        this.expressApp.use((req: express.Request, res: express.Response, next: express.NextFunction): void => {
            for (const [name, value] of headers) {
                res.setHeader(name, value);
            }
            next();
        });
    }

    /**
     * CORS only when the app asks for it: without `corsOriginOptions`, no CORS header is sent and browsers keep the
     * API to its own origin. (It used to be `cors()` with its defaults — `Access-Control-Allow-Origin: *` — so any
     * site could read the answers of every route not behind a login, intranet APIs included.)
     *
     * Refused at start: `credentials: true` with an origin that lets any site in — `origin` missing, `true` (reflect
     * the request's origin), `"*"`, or a RegExp matching an unrelated origin — i.e. any site acting as the logged-in
     * user. With credentials, list the exact origins (or pass a function that checks them).
     *
     * @param options
     * @private
     */
    private mountCors(options?: Partial<CorsOptions> | null): void {
        if (!options) {
            return;
        }
        if (options.credentials === true && CoreApplication.allowsAnyOrigin(options.origin)) {
            throw new Error("corsOriginOptions: `credentials: true` with an origin that accepts any site (missing, `true`, `\"*\"` or a catch-all RegExp) lets any site send requests with the user's cookies — list the allowed origins instead.");
        }
        this.expressApp.use(corsOrigin(options));
    }

    /**
     * Whether the CORS `origin` option accepts any site. A RegExp is probed with an origin no app allows.
     *
     * @param origin
     * @private
     */
    private static allowsAnyOrigin(origin: CorsOptions["origin"]): boolean {
        const probe: string = "https://opticore-cors-probe.invalid";
        const allowsAny = (value: unknown): boolean =>
            value === true || value === "*" || (value instanceof RegExp && new RegExp(value.source, value.flags.replace(/[gy]/g, "")).test(probe));
        if (origin === undefined || origin === null) {
            return true;
        }
        return Array.isArray(origin) ? origin.some(allowsAny) : allowsAny(origin);
    }

    private stackTraceErrorHandling(): void {
        eventProcessHandler();
    }
    private infoWebApp(): void {
        this.serverUtility.infoServer(
            this.serverUtility.getVersions().nodeVersion,
            this.serverUtility.getProjectInfo().startingTime,
            getEnvVariable.appHost,
            Number(getEnvVariable.appPort),
            this.serverUtility.getUsageMemory().rss,
            this.serverUtility.getUsageMemory().heapUsed,
            this.serverUtility.getUsageMemory().user,
            this.serverUtility.getUsageMemory().system
        );
    }
    private traceError(props: string, name: string, status: number): StackTraceError {
        return new ErrorHandler(props, name, status, true);
    }
}