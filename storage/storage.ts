import { WorkflowInstance, WorkflowStatus, StepInstance, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions } from "../workflow";


export interface WorkflowStorage {
    scheduleWorkflow(workflowName: string, initialData: WorkflowDataObject, options?: ScheduleWorkflowOptions): Promise<{ workflowId: string; }>;
    findWorkflow(id?: string, customId?: string): Promise<WorkflowInstance | null>;
    pullPendingWorkflows(limit: number, workflowName?: string): Promise<WorkflowInstance[]>;
    updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void>;
    updateWorkflowData(workflowId: string, data: WorkflowDataObject): Promise<void>;
    updateWorkflowStatusMessage(workflowId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void>;
    abortRemainingSteps(workflowId: string, currentStepId?: string): Promise<void>;
    pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]>;
    updateStepStatus(stepId: string, status: StepStatus, data?: WorkflowDataObject): Promise<void>;
    updateStepStatusMessage(stepId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void>;
    incrementStepRetryCount(stepId: string): Promise<void>;
    scheduleStepRetry(stepId: string, retryAfter: Date): Promise<void>;
    createStepInstances(workflowId: string, steps: { name: string; data: WorkflowDataObject; }[]): Promise<void>;
    getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null>;
    getStepInstance(workflowId: string, stepName: string): Promise<StepInstance | null>;
    extendWorkflowLease(workflowId: string, leasedUntil: Date): Promise<void>;
    extendStepLease(stepId: string, leasedUntil: Date): Promise<void>;
}
