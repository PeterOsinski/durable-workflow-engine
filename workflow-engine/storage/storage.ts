import { WorkflowInstance, WorkflowStatus, StepInstance, StepStatus, WorkflowDataObject } from "../workflow";


export interface WorkflowStorage {
    scheduleWorkflow(workflowName: string, initialData: WorkflowDataObject): Promise<{ workflowId: string; }>;
    pullPendingWorkflows(limit: number): Promise<WorkflowInstance[]>;
    updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void>;
    updateWorkflowData(workflowId: string, data: WorkflowDataObject): Promise<void>;
    pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]>;
    updateStepStatus(stepId: string, status: StepStatus, data?: WorkflowDataObject): Promise<void>;
    createStepInstances(workflowId: string, steps: { name: string; data: WorkflowDataObject; }[]): Promise<void>;
    getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null>;
}
