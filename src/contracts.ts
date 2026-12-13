/**
 * Contracts (ports) for the workflow engine.
 *
 * The engine must not depend on any hosting application's code. Everything it
 * needs from the outside world is declared here as an interface, and supplied
 * through dependency injection. A host (ai-core, or anything else) passes its
 * own implementations; they only have to satisfy these shapes structurally.
 *
 * Keep this file free of imports from outside the engine.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

// ─────────────────────────────────────────────────────────────────────────────
// Logging
// ─────────────────────────────────────────────────────────────────────────────

export type LogLevel = 'info' | 'error' | 'warn' | 'debug';

export interface LogContext {
    [key: string]: any;
}

export interface LogEntry {
    timestamp: string;
    level: string;
    message: string;
    context?: LogContext;
}

/**
 * Structural logging port. Any logger with these members is accepted, which
 * means the host keeps full ownership of formatting, output transport,
 * request-id propagation and log-level policy.
 */
export interface ILogger {
    log(level: LogLevel, message: string, context?: LogContext): void;
    setNoop(): ILogger;
    setCtxId(ctxId: string): void;
    setContext(context: LogContext): void;
    addToContext(context: LogContext): void;
    clone(contextModule: string): ILogger;
    info(message: string, context?: LogContext): void;
    error(message: string, context?: LogContext): void;
    warn(message: string, context?: LogContext): void;
    debug(message: string, context?: LogContext): void;
    fatal(message: string, context?: LogContext): void;
}

/** Logger that discards everything. Safe default when a host forgets to inject one. */
export class NoopLogger implements ILogger {
    log(_level: LogLevel, _message: string, _context?: LogContext): void {}
    setNoop(): ILogger { return this; }
    setCtxId(_ctxId: string): void {}
    setContext(_context: LogContext): void {}
    addToContext(_context: LogContext): void {}
    clone(_contextModule: string): ILogger { return this; }
    info(_message: string, _context?: LogContext): void {}
    error(_message: string, _context?: LogContext): void {}
    warn(_message: string, _context?: LogContext): void {}
    debug(_message: string, _context?: LogContext): void {}
    fatal(message: string, _context?: LogContext): never { throw new Error(message); }
}

/**
 * Logger that keeps entries in memory. Intended for tests and for verifying
 * what the engine logged without depending on a host logger implementation.
 */
export class MemoryLogger implements ILogger {
    readonly entries: LogEntry[] = [];
    private modules: string[] = [];
    private ctxId: string | undefined;
    private context: LogContext = {};
    private noop = false;

    constructor(ctxId?: string, module: string = 'main') {
        this.modules.push(module);
        this.ctxId = ctxId;
    }

    log(level: LogLevel, message: string, context?: LogContext): void {
        if (this.noop) return;
        this.entries.push({
            timestamp: new Date().toISOString(),
            level,
            message,
            ...(context && Object.keys(context).length > 0 ? { context } : {}),
        });
    }
    setNoop(): ILogger { this.noop = true; return this; }
    setCtxId(ctxId: string): void { this.ctxId = ctxId; }
    setContext(context: LogContext): void { this.context = { ...context }; }
    addToContext(context: LogContext): void { this.context = { ...this.context, ...context }; }
    clone(contextModule: string): ILogger {
        const cloned = new MemoryLogger(this.ctxId);
        cloned.noop = this.noop;
        cloned.modules = [...this.modules, contextModule];
        cloned.context = { ...this.context };
        return cloned;
    }
    info(message: string, context?: LogContext): void { this.log('info', message, context); }
    error(message: string, context?: LogContext): void { this.log('error', message, context); }
    warn(message: string, context?: LogContext): void { this.log('warn', message, context); }
    debug(message: string, context?: LogContext): void { this.log('debug', message, context); }
    fatal(message: string, context?: LogContext): void {
        this.log('error', message);
        throw new Error(message);
    }
}

/** Shared silent logger instance. */
export const noopLogger = new NoopLogger();

// ─────────────────────────────────────────────────────────────────────────────
// HTTP
// ─────────────────────────────────────────────────────────────────────────────

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';

export interface HttpRequestOptions {
    headers?: Record<string, string>;
    body?: any;
    responseType?: 'json' | 'text' | 'binary';
    timeout?: number;
}

export interface HttpResponse {
    statusCode: number;
    headers: Record<string, string>;
    body: any;
}

/** HTTP port, used by the external-api wait handler. */
export interface HttpClient {
    request(method: HttpMethod, url: string, options?: HttpRequestOptions): Promise<HttpResponse>;
    requestStream?(method: HttpMethod, url: string, options?: { headers?: Record<string, string>; timeout?: number }): Promise<{
        statusCode: number;
        headers: Record<string, string>;
        stream: NodeJS.ReadableStream;
    }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Metrics
// ─────────────────────────────────────────────────────────────────────────────

export type MetricTags = Record<string, string | number | boolean>;

/** Metrics port. The host decides the backend (OTel, statsd, no-op…). */
export interface MetricsCollector {
    increment(name: string, value?: number, tags?: MetricTags): void;
    timing(name: string, durationMs: number, tags?: MetricTags): void;
    prefixed(prefix: string): MetricsCollector;
}

export class NoopMetricsCollector implements MetricsCollector {
    increment(_name: string, _value?: number, _tags?: MetricTags): void {}
    timing(_name: string, _durationMs: number, _tags?: MetricTags): void {}
    prefixed(_prefix: string): MetricsCollector { return this; }
}

// ─────────────────────────────────────────────────────────────────────────────
// Dependency bundles injected into the engine
// ─────────────────────────────────────────────────────────────────────────────

export type LoggerDeps = { logger: ILogger };
export type HttpClientDeps = { httpClient: HttpClient };
export type WorkflowDeps = LoggerDeps & HttpClientDeps;

// ─────────────────────────────────────────────────────────────────────────────
// Database
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Minimal structural view of a query result.
 */
export interface DbQueryResult<R = any> {
    rows: R[];
    rowCount?: number | null;
}

/**
 * Minimal structural view of a pooled connection client.
 */
export interface DbPoolClient {
    query<R = any>(text: string, params?: any[]): Promise<DbQueryResult<R>>;
    release(err?: Error | boolean): void;
}

/**
 * Minimal structural view of a connection pool (a `pg.Pool` satisfies this).
 *
 * The engine does not depend on `pg`: it only ever calls `query` and `connect`.
 * Declaring the port here keeps the driver — and its version — a decision of the
 * host application, and keeps this package free of runtime dependencies.
 */
export interface DbPool {
    query<R = any>(text: string, params?: any[]): Promise<DbQueryResult<R>>;
    connect(): Promise<DbPoolClient>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Step execution context
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ambient information about the step currently executing.
 *
 * The engine populates this through async local storage so that code running
 * inside a step can attribute work to a workflow/step without threading
 * parameters through. Hosts may wrap step execution via the worker's
 * `withStepContext` option — that is how application-specific concerns (LLM
 * telemetry, tracing, tenancy) attach themselves without the engine knowing
 * anything about them.
 */
export interface StepExecutionContext {
    workflowId: string;
    workflowName: string;
    stepId: string;
    traceId?: string;
    [key: string]: unknown;
}

export const stepExecutionContext = new AsyncLocalStorage<StepExecutionContext>();
