/**
 * This file provides a structured logging utility with support for context,
 * hierarchical loggers, and different log levels.
 */

export interface LogContext {
    [key: string]: any;
}

export interface LogEntry {
    timestamp: string;
    level: string;
    message: string;
    context?: LogContext;
}

export class Logger {
    private modules: string[] = [];

    private ctxId: string | undefined;
    private context: LogContext = {};
    constructor(ctxId?: string, module: string = 'main') {
        this.modules.push(module)
        this.ctxId = ctxId || '';
    }

    private formatLogEntry(level: string, message: string, context?: LogContext): LogEntry {
        return {
            timestamp: new Date().toISOString(),
            level,
            message,
            ...(context && Object.keys(context).length > 0 && { context }),
        };
    }

    private getPrefix(): string {
        if (this.modules.length === 0) return '';
        const indent = '  '.repeat(this.modules.length > 0 ? (this.modules.length - 1) : 0);
        return indent + '[' + this.modules.join(' > ') + '] ';
    }

    private log(level: string, message: string, context?: LogContext): void {
        const entry = this.formatLogEntry(level, message, context);
        // console.log(`${entry.timestamp} - ${entry.level} - ${this.getPrefix()}${entry.message} - ctxId:${this.ctxId} - ${JSON.stringify(entry.context || {})}`)
        console.log(JSON.stringify({ ...entry, prefix: this.modules.join(' > '), ctxId: this.ctxId, ctx: this.context }))
    }

    setCtxId(ctxId: string) {
        this.ctxId = ctxId
    }

    setContext(context: LogContext) {
        this.context = { ...context };
    }
    addToContext(context: LogContext) {
        this.context = { ...this.context, ...context };
    }

    public clone(contextModule: string): Logger {
        const newLogger = new Logger(this.ctxId);
        newLogger.modules = [...this.modules, contextModule];
        newLogger.context = { ...this.context };
        return newLogger;
    }

    info(message: string, context?: LogContext): void {
        this.log('info', message, context);
    }

    error(message: string, context?: LogContext): void {
        this.log('error', message, context);
    }

    warn(message: string, context?: LogContext): void {
        this.log('warn', message, context);
    }

    debug(message: string, context?: LogContext): void {
        this.log('debug', message, context);
    }

    fatal(message: string, context?: LogContext): void {
        this.log('error', message, context);
        throw new Error(message)
    }
}

// Export a default logger instance for convenience
export const logger = new Logger();
