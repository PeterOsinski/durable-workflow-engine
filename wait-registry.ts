import { WorkflowInstance } from "./workflow";
import { ExternalApiWaitOptions } from "./wait-handlers/external-api-wait-handler";
import { Logger } from "@/utils/logger";

export type WaitType = 'workflow-group' | 'external-api' | 'user-input' | 'time-delay';

export interface CompletedWait {
    workflowId: string;
    waitType: WaitType;
    waitId: string;
    result: WaitResult<any>;
}

export type WaitResultWrapper<T extends WaitType> = { timeout: true, timeoutAt: Date } | { timeout: false, result: WaitResult<T> }

export type WaitResult<T extends WaitType> =
    T extends 'workflow-group' ? WorkflowGroupResult :
    T extends 'external-api' ? ExternalApiResult :
    T extends 'user-input' ? UserInputResult :
    T extends 'time-delay' ? TimeDelayResult :
    never;

export interface WaitHandlerContext {
    workflowId?: string; // Only provided when available (for setupWait/cancelWait)
    logger?: Logger
}

/**
 * True when a value is a `WaitResultWrapper` rather than a bare handler payload.
 *
 * `wait_states.result` is shared by every writer - the handlers, `WaitMonitor` and
 * `WorkflowWorker` - and they have not always agreed on the shape: the external-api handler
 * used to persist the raw `ExternalApiResult`, which has neither a `timeout` nor a `result`
 * key, and a workflow reading that row back crashed on `waited.result.error`. Use this guard
 * whenever a value read out of storage is about to be treated as a wrapper.
 */
export function isWaitResultWrapper(value: unknown): value is WaitResultWrapper<WaitType> {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as { timeout?: unknown; result?: unknown; timeoutAt?: unknown };
    // `WorkflowGroupResult` carries a `timeout` boolean of its own, so match the wrapper's
    // exact discriminants instead of just looking for the key.
    return (candidate.timeout === true && 'timeoutAt' in candidate)
        || (candidate.timeout === false && 'result' in candidate);
}

export interface WaitOptions<T = Record<string, unknown>> {
    timeoutSeconds?: number;
    customData?: T;
    /**
     * When this wait should next be checked for completion.
     * Used by the wait monitor to determine which waits are due for checking.
     */
    nextCheckAt?: Date;
    attemptCount?: number;
}

export interface WaitMonitor {
    resumeWorkflow(workflowId: string, waitType: WaitType, waitId: string, result: WaitResultWrapper<any>): Promise<void>;
}

/**
 * Shared utility function for calculating timeout seconds across all wait handlers.
 * Returns Number.MAX_SAFE_INTEGER for zero or negative values (effectively no timeout).
 */
export function getTimeoutSeconds(options: WaitOptions): number {
    // If timeoutSeconds is zero or negative, don't set a timeout (return large number)
    const timeoutSeconds = options.timeoutSeconds;
    if (timeoutSeconds !== undefined && timeoutSeconds <= 0) {
        return Number.MAX_SAFE_INTEGER; // Effectively no timeout
    }
    return timeoutSeconds || 3600; // 1 hour default
}

export interface WorkflowGroupResult {
    type: 'workflow-group';
    groupId: string;
    totalTasks: number;
    completedTasks: number;
    failedTasks: number;
    status: 'active' | 'completed' | 'failed' | 'timeout';
    timeout: boolean;
    memberWorkflows: WorkflowInstance[];
}

export interface ExternalApiResult<T = any> {
    type: 'external-api';
    apiCallId: string;
    statusCode: number;
    headers: Record<string, string>;
    body: any;
    attemptCount: number;
    completedAt: Date;
    data?: T;
    error?: string;
    errorData?: Record<string, unknown>;
}

export interface UserInputResult {
    type: 'user-input';
    inputId: string;
    data: any;
}

export interface TimeDelayResult {
    type: 'time-delay';
    delayId: string;
    completedAt: Date;
}

// Conditional type mapping wait types to their specific options
export type WaitOptionsForType<T extends WaitType> =
    T extends 'external-api' ? ExternalApiWaitOptions :
    T extends 'workflow-group' ? WaitOptions :
    T extends 'time-delay' ? WaitOptions<{ delaySeconds: number }> :
    T extends 'user-input' ? WaitOptions :
    WaitOptions;

export interface WaitHandler<T extends WaitType> {
    readonly type: T;
    checkCompletion(id: string, context: WaitHandlerContext): Promise<WaitResult<T> | null>;
    setupWait(id: string, options: WaitOptions, context: WaitHandlerContext): Promise<void | { skipWorkerWaitState: true, waitStateOptions?: Record<string, any> }>;
    cancelWait(id: string, context: WaitHandlerContext): Promise<void>;

    // Optional: for handlers that need periodic monitoring
    /**
     * ## The Background Monitoring Pattern

This method is called by the __wait monitor__ (background service) that periodically checks all pending waits across the entire system. It's not checking one workflow's waits - it's checking all workflows that happen to be waiting for external APIs.

For example:

- __Workflow A__ is waiting for API call to `service1.com`
- __Workflow B__ is waiting for API call to `service2.com`
- __Workflow C__ is waiting for a time delay (different wait type)

When `checkPendingWaits()` runs, it finds and processes both Workflow A's and Workflow B's external API waits.

     */
    checkPendingWaits?(): Promise<CompletedWait[]>;
    getCheckInterval?(): number; // milliseconds
}

export class WaitRegistry {
    private handlers = new Map<WaitType, WaitHandler<any>>();

    register<T extends WaitType>(handler: WaitHandler<T>): void {
        this.handlers.set(handler.type, handler);
    }

    get<T extends WaitType>(type: T): WaitHandler<T> | undefined {
        return this.handlers.get(type);
    }

    getAllTypes(): WaitType[] {
        return Array.from(this.handlers.keys());
    }
}

// Global registry instance
export const waitRegistry = new WaitRegistry();
