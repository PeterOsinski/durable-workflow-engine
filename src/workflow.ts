import { z } from "zod";
import { LoggerDeps } from "./contracts";
import { WorkflowData } from "./workflow-data";
import { WaitType, WaitResultWrapper, WaitOptionsForType } from "./wait-registry";
export function isOneOf<T>(str: T, options: readonly T[]) {
    return options.includes(str);
}

export type WorkflowDataObject = Record<string, unknown>;

export type BaseRegistry = Record<string, Workflow<any, any>>;

export const WORKFLOW_PRIORITY_LABELS = ['high', 'normal', 'low'] as const;
export type WorkflowPriorityLabel = (typeof WORKFLOW_PRIORITY_LABELS)[number];
export const WORKFLOW_PRIORITY_MAP: Record<WorkflowPriorityLabel, number> = { high: 10, normal: 5, low: 0 };
export const DEFAULT_WORKFLOW_PRIORITY = 5;

export function normalizeWorkflowPriority(priority: number | WorkflowPriorityLabel): number {
    return typeof priority === 'number' ? priority : WORKFLOW_PRIORITY_MAP[priority];
}

export const ScheduleWorkflowOptionsSchema = z.object({
    customId: z.string().optional(),
    executeAfter: z.date().optional(),
    traceId: z.string().uuid().optional(),
    priority: z.union([z.number().int().min(0).max(10), z.enum(WORKFLOW_PRIORITY_LABELS)]).optional()
})

export type ScheduleWorkflowOptions = z.infer<typeof ScheduleWorkflowOptionsSchema>

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type OnceOptions = { name: string; key?: string };

export type WorkflowStepContext<T, D, Registry extends BaseRegistry = BaseRegistry> = {
    workflowId: string
    getDeps(): T
    getData(): Readonly<D>
    setData(partialData: Partial<D>): Promise<{}>
    scheduleWorkflow<K extends keyof Registry>(name: K, initialData: Registry[K] extends Workflow<any, infer DD> ? DD : never, options?: ScheduleWorkflowOptions): Promise<{ workflowId: string } | { error: string }>
    findWorkflow(id?: string, customId?: string): Promise<WorkflowInstance | null>
    error(message: string, data?: Record<string, unknown>): Promise<void>
    complete(message: string, data?: Record<string, unknown>): Promise<void>
    abort(message: string, data?: Record<string, unknown>): Promise<void>
    assert(truthy: boolean, errMsg: string): Promise<void>
    waitFor<Type extends WaitType>(type: Type, id: string, options?: WaitOptionsForType<Type>): Promise<WaitResultWrapper<Type>>
    createWorkflowGroup(name?: string): Promise<string>
    addWorkflowToGroup(groupId: string, workflowId: string): Promise<void>
    once<T extends JsonValue>(fn: () => Promise<T> | T, options: OnceOptions): Promise<T>
    logger: LoggerDeps
}

export type WorkflowStep<T, D, Registry extends BaseRegistry = BaseRegistry> = {
    name: string;
    timeoutSeconds?: number;
    execute(ctx: WorkflowStepContext<T, D, Registry>): Promise<void>
}

export type TerminationInfo = {
    workflowId: string;
    status: WorkflowStatus;
    statusMessage?: string;
    statusData?: Record<string, unknown>;
};

export interface WorkflowDefinition<T, D, Registry extends BaseRegistry = BaseRegistry> {
    steps: WorkflowStep<T, D, Registry>[];
    maxRetries?: number;
    retryDelayMs?: number;
    tracingContextExtractor?: (data: D) => Record<string, unknown>;
    terminationCallback?: (deps: T, data: D, info: TerminationInfo, logger: LoggerDeps) => Promise<void>;
}

export const WorkflowStatuses = ['pending', 'running', 'completed', 'failed', 'retry', 'aborted', 'waiting'] as const
export const WorkflowStatusSchema = z.enum(WorkflowStatuses)
export type WorkflowStatus = z.infer<typeof WorkflowStatusSchema>
export const StepStatuses = ['pending', 'running', 'waiting', 'completed', 'failed', 'retry', 'aborted'] as const
export const StepStatusSchema = z.enum(StepStatuses)
export type StepStatus = z.infer<typeof StepStatusSchema>

export interface WorkflowInstance {
    id: string;
    name: string;
    status: WorkflowStatus;
    data: WorkflowDataObject;
    initialData?: WorkflowDataObject;
    statusMessages?: string;
    statusData?: Record<string, unknown>;
    retryCount: number;
    retryDelayMs: number;
    customId?: string;
    executeAfter?: Date;
    traceId?: string;
    priority?: number;
    leasedUntil?: Date;
    createdAt: Date;
    updatedAt: Date;
    startedAt?: Date;
    finishedAt?: Date;
}

export interface StepInstance {
    id: string;
    workflowId: string;
    stepName: string;
    status: StepStatus;
    data: WorkflowDataObject;
    statusMessages?: string;
    statusData?: Record<string, unknown>;
    retryCount: number;
    retryDelayMs: number;
    retryAfter?: Date;
    leasedUntil?: Date;
    createdAt: Date;
    updatedAt: Date;
    orderIndex: number;
    startedAt?: Date;
    finishedAt?: Date;
}

export class Workflow<T, D, Registry extends BaseRegistry = BaseRegistry> {
    constructor(
        private deps: T,
        private data: WorkflowData<D>
    ) { }

    private steps: WorkflowStep<T, D, Registry>[] = [];
    private maxRetries: number = 3;
    private retryDelayMs: number = 1000;
    private tracingContextExtractor?: (data: D) => Record<string, unknown>;
    private terminationCallback?: (deps: T, data: D, info: TerminationInfo, logger: LoggerDeps) => Promise<void>;

    setSteps(steps: WorkflowStep<T, D, Registry>[]): void {
        this.steps = steps;
    }

    setMaxRetries(maxRetries: number): void {
        this.maxRetries = maxRetries;
    }

    setRetryDelayMs(retryDelayMs: number): void {
        this.retryDelayMs = retryDelayMs;
    }

    setTracingContextExtractor(extractor: (data: D) => Record<string, unknown>): this {
        this.tracingContextExtractor = extractor;
        return this;
    }

    setTerminationCallback(cb: (deps: T, data: D, info: TerminationInfo, logger: LoggerDeps) => Promise<void>): this {
        this.terminationCallback = cb;
        return this;
    }

    getSteps(): WorkflowStep<T, D, Registry>[] {
        return this.steps;
    }

    getDeps(): T {
        return this.deps;
    }

    getTracingContextExtractor(): ((data: D) => Record<string, unknown>) | undefined {
        return this.tracingContextExtractor;
    }

    getDefinition(): WorkflowDefinition<T, D, Registry> {
        return {
            steps: this.steps,
            maxRetries: this.maxRetries,
            retryDelayMs: this.retryDelayMs,
            tracingContextExtractor: this.tracingContextExtractor,
            terminationCallback: this.terminationCallback,
        };
    }

    async serializeData(data: D): Promise<string> {
        return this.data.serialize(data);
    }

    async deserializeData(data: string): Promise<D> {
        return this.data.deserialize(data);
    }
}

// Helper function that creates workflows with the registry type
export function CreateWorkflow<Deps, Data, Registry extends BaseRegistry>(
    deps: Deps,
    data: WorkflowData<Data>
): Workflow<Deps, Data, Registry> {
    return new Workflow<Deps, Data, Registry>(deps, data);
}
