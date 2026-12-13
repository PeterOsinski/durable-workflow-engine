/**
 * @tendify/workflow-engine — public API.
 *
 * Everything the engine needs from a host is declared as an interface in
 * `./contracts` and injected; the engine imports nothing from outside this
 * package except `pg`, `zod` and Node builtins.
 */

// Core workflow definition + scheduling API
export * from './workflow';
export * from './workflow-data';
export * from './workflow-errors';
export * from './workflow-tracing';
export * from './workflow-state-machine';
export * from './workflow-helper';

// Runtime
export { WorkflowManager } from './manager';
export { WorkflowWorker } from './worker';
export { WaitMonitor } from './wait-monitor';
export { WorkflowGroupManager } from './workflow-group-manager';
export { waitRegistry } from './wait-registry';
export * from './wait-registry';
export * from './rate-limiter';

// Storage
export * from './storage/storage';
export { PsqlWorkflowStorage } from './storage/psql/storage';
export { MockWorkflowStorage } from './storage/mock/mock';
export { generateSchemaSQL as generateWorkflowSchemaSQL } from './storage/psql/schema';

// Audit logging
export type { WorkflowLogEntry, WorkflowLogWriter, WorkflowLogQueryStore } from './log-writer';
export { BatchedLogWriter } from './log-writer/batched-log-writer';
export { PsqlWorkflowLogStorage } from './log-writer/psql/storage';
export { WorkflowStepLogger } from './log-writer/workflow-step-logger';
export { generateSchemaSQL as generateWorkflowLogSchemaSQL } from './log-writer/psql/schema';

// Host-facing contracts (ports) — implement these in the host application
export type {
    ILogger,
    LogContext,
    LogEntry,
    LogLevel,
    HttpClient,
    HttpMethod,
    HttpRequestOptions,
    HttpResponse,
    MetricsCollector,
    MetricTags,
    LoggerDeps,
    HttpClientDeps,
    WorkflowDeps,
    StepExecutionContext,
    DbPool,
    DbPoolClient,
    DbQueryResult,
} from './contracts';
export { NoopLogger, MemoryLogger, noopLogger, NoopMetricsCollector, stepExecutionContext } from './contracts';
