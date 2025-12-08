import { WorkflowInstance, StepInstance, WorkflowStatus, StepStatus, Workflow, WorkflowStep, WorkflowDataObject } from './workflow';
import { WorkflowStorage } from "./storage/storage";
import { WorkflowManager } from './manager';
import { Logger } from '../utils/logger';
import { DI } from '../utils/di';

export class WorkflowWorker {
    private running = true;
    private activeWorkflows = new Set<string>();
    private logger: Logger;

    constructor(
        private storage: WorkflowStorage,
        private manager: WorkflowManager,
        private options: { concurrency: number },
        private deps: DI._Logger
    ) {
        this.logger = deps.logger.clone('workflow-worker');
    }

    async runLoop(): Promise<void> {
        while (this.running) {
            const workflows = await this.storage.pullPendingWorkflows(this.options.concurrency);

            for (const wf of workflows) {
                this.activeWorkflows.add(wf.id);
                // Process workflow in background
                this.processWorkflow(wf).finally(() => this.activeWorkflows.delete(wf.id));
            }

            if (workflows.length === 0) {
                await new Promise(resolve => setTimeout(resolve, 5000));
            }
        }
    }

    async runWorkflow(workflowId: string): Promise<void> {
        const wf = await this.storage.getWorkflowInstance(workflowId);
        if (!wf) {
            throw new Error(`Workflow ${workflowId} not found`);
        }

        this.activeWorkflows.add(wf.id);
        try {
            await this.processWorkflow(wf);
        } finally {
            this.activeWorkflows.delete(wf.id);
        }
    }

    async stop(): Promise<void> {
        this.running = false;
        // Wait for active workflows to finish
        while (this.activeWorkflows.size > 0) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }

    private async processWorkflow(wf: WorkflowInstance): Promise<void> {
        try {
            const workflow = this.manager.getWorkflow(wf.name);
            if (!workflow) {
                this.logger.error(`Workflow definition '${wf.name}' not found for instance ${wf.id}`);
                await this.storage.updateWorkflowStatus(wf.id, 'failed');
                return;
            }

            // Process steps sequentially for now (can be parallelized later)
            let allCompleted = false;
            while (!allCompleted) {
                const pendingSteps = await this.storage.pullPendingSteps(wf.id, 1);
                if (pendingSteps.length === 0) {
                    allCompleted = true;
                    break;
                }

                for (const step of pendingSteps) {
                    await this.processStep(step, workflow, wf.id);
                }
            }

            await this.storage.updateWorkflowStatus(wf.id, 'completed');
            this.logger.info(`Workflow ${wf.id} completed`);
        } catch (error) {
            this.logger.error(`Workflow ${wf.id} failed: ${(error as Error).message}`);
            await this.storage.updateWorkflowStatus(wf.id, 'failed');
        }
    }

    private async processStep(step: StepInstance, workflow: Workflow<any, any>, workflowId: string): Promise<void> {
        try {
            const stepDef = workflow.getDefinition().steps.find((s: WorkflowStep<any, any>) => s.name === step.stepName);
            if (!stepDef) {
                this.logger.error(`Step definition '${step.stepName}' not found for workflow ${workflowId}`);
                await this.storage.updateStepStatus(step.id, 'failed');
                return;
            }

            // Get current workflow data
            const wfInstance = await this.storage.getWorkflowInstance(workflowId);
            if (!wfInstance) {
                await this.storage.updateStepStatus(step.id, 'failed');
                return;
            }

            const data = wfInstance.data as WorkflowDataObject; // Already deserialized

            const loggerInstance = this.logger.clone('process-step');
            loggerInstance.setContext({ workflow: wfInstance.name, step: step.stepName });
            const logger = { logger: loggerInstance };

            const ctx = {
                getDeps: () => workflow.getDeps(),
                getData: () => data,
                setData: async (newData: WorkflowDataObject) => {
                    await this.storage.updateWorkflowData(workflowId, newData);
                    return {};
                },
                scheduleWorkflow: (name: string, initialData: WorkflowDataObject) => this.manager.scheduleWorkflow(name, initialData),
                logger
            };

            const result = await stepDef.execute(ctx);

            if (result.error) {
                await this.storage.updateStepStatus(step.id, 'failed');
                this.logger.error(`Step failed`, { error: result.error });
            } else {
                await this.storage.updateStepStatus(step.id, 'completed');
                this.logger.info(`Step ${step.stepName} completed`);
            }
        } catch (error) {
            await this.storage.updateStepStatus(step.id, 'failed');
            this.logger.error(`Step ${step.stepName} error: ${(error as Error).message}`);
        }
    }
}
