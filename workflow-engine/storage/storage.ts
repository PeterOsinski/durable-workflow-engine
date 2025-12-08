import { WorkflowData } from "../workflow-data";
import { WorkflowInstance, WorkflowStatus, StepInstance, StepStatus, WorkflowStep, WorkflowDefinition } from "../workflow";


export interface WorkflowStorage {
    scheduleWorkflow(workflowName: string, initialData: string): Promise<{ workflowId: string; }>;
    pullPendingWorkflows(limit: number): Promise<WorkflowInstance[]>;
    updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void>;
    updateWorkflowData(workflowId: string, data: string): Promise<void>;
    pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]>;
    updateStepStatus(stepId: string, status: StepStatus, data?: string): Promise<void>;
    createStepInstances(workflowId: string, steps: { name: string; data: string; }[]): Promise<void>;
    getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null>;
}