import { z } from 'zod';
import { WorkflowStorage, WorkflowPauseMode, WorkflowPurgeFilter } from "./storage/storage";
import { ScheduleWorkflowOptions, ScheduleWorkflowOptionsSchema, Workflow, WorkflowStatus } from './workflow';
import { LoggerDeps } from './contracts';
import { randomUUID } from 'crypto';
import { UserInputResult, WaitResultWrapper } from './wait-registry';

const workflowStepSchema = z.object({
    name: z.string().min(1),
    timeoutSeconds: z.number().min(0).optional(),
});

const workflowSchema = z.object({
    steps: z.array(workflowStepSchema).refine(
        (steps) => {
            const names = steps.map(s => s.name);
            return names.length === new Set(names).size;
        },
        { message: "Step names must be unique" }
    ),
});

export type RetryFailedMode = 'failed-step' | 'first-step';
export type RetryFailedStatus = 'failed' | 'aborted';

export interface RetryFailedResult {
    matched: number;
    resumed: number;
    skipped: number;
    failures: Array<{ workflowId: string; error: string }>;
}

export class WorkflowManager<Registry extends Record<string, Workflow<any, any>> = Record<string, Workflow<any, any>>> {
    private workflows = new Map<string, Workflow<any, any>>();

    constructor(
        private storage: WorkflowStorage,
        private deps: LoggerDeps
    ) {

    }

    registerWorkflow<K extends keyof Registry>(name: K, workflow: Registry[K]): void {
        this.deps.logger.info("Registering workflow", { name })

        // Check if workflow name is unique
        if (this.workflows.has(name as string)) {
            throw new Error(`Workflow with name '${String(name)}' is already registered`);
        }

        // Validate workflow definition
        const definition = workflow.getDefinition();
        const result = workflowSchema.safeParse(definition);
        if (!result.success) {
            throw new Error(`Invalid workflow definition: ${result.error.message}`);
        }

        this.workflows.set(name as string, workflow);
    }

    async scheduleWorkflow<K extends keyof Registry>(
        name: K,
        initialData: Registry[K] extends Workflow<any, infer D> ? D : never,
        options?: ScheduleWorkflowOptions
    ): Promise<{ workflowId: string } | { error: string }> {
        const workflow = this.workflows.get(name as string);
        if (!workflow) {
            this.deps.logger.error("workflow not found", { name })
            throw new Error(`workflow not found (${String(name)}) - register workflow first`)
        }

        if (!options) {
            options = {}
        }

        if (!options?.traceId) {
            options.traceId = randomUUID()
        }

        try {
            if (options) {
                ScheduleWorkflowOptionsSchema.parse(options, { reportInput: true })
            }

            // Validate initial data against the workflow's schema
            await workflow.serializeData(initialData as any);

            this.deps.logger.info("Scheduling workflow", { name, options })

            // Use atomic workflow scheduling to prevent race conditions
            const steps = workflow.getDefinition().steps;
            const result = await this.storage.scheduleWorkflowWithSteps(
                name as string,
                initialData as any,
                steps.map(s => ({ name: s.name, data: initialData as any })),
                options
            );
            this.deps.logger.info("Workflow scheduled", { workflowId: result.workflowId, traceId: options?.traceId })
            return result;
        } catch (error) {
            this.deps.logger.error("Failed to schedule workflow", { error, name })
            return { error: `Failed to schedule workflow: ${(error as Error).message}` };
        }
    }

    getWorkflow(name: string): Workflow<any, any> | undefined {
        return this.workflows.get(name);
    }

    getRegisteredWorkflowNames(): string[] {
        return Array.from(this.workflows.keys());
    }

    async getRunningAndWaitingCount<K extends keyof Registry>(workflowName?: K): Promise<[Partial<Record<WorkflowStatus, number>>, number]> {
        const counts = await this.storage.getWorkflowCountsByStatus(workflowName as string, ['running', 'waiting']);
        const result: Partial<Record<WorkflowStatus, number>> = {};
        let total = 0;
        for (const { status, count } of counts) {
            result[status as WorkflowStatus] = count;
            total += count;
        }
        return [result, total];
    }

