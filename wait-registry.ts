import { WorkflowStepContext } from './workflow';

export type WaitType = 'workflow-group' | 'external-api' | 'user-input' | 'time-delay';

export interface WaitOptions {
    timeoutSeconds?: number;
    customData?: Record<string, unknown>;
}

export interface WorkflowGroupResult {
    type: 'workflow-group';
    groupId: string;
    totalTasks: number;
    completedTasks: number;
    failedTasks: number;
    status: 'active' | 'completed' | 'failed' | 'timeout';
    timeout: boolean;
    timeoutAt?: Date;
    memberWorkflows: any[]; // WorkflowInstance[]
}

export interface ExternalApiResult {
    type: 'external-api';
    apiCallId: string;
    response: any;
    statusCode: number;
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

export type WaitResult<T extends WaitType> =
    T extends 'workflow-group' ? WorkflowGroupResult :
    T extends 'external-api' ? ExternalApiResult :
    T extends 'user-input' ? UserInputResult :
    T extends 'time-delay' ? TimeDelayResult :
    never;

export interface WaitHandler<T extends WaitType> {
    type: T;
    checkCompletion(id: string, context: WorkflowStepContext<any, any>): Promise<WaitResult<T> | null>;
    setupWait(id: string, options: WaitOptions, context: WorkflowStepContext<any, any>): Promise<void>;
    cancelWait(id: string, context: WorkflowStepContext<any, any>): Promise<void>;
    getTimeoutSeconds(options: WaitOptions): number;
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
