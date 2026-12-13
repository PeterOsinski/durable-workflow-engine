import { ILogger, LogContext } from '../contracts';
import { WorkflowLogEntry, WorkflowLogWriter } from '../log-writer';

export class WorkflowStepLogger implements ILogger {
    constructor(
        private consoleLogger: ILogger,
        private logWriter: WorkflowLogWriter,
        private metadata: {
            workflowId: string;
            workflowName: string;
            stepId?: string;
            stepName?: string;
            source?: WorkflowLogEntry['source'];
        }
    ) {}

    private persist(level: WorkflowLogEntry['level'], message: string, context?: LogContext): void {
        this.logWriter.write({
            source: this.metadata.source ?? 'step',
            workflowId: this.metadata.workflowId,
            workflowName: this.metadata.workflowName,
            timestamp: new Date(),
            level,
            message,
            data: context,
            ...(this.metadata.stepId !== undefined ? { stepId: this.metadata.stepId } : {}),
            ...(this.metadata.stepName !== undefined ? { stepName: this.metadata.stepName } : {}),
        });
    }

    log(level: 'info' | 'error' | 'warn' | 'debug', message: string, context?: LogContext): void {
        this.consoleLogger.log(level, message, context);
        this.persist(level, message, context);
    }

    info(message: string, context?: LogContext): void {
        this.consoleLogger.info(message, context);
        this.persist('info', message, context);
    }

    error(message: string, context?: LogContext): void {
        this.consoleLogger.error(message, context);
        this.persist('error', message, context);
    }

    warn(message: string, context?: LogContext): void {
        this.consoleLogger.warn(message, context);
        this.persist('warn', message, context);
    }

    debug(message: string, context?: LogContext): void {
        this.consoleLogger.debug(message, context);
        this.persist('debug', message, context);
    }

    fatal(message: string, context?: LogContext): void {
        this.persist('error', message, context);
        this.consoleLogger.fatal(message, context);
    }

    clone(contextModule: string): ILogger {
        return new WorkflowStepLogger(
            this.consoleLogger.clone(contextModule),
            this.logWriter,
            this.metadata
        );
    }

    setNoop(): ILogger {
        this.consoleLogger.setNoop();
        return this;
    }

    setCtxId(ctxId: string): void {
        this.consoleLogger.setCtxId(ctxId);
    }

    setContext(context: LogContext): void {
        this.consoleLogger.setContext(context);
    }

    addToContext(context: LogContext): void {
        this.consoleLogger.addToContext(context);
    }
}
