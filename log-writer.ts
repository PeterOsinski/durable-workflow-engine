export interface WorkflowLogEntry {
    id?: string;
    seq?: number;
    workflowId: string;
    stepId?: string;
    workflowName: string;
    stepName?: string;
    timestamp: Date;
    level: 'info' | 'error' | 'warn' | 'debug';
    message: string;
    source?: 'step' | 'system';
    data?: Record<string, unknown>;
}

export interface WorkflowLogWriter {
    write(entry: WorkflowLogEntry): void;
    flush(): Promise<void>;
    close(): void;
}

export interface WorkflowLogQueryStore {
    findByWorkflowId(workflowId: string, limit?: number): Promise<WorkflowLogEntry[]>;
    findByStepId(stepId: string, limit?: number): Promise<WorkflowLogEntry[]>;
    findByWorkflowName(workflowName: string, limit?: number): Promise<WorkflowLogEntry[]>;
    findByStepName(stepName: string, limit?: number): Promise<WorkflowLogEntry[]>;
}

export type CleanupFunction = (cutoff: Date, batchSize: number) => Promise<number>;
