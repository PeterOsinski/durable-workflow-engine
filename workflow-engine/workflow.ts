import { DI } from "../utils/di";
import { WorkflowData } from "./workflow-data";

type WorkflowStepResult = {
    error?: boolean
    errorMessage?: string
}

export type WorkflowStepContext<T, D> = {
    getDeps(): T
    getData(): Readonly<D>
    setData(data: D): Promise<{}>
    logger: DI._Logger
}

export type WorkflowStep<T, D> = {
    name: string;
    timeoutSeconds?: number;
    execute(ctx: WorkflowStepContext<T, D>): Promise<WorkflowStepResult>
}

export interface WorkflowDefinition<T, D> {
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

export class Workflow<T, D> {
    constructor(
        private deps: T,
        private data: WorkflowData<D>
    ) { }
    private steps: WorkflowStep<T, D>[] = [];
    setSteps(steps: WorkflowStep<T, D>[]): void {
        this.steps = steps;
    }

    getSteps(): WorkflowStep<T, D>[] {
        return this.steps;
    }

    getDeps(): T {
        return this.deps;
    }

    getData(): D {
        return this.data.getData();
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
