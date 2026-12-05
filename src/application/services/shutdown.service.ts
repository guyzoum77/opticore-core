/**
 * A task run before the process exits after a crash (close a pool, flush a log...). Its result is awaited.
 */
export type TShutdownTask = () => unknown;

const shutdownTasks: TShutdownTask[] = [];

/**
 * The tasks run before the process exits on an uncaught exception or an unhandled rejection — all of them together at
 * most `timeoutMs`, a failure never keeps the process from exiting.
 */
export const SShutdown = {
    register(...tasks: TShutdownTask[]): void {
        shutdownTasks.push(...tasks);
    },

    /** `exit` is called right away when there is nothing to run, else once every task settled or timed out. */
    runThen(exit: () => void, timeoutMs: number = 10_000): void {
        if (shutdownTasks.length === 0) {
            exit();
            return;
        }
        const tasks: TShutdownTask[] = shutdownTasks.splice(0);
        const timeout: Promise<void> = new Promise((resolve: () => void): void => { setTimeout(resolve, timeoutMs).unref(); });
        const settled: Promise<unknown> = Promise.allSettled(tasks.map((task: TShutdownTask): Promise<unknown> => Promise.resolve().then(task)));
        void Promise.race([settled, timeout]).finally(exit);
    },
};