    async getCountByStatuses<K extends keyof Registry>(workflowName: K, statuses: WorkflowStatus[]): Promise<number> {
        const counts = await this.storage.getWorkflowCountsByStatus(workflowName as string, statuses);
        return counts.reduce((sum, c) => sum + c.count, 0);
    }

    async resumeFromStep(workflowId: string, stepName: string): Promise<{ stepsReset: string[] }> {
        const wf = await this.storage.getWorkflowInstance(workflowId);
        if (!wf) {
            throw new Error(`Workflow ${workflowId} not found`);
        }

        const workflow = this.workflows.get(wf.name);
        if (!workflow) {
            throw new Error(`Workflow definition '${wf.name}' not found`);
        }

        // Get all steps from the workflow definition to determine order
        const workflowSteps = workflow.getDefinition().steps;
        const targetStepIndex = workflowSteps.findIndex(step => step.name === stepName);
        if (targetStepIndex === -1) {
            throw new Error(`Step '${stepName}' not found in workflow definition '${wf.name}'`);
        }

        // Get all step names that come at or after the target step
        const stepsToReset = workflowSteps.slice(targetStepIndex).map(step => step.name);

        // Get all step instances for this workflow
        const allStepInstances = await this.storage.getWorkflowSteps(workflowId);

        // Reset the target step and all subsequent steps to pending
        for (const stepInstance of allStepInstances) {
            if (stepsToReset.includes(stepInstance.stepName)) {
                // Only reset if step is in a terminal or error state
                if (['completed', 'failed', 'aborted'].includes(stepInstance.status)) {
                    // Use direct storage update for administrative reset (bypassing state machine validation)
                    await this.storage.updateStepStatus(stepInstance.id, 'pending');
                    await this.storage.updateStepStatusMessage(stepInstance.id, undefined); // Clear any error messages
                }
            }
        }

        // Clear any wait state
        await this.storage.deleteWaitState(workflowId);

        // Reset workflow status to pending (use direct storage update for administrative reset)
        // so the worker picks it up through the normal rate-limited pullPendingWorkflows path.
        await this.storage.updateWorkflowStatus(workflowId, 'pending');
        await this.storage.updateWorkflowStatusMessage(workflowId, undefined); // Clear any error messages

        this.deps.logger.info("Workflow resumed from step", { workflowId, stepName, stepsReset: stepsToReset });

        return { stepsReset: stepsToReset };
    }

    async retryFailedWorkflows(opts: {
        name: string;
        createdAfter?: Date;
        createdBefore?: Date;
        mode: RetryFailedMode;
        status?: RetryFailedStatus;
        dryRun?: boolean;
    }): Promise<RetryFailedResult> {
        const status = opts.status ?? 'failed';
        const workflow = this.workflows.get(opts.name);
        if (!workflow) {
            throw new Error(`Workflow definition '${opts.name}' not found`);
        }

        const stepOrder = workflow.getDefinition().steps.map(s => s.name);

        const result: RetryFailedResult = {
            matched: 0,
            resumed: 0,
            skipped: 0,
            failures: [],
        };

        const limit = 100;
        let offset = 0;
        let total = 0;
        do {
            const page = await this.storage.listWorkflows({
                name: opts.name,
                status,
                createdAfter: opts.createdAfter,
                createdBefore: opts.createdBefore,
                limit,
                offset,
            });
            total = page.total;
            offset += page.workflows.length;

            for (const wf of page.workflows) {
                result.matched++;

                const instances = await this.storage.getWorkflowSteps(wf.id);
                const statusByName = new Map(instances.map(s => [s.stepName, s.status]));

                const targetStep = opts.mode === 'first-step'
                    ? stepOrder[0]
                    : stepOrder.find(n => statusByName.get(n) === status);

                if (!targetStep) {
                    result.skipped++;
                    continue;
                }

                if (opts.dryRun) {
                    result.resumed++;
                    continue;
                }

                try {
                    await this.resumeFromStep(wf.id, targetStep);
                    result.resumed++;
                } catch (e) {
                    result.skipped++;
                    result.failures.push({ workflowId: wf.id, error: (e as Error).message });
                }
            }
        } while (offset < total);

        return result;
    }

