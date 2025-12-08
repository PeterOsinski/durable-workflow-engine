import { DI } from "../utils/di";
import { z } from "zod";

type WorkflowStepResult = {
    error?: boolean
    errorMessage?: string
}

type WorkflowStepContext<T, D> = {
    getDeps(): T
    getData(): Readonly<D>
    setData(data: D): Promise<{}>
    logger: DI._Logger
}

type WorkflowStep<T, D> = {
    name: string;
    timeoutSeconds?: number;
    execute(ctx: WorkflowStepContext<T, D>): Promise<WorkflowStepResult>
}

interface WorkflowData<T> { serialize: () => Promise<string>, deserialize: (data: string) => Promise<T>, getData(): T }

interface WorkflowDefinition<T, D> {
    steps: WorkflowStep<T, D>[];
}

export type WorkflowStatus = 'pending' | 'running' | 'completed' | 'failed';
export type StepStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface WorkflowInstance {
    id: string;
    name: string;
    status: WorkflowStatus;
    data: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface StepInstance {
    id: string;
    workflowId: string;
    stepName: string;
    status: StepStatus;
    data: string;
    createdAt: Date;
    updatedAt: Date;
}

export interface WorkflowStorage {
    scheduleWorkflow(workflowName: string, initialData: string): Promise<{ workflowId: string }>;
    pullPendingWorkflows(limit: number): Promise<WorkflowInstance[]>;
    updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void>;
    updateWorkflowData(workflowId: string, data: string): Promise<void>;
    pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]>;
    updateStepStatus(stepId: string, status: StepStatus, data?: string): Promise<void>;
    createStepInstances(workflowId: string, steps: { name: string; data: string }[]): Promise<void>;
    getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null>;
}

export class Workflow<T, D> {
    constructor(
        private deps: T,
        private data: WorkflowData<D>
    ) { }
    private steps: WorkflowStep<T, D>[] = [];
    setSteps(steps: WorkflowStep<T, D>[]): void {
        this.steps = steps
    }

    getSteps(): WorkflowStep<T, D>[] {
        return this.steps
    }

    getDeps(): T {
        return this.deps
    }

    getData(): D {
        return this.data.getData()
    }

    getDefinition(): WorkflowDefinition<T, D> {
        return { steps: this.steps };
    }

    async serializeData(): Promise<string> {
        return this.data.serialize();
    }

    async deserializeData(data: string): Promise<D> {
        return this.data.deserialize(data);
    }
}

type mwf = {
    mydep: () => string
}

const dataSchema = z.object({
    foo: z.string()
});

type Data = z.infer<typeof dataSchema>;

export class BasicWorkflowData<S extends z.ZodTypeAny> implements WorkflowData<z.infer<S>> {
    private data: z.infer<S>;

    constructor(
        private schema: S,
        initialData: z.infer<S>
    ) {
        const result = this.schema.safeParse(initialData);
        if (!result.success) {
            throw new Error(`Invalid initial data: ${result.error.message}`);
        }
        this.data = result.data;
    }

    async serialize(): Promise<string> {
        return JSON.stringify(this.data);
    }

    async deserialize(data: string): Promise<z.infer<S>> {
        const parsed = JSON.parse(data);
        const result = this.schema.safeParse(parsed);
        if (!result.success) {
            throw new Error(`Invalid data: ${result.error.message}`);
        }
        return result.data;
    }

    getData(): z.infer<S> {
        return this.data;
    }
}

let myworkflow = new Workflow<mwf, Data>({
    mydep: () => { return '' }
}, new BasicWorkflowData(dataSchema, {
    foo: 'init',
})).setSteps([
    {
        name: 'blah',
        execute: async (ctx: WorkflowStepContext<mwf, Data>) => {
            ctx.getDeps().mydep()
            ctx.setData({ foo: 'update' })
            return {}
        }
    },
    {
        name: 'blah2',
        execute: async (ctx: WorkflowStepContext<mwf, Data>) => {
            ctx.getDeps().mydep()

            if (ctx.getData().foo === 'update') {
                ctx.logger.logger.info("Updated!")
            }
            return {}
        }
    },
])


// Example usage:
//
// import { PsqlWorkflowStorage } from './storage';
// import { WorkflowManager } from './manager';
// import { WorkflowWorker } from './worker';
//
// const storage = new PsqlWorkflowStorage(pool);
// const manager = new WorkflowManager(storage);
// const worker = new WorkflowWorker(storage, manager, { concurrency: 5 });
//
// manager.registerWorkflow('my-workflow-1', myworkflow);
// const result = await manager.scheduleWorkflow('my-workflow-1');
// await worker.runLoop();
