import { WorkflowInstance, StepInstance, WorkflowStatus, StepStatus, Workflow, WorkflowStep, WorkflowDataObject } from './workflow';
import { WorkflowStorage } from "./storage/storage";
import { WorkflowManager } from './manager';
import { Logger } from '../utils/logger';
import { DI } from '../utils/di';

export class WorkflowWorker {
    private running = true;
    private activeWorkflows = new Set<string>();
    private activeSteps = new Set<string>();
    private logger: Logger;
    private heartbeatInterval: NodeJS.Timeout | null = null;

    constructor(
        private storage: WorkflowStorage,
        private manager: WorkflowManager,
        private options: { concurrency: number, loopDelayMs?: number, leaseDurationMs?: number, heartbeatIntervalMs?: number },
        private deps: DI._Logger
    ) {
        this.logger = deps.logger.clone('workflow-worker');
        this.options.concurrency = this.options.concurrency || 5
        this.options.loopDelayMs = this.options.loopDelayMs || 5000
        this.options.leaseDurationMs = this.options.leaseDurationMs ?? 5 * 60 * 1000; // 5 minutes default
        this.options.heartbeatIntervalMs = this.options.heartbeatIntervalMs ?? 60 * 1000; // 1 minute default
    }

    async runLoop(): Promise<void> {
        while (this.running) {
            // Calculate how many workflows we can start based on concurrency limit
            const availableSlots = this.options.concurrency - this.activeWorkflows.size;
            if (availableSlots > 0) {
                const workflows = await this.storage.pullPendingWorkflows(availableSlots);

                for (const wf of workflows) {
                    this.activeWorkflows.add(wf.id);
                    // Process workflow in background
                    this.processWorkflow(wf).finally(() => this.activeWorkflows.delete(wf.id));
                }

                // If we couldn't fill all available slots, wait before checking again
                if (workflows.length < availableSlots) {
                    const delay = this.options.loopDelayMs;
                    await new Promise(resolve => setTimeout(resolve, delay));
                }
            } else {
                // At concurrency limit, wait before checking again
                const delay = this.options.loopDelayMs;
                await new Promise(resolve => setTimeout(resolve, delay));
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

    async executeStep(workflowId: string, stepName: string): Promise<void> {
        const wf = await this.storage.getWorkflowInstance(workflowId);
        if (!wf) {
            throw new Error(`Workflow ${workflowId} not found`);
        }

        const workflow = this.manager.getWorkflow(wf.name);
        if (!workflow) {
            throw new Error(`Workflow definition '${wf.name}' not found`);
        }

        // Find the step instance
        const step = await this.storage.getStepInstance(workflowId, stepName);
        if (!step) {
            throw new Error(`Step '${stepName}' not found for workflow ${workflowId}`);
        }

        this.activeWorkflows.add(wf.id);
        try {
            await this.processStep(step, workflow, workflowId);
        } finally {
            this.activeWorkflows.delete(wf.id);
        }
    }

    async stop(): Promise<void> {
        this.logger.info("Stopping worker...")
        this.running = false;
        // Wait for active workflows to finish
        while (this.activeWorkflows.size > 0) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        this.logger.info("No more active work")
    }

    private async processWorkflow(wf: WorkflowInstance): Promise<void> {
        // Start heartbeat timer for workflow lease
        const heartbeatTimer = setInterval(async () => {
            try {
                const leasedUntil = new Date(Date.now() + this.options.leaseDurationMs!);
                await this.storage.extendWorkflowLease(wf.id, leasedUntil);
            } catch (error) {
                this.logger.error("Failed to extend workflow lease", { workflowId: wf.id, error: (error as Error).message });
            }
        }, this.options.heartbeatIntervalMs!);

        try {
            const workflow = this.manager.getWorkflow(wf.name);
            if (!workflow) {
                this.logger.error("Workflow definition not found for instance", { workflowName: wf.name, workflowId: wf.id });
                await this.storage.updateWorkflowStatus(wf.id, 'failed');
                await this.storage.updateWorkflowStatusMessage(wf.id, 'Workflow definition not found');
                return;
            }

            // Process steps sequentially for now (can be parallelized later)
            // Keep processing available steps until none remain
            let hasMoreSteps = true;
            while (hasMoreSteps) {
                const pendingSteps = await this.storage.pullPendingSteps(wf.id, 1);
                if (pendingSteps.length === 0) {
                    hasMoreSteps = false;
                    break;
                }

                for (const step of pendingSteps) {
                    await this.processStep(step, workflow, wf.id);
                }
            }

            await this.storage.updateWorkflowStatus(wf.id, 'completed');
            this.logger.info("Workflow completed", { workflowId: wf.id });
        } catch (error) {
            const errorMessage = (error as Error).message;
            this.logger.error("Workflow failed", { workflowId: wf.id, error: errorMessage });
            await this.storage.updateWorkflowStatusMessage(wf.id, errorMessage, { stack: (error as Error).stack });
            await this.storage.updateWorkflowStatus(wf.id, 'failed');
        } finally {
            // Clear heartbeat timer
            clearInterval(heartbeatTimer);
        }
    }

    private async processStep(step: StepInstance, workflow: Workflow<any, any>, workflowId: string): Promise<void> {
        // Start heartbeat timer for step lease
        const heartbeatTimer = setInterval(async () => {
            try {
                const leasedUntil = new Date(Date.now() + this.options.leaseDurationMs!);
                await this.storage.extendStepLease(step.id, leasedUntil);
            } catch (error) {
                this.logger.error("Failed to extend step lease", { stepId: step.id, error: (error as Error).message });
            }
        }, this.options.heartbeatIntervalMs!);

        try {
            this.logger.info("Step starting", { stepName: step.stepName });

            const stepDef = workflow.getDefinition().steps.find((s: WorkflowStep<any, any>) => s.name === step.stepName);
            if (!stepDef) {
                this.logger.error("Step definition not found for workflow", { stepName: step.stepName, workflowId });
                await this.storage.updateStepStatus(step.id, 'failed');
                await this.storage.updateStepStatusMessage(step.id, 'Step definition not found');
                return;
            }

            // Get current workflow data
            const wfInstance = await this.storage.getWorkflowInstance(workflowId);
            if (!wfInstance) {
                await this.storage.updateStepStatus(step.id, 'failed');
                await this.storage.updateStepStatusMessage(step.id, 'Workflow instance not found');
                return;
            }

            const data = wfInstance.data as WorkflowDataObject;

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
                error: async (message: string, data?: Record<string, unknown>) => {
                    await this.storage.updateStepStatus(step.id, 'failed');
                    await this.storage.updateStepStatusMessage(step.id, message, data);
                    await this.storage.updateWorkflowStatus(workflowId, 'failed');
                    await this.storage.updateWorkflowStatusMessage(workflowId, message, data);
                    await this.storage.abortRemainingSteps(workflowId, step.id);
                    this.logger.error("Step terminated workflow with error", { stepName: step.stepName, message, data });
                    throw new Error('Workflow terminated by step error');
                },
                complete: async (message: string, data?: Record<string, unknown>) => {
                    await this.storage.updateStepStatus(step.id, 'completed');
                    await this.storage.updateStepStatusMessage(step.id, message, data);
                    await this.storage.updateWorkflowStatus(workflowId, 'completed');
                    await this.storage.updateWorkflowStatusMessage(workflowId, message, data);
                    await this.storage.abortRemainingSteps(workflowId, step.id);
                    this.logger.info("Step completed workflow", { stepName: step.stepName, message, data });
                    throw new Error('Workflow completed by step');
                },
                abort: async (message: string, data?: Record<string, unknown>) => {
                    await this.storage.updateStepStatus(step.id, 'aborted');
                    await this.storage.updateStepStatusMessage(step.id, message, data);
                    await this.storage.updateWorkflowStatus(workflowId, 'aborted');
                    await this.storage.updateWorkflowStatusMessage(workflowId, message, data);
                    await this.storage.abortRemainingSteps(workflowId, step.id);
                    this.logger.info("Step aborted workflow", { stepName: step.stepName, message, data });
                    throw new Error('Workflow aborted by step');
                },
                logger
            };

            try {
                await stepDef.execute(ctx);
                await this.storage.updateStepStatus(step.id, 'completed');
                this.logger.info("Step completed", { stepName: step.stepName });
            } catch (error) {
                if ((error as Error).message.includes('terminated') || (error as Error).message.includes('completed') || (error as Error).message.includes('aborted')) {
                    throw error;
                }

                const definition = workflow.getDefinition();
                const maxRetries = definition.maxRetries ?? 3;

                if (step.retryCount < maxRetries) {
                    await this.storage.incrementStepRetryCount(step.id);
                    const retryDelayMs = definition.retryDelayMs ?? 1000;
                    const retryAfter = new Date(Date.now() + retryDelayMs);
                    await this.storage.scheduleStepRetry(step.id, retryAfter);
                    this.logger.warn("Step threw exception, retrying", { stepName: step.stepName, retryDelayMs, attempt: step.retryCount + 1, maxRetries, error: (error as Error).message });
                } else {
                    await this.storage.updateStepStatus(step.id, 'failed');
                    const errorMessage = (error as Error).message;
                    await this.storage.updateStepStatusMessage(step.id, errorMessage, { stack: (error as Error).stack });
                    this.logger.error("Step failed permanently after retries", { stepName: step.stepName, maxRetries, error: errorMessage });
                }
            }
        } catch (error) {
            const definition = workflow.getDefinition();
            const maxRetries = definition.maxRetries ?? 3;

            if (step.retryCount < maxRetries) {
                await this.storage.incrementStepRetryCount(step.id);
                const retryDelayMs = definition.retryDelayMs ?? 1000;
                const retryAfter = new Date(Date.now() + retryDelayMs);
                await this.storage.scheduleStepRetry(step.id, retryAfter);
                this.logger.warn("Step threw exception, retrying", { stepName: step.stepName, retryDelayMs, attempt: step.retryCount + 1, maxRetries, error: (error as Error).message });
            } else {
                await this.storage.updateStepStatus(step.id, 'failed');
                const errorMessage = (error as Error).message;
                await this.storage.updateStepStatusMessage(step.id, errorMessage, { stack: (error as Error).stack });
                this.logger.error("Step failed permanently after retries", { stepName: step.stepName, maxRetries, error: errorMessage });
            }
        } finally {
            clearInterval(heartbeatTimer);
        }
    }
}