    async resumeWaitForUserInput(
        workflowId: string,
        waitId: string,
        data: unknown
    ): Promise<{ resumed: true } | { error: string }> {
        const wf = await this.storage.getWorkflowInstance(workflowId);
        if (!wf) {
            return { error: `Workflow ${workflowId} not found` };
        }

        if (wf.status !== 'waiting') {
            return { error: `Workflow ${workflowId} is not in waiting status (current: ${wf.status})` };
        }

        const waitState = await this.storage.getWaitState(workflowId);
        if (!waitState) {
            return { error: `Workflow ${workflowId} has no active wait state` };
        }

        if (waitState.type !== 'user-input' || waitState.id !== waitId) {
            return { error: `Workflow ${workflowId} is not waiting for user-input '${waitId}' (waiting for: ${waitState.type}/${waitState.id})` };
        }

        const userInputResult: UserInputResult = {
            type: 'user-input',
            inputId: waitId,
            data
        };

        const resultWrapper: WaitResultWrapper<'user-input'> = {
            timeout: false,
            result: userInputResult
        };

        await this.storage.updateWaitState(workflowId, {
            status: 'completed',
            result: resultWrapper,
            completedAt: new Date()
        });

        const steps = await this.storage.getWorkflowSteps(workflowId);
        for (const step of steps) {
            if (step.status === 'waiting') {
                await this.storage.updateStepStatus(step.id, 'running');
                await this.storage.extendStepLease(step.id, new Date(Date.now() - 1000));
            }
        }

        await this.storage.updateWorkflowStatus(workflowId, 'running');
        await this.storage.extendWorkflowLease(workflowId, new Date(Date.now() - 1000));

        this.deps.logger.info("Workflow resumed via user input", { workflowId, waitId });

        return { resumed: true };
    }

    async abortWorkflow(workflowId: string): Promise<void> {
        const wf = await this.storage.getWorkflowInstance(workflowId);
        if (!wf) {
            throw new Error(`Workflow ${workflowId} not found`);
        }

        if (wf.status !== 'waiting') {
            throw new Error(`Workflow ${workflowId} is not in waiting status (current: ${wf.status})`);
        }

        await this.storage.deleteWaitState(workflowId);
        await this.storage.abortRemainingSteps(workflowId);
        await this.storage.updateWorkflowStatus(workflowId, 'aborted');
        await this.storage.updateWorkflowStatusMessage(workflowId, 'Aborted by user');

        this.deps.logger.info("Workflow aborted", { workflowId });
    }

    /**
     * Delete runs that are still `pending` (never started), and their steps.
     * Optional filters: workflow name and/or created-before. Returns the count.
     */
    async purgePendingWorkflows(filter: WorkflowPurgeFilter = {}): Promise<{ deletedCount: number }> {
        const result = await this.storage.purgePendingWorkflows(filter);
        this.deps.logger.info("Pending workflows purged", {
            name: filter.name,
            olderThan: filter.olderThan,
            deletedCount: result.deletedCount,
        });
        return result;
    }

    /** How many runs would {@link purgePendingWorkflows} delete with this filter. */
    async countPendingWorkflows(filter: WorkflowPurgeFilter = {}): Promise<number> {
        return this.storage.countPendingWorkflows(filter);
    }

    // Pause / Resume workflow processing by name

    async pauseWorkflowName<K extends keyof Registry>(name: K, mode?: WorkflowPauseMode): Promise<void> {
        await this.storage.addPausedWorkflowName(name as string, mode);
        this.deps.logger.info("Workflow name paused", { name, mode });
    }

    async resumeWorkflowName<K extends keyof Registry>(name: K): Promise<void> {
        await this.storage.removePausedWorkflowName(name as string);
        this.deps.logger.info("Workflow name resumed", { name });
    }

    async isWorkflowNamePaused<K extends keyof Registry>(name: K): Promise<boolean> {
        return this.storage.isWorkflowNamePaused(name as string);
    }

    async getPausedWorkflowNames<K extends keyof Registry>(): Promise<K[]> {
        return this.storage.getPausedWorkflowNames() as Promise<K[]>;
    }

    async getPausedWorkflowNameModes(): Promise<Array<{ name: string; mode: WorkflowPauseMode }>> {
        return this.storage.getPausedWorkflowNameModes();
    }
}
