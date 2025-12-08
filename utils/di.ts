import { LogContext, Logger } from "./logger";

export namespace DI {
    export type _Logger = { logger: Logger };
}

export class DependencyContainer {
    private loggerNamespace?: string;
    private loggerCtxId?: string;
    private loggerCtx?: LogContext;



    setLoggerNamespace(ns: string) {
        this.loggerNamespace = ns
    }
    setLoggerCtxId(ctxId: string) {
        this.loggerCtxId = ctxId
    }
    setLoggerContext(context: LogContext) {
        this.loggerCtx = context;
    }

    getLogger(): DI._Logger {
        let logger = new Logger(this.loggerCtxId, this.loggerNamespace)
        this.loggerCtx && logger.setContext(this.loggerCtx)
        return { logger }
    }

}
