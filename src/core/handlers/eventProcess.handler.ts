import express, {Express} from "express";
import process from 'node:process';
import EventEmitter from "node:events";
import {eventName, event} from "../../index";
import {ServerListenEventError} from "@/errors/serverListen.event.error";
import {SShutdown} from "@/application/services/shutdown.service";

/** How long the shutdown tasks get after an uncaught exception or an unhandled rejection, before the process exits. */
export const CRASH_SHUTDOWN_TIMEOUT_MS: number = 3_000;

/** Module-wide: every CoreApplication installs its own listeners, the exit is started once. */
let exitingOnCrash: boolean = false;

/**
 * An uncaught exception (or an unhandled rejection, which Node treats the same way since v15) leaves the process in an
 * unknown state — a transaction half done, a lock never released: the shutdown tasks registered with
 * `SShutdown.register()` get `CRASH_SHUTDOWN_TIMEOUT_MS`, then the process exits with 1 and its manager (pm2,
 * Kubernetes, systemd...) starts a clean one. It used to be logged only, and the server kept answering in that state.
 */
function exitAfterCrash(): void {
    if (exitingOnCrash) {
        return;
    }
    exitingOnCrash = true;
    process.exitCode = 1;
    SShutdown.runThen((): void => process.exit(1), CRASH_SHUTDOWN_TIMEOUT_MS);
}

/**
 *
 */
export function eventProcessHandler(): void {
    const errorEmitter = new EventEmitter();
    const app: Express = express();

    /**
     * Listener for error events
     */
    errorEmitter.on(eventName.error, (error: Error): void => {
        ServerListenEventError.listenerError(error);
    });

    /**
     * Catch uncaught exceptions
     * Process event listeners
     */
    process.on(event.beforeExit, (code: number): void => {
        setTimeout((): void => {
            ServerListenEventError.processBeforeExit(code);
        }, 100);
    });

    /**
     *
     */
    process.on(event.disconnect, (): void => {
        ServerListenEventError.processDisconnected();
    });

    /**
     *
     */
    process.on(event.exit, (code: number): void => {
        ServerListenEventError.exited(code);
    });

    /**
     *
     */
    process.on(event.rejectionHandled, (promise: Promise<any>): void => {
        ServerListenEventError.promiseRejectionHandled(promise);
    });

    /**
     * Logged, then the process exits with 1 once the shutdown tasks ran (see `exitAfterCrash`).
     */
    process.on(event.uncaughtException, (error: any): void => {
        ServerListenEventError.uncaughtException(error);
        exitAfterCrash();
    });

    /**
     *
     */
    process.on(event.uncaughtExceptionMonitor, (error: any): void => {
        ServerListenEventError.uncaughtExceptionMonitor(error);
    });

    /**
     * Logged, then the process exits with 1 once the shutdown tasks ran (see `exitAfterCrash`).
     */
    process.on(event.unhandledRejection, (reason: any, promise: Promise<any>): void => {
        ServerListenEventError.unhandledRejection(reason, promise);
        exitAfterCrash();
    });

    /**
     *
     */
    process.on(event.warning, (warning: any): void => {
        ServerListenEventError.warning(warning);
    });
    process.on(event.message, (message: any): void => {
        ServerListenEventError.message(message);
    });

    /**
     * Handle specific signals
     */
    process.on(event.sigint, (): void => {
        ServerListenEventError.processInterrupted();
    });
    process.on(event.sigterm, (signal: any): void => {
        ServerListenEventError.sigtermSignalReceived(signal);
    });

    /**
     * Express error-handling middleware
     */
    app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction): void => {
        ServerListenEventError.expressErrorHandlingMiddleware(errorEmitter, err, req, res, next);
    });
}