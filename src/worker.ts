import { WorkflowInstance, StepInstance, Workflow, WorkflowStep, WorkflowDataObject, ScheduleWorkflowOptions, StepStatus, WorkflowStatus } from './workflow';
import { WorkflowStorage } from "./storage/storage";
import { WorkflowManager } from './manager';
import { ILogger, WorkflowDeps, StepExecutionContext, stepExecutionContext } from './contracts';
import { RateLimiter } from './rate-limiter';
import { Tracer, createTracedDeps } from './workflow-tracing';
import { WorkflowLogWriter, WorkflowLogEntry } from './log-writer';
import { WorkflowStepLogger } from './log-writer/workflow-step-logger';
import { MetricsCollector, NoopMetricsCollector } from './contracts';
import { WorkflowSuspendedError } from './workflow-errors';
import { WaitOptionsForType, WaitResult, WaitType, WaitHandlerContext, waitRegistry, WaitResultWrapper, WorkflowGroupResult, isWaitResultWrapper } from './wait-registry';
import { WorkflowGroupWaitHandler } from './wait-handlers/workflow-group-handler';
import { TimeDelayWaitHandler } from './wait-handlers/time-delay-handler';
import { ExternalApiWaitHandler } from './wait-handlers/external-api-wait-handler';
import { UserInputWaitHandler } from './wait-handlers/user-input-wait-handler';
import { WorkflowStateMachine, StepStateMachine } from './workflow-state-machine';
import { WorkflowGroupManager } from './workflow-group-manager';
import { WorkflowHelper } from './workflow-helper';


function extractGroupLogData<T extends WaitType>(type: T, result: unknown) {
    if (type !== 'workflow-group' || !result) return null;
    const g = result as WorkflowGroupResult;
    return {
        waitGroup: {
            completedTasks: g.completedTasks,
            failedTasks: g.failedTasks,
            totalTasks: g.totalTasks,
            status: g.status,
            timeout: g.timeout,
            groupId: g.groupId
        }
    };
}

export class WorkflowWorker {
    private running = true;
    private activeWorkflows = new Set<string>();
    private processingWorkflows = new Set<string>();
    private pendingResumes = new Set<string>();
    private waitingWorkflows = new Set<string>();
    private pausedWorkflowNames = new Set<string>();
    private pausedStopWorkflowNames = new Set<string>();
    private pausedNamesLastFetched = 0;
    private pausedNamesRefreshMs = 1000; // refresh cached paused names every second
    private lastRateLimiterLogTime = 0;
    private waitingWorkflowsInterval: ReturnType<typeof setInterval> | null = null;
    private forceStartRequestsInterval: ReturnType<typeof setInterval> | null = null;
    private logger: ILogger;

    constructor(
        private storage: WorkflowStorage,
        private manager: WorkflowManager,
        private options: {
            concurrency: number, loopDelayMs?: number, leaseDurationMs?: number,
            heartbeatIntervalMs?: number, timeDelayCheckIntervalMs?: number,
            /**
             * Optional host hook wrapped around every step execution. The engine supplies
             * a generic StepExecutionContext; the host decides what to do with it
             * (LLM telemetry, tracing, tenancy…). When absent, steps run directly.
             */
            withStepContext?: (ctx: StepExecutionContext, fn: () => Promise<void>) => Promise<void>,
            /** Optional host hook to contribute extra attributes to the step context. */
            stepContextExtractor?: (info: { workflowId: string; workflowName: string; stepId: string; traceId?: string }) => Record<string, unknown>,
        },
        private deps: WorkflowDeps,
        private rateLimiter?: RateLimiter,
        private tracer?: Tracer,
        private logWriter?: WorkflowLogWriter,
        private groupManager?: WorkflowGroupManager,
        private metrics: MetricsCollector = new NoopMetricsCollector()
    ) {
        this.logger = deps.logger.clone('workflow-worker');
        this.options.concurrency = this.options.concurrency || 5
        this.options.loopDelayMs = this.options.loopDelayMs || 5000
        this.options.leaseDurationMs = this.options.leaseDurationMs ?? 5 * 60 * 1000; // 5 minutes default
        this.options.heartbeatIntervalMs = this.options.heartbeatIntervalMs ?? 60 * 1000; // 1 minute default

        // Register wait handlers with their dependencies
        waitRegistry.register(new WorkflowGroupWaitHandler(this.storage));
        waitRegistry.register(new TimeDelayWaitHandler(this.storage, this.options.timeDelayCheckIntervalMs));
        waitRegistry.register(new ExternalApiWaitHandler(this.storage, this.deps.httpClient, 30 * 1000, this.logger.clone('external-api-wait-handler')));
        waitRegistry.register(new UserInputWaitHandler(this.storage));
    }

    /**
     * Runs a step inside the generic step-execution context and, if the host
     * registered one, inside its `withStepContext` hook.
     */
    private async runWithStepContext(
        workflowId: string,
        wf: { name: string; traceId?: string },
        step: { id: string },
        tracingMetadata: Record<string, unknown> | undefined,
        fn: () => Promise<void>,
    ): Promise<void> {
        const info = { workflowId, workflowName: wf.name, stepId: step.id, traceId: wf.traceId };
        const extra = this.options.stepContextExtractor?.(info) ?? tracingMetadata ?? {};
        const ctx: StepExecutionContext = { ...info, ...(extra as Record<string, unknown>) };
        const run = this.options.withStepContext
            ?? ((_ctx: StepExecutionContext, execute: () => Promise<void>) => execute());
        await run(ctx, () => stepExecutionContext.run(ctx, fn));
    }

    async runLoop(): Promise<void> {
        await this.populateWaitingWorkflowsFromDB();
        this.waitingWorkflowsInterval = setInterval(() => {
            this.pollWaitingWorkflows();
        }, 5000);
        this.forceStartRequestsInterval = setInterval(() => {
            this.pollForceStartRequests();
        }, 5000);

        // Inline poll for immediate detection of externally resumed workflows
        await this.pollWaitingWorkflows();

        while (this.running) {
            if (this.rateLimiter) {
                // Use rate limiter for per-workflow concurrency control
                await this.runLoopWithRateLimiter();
            } else {
                // Fallback to global concurrency limit
                await this.runLoopWithGlobalConcurrency();
            }
        }
    }

    private async refreshPausedWorkflowNames(force = false): Promise<void> {
        const now = Date.now();
        if (!force && now - this.pausedNamesLastFetched < this.pausedNamesRefreshMs) {
            return;
        }
        try {
            const modes = await this.storage.getPausedWorkflowNameModes();
            this.pausedWorkflowNames = new Set(modes.map(m => m.name));
            this.pausedStopWorkflowNames = new Set(modes.filter(m => m.mode === 'stop').map(m => m.name));
            this.pausedNamesLastFetched = now;
        } catch {
            // keep stale cache on error
        }
    }

    private isWorkflowNamePausedCached(name: string): boolean {
        return this.pausedWorkflowNames.has(name);
    }

    private isWorkflowNameStopPausedCached(name: string): boolean {
        return this.pausedStopWorkflowNames.has(name);
    }

    private async suspendWorkflowForPause(wf: WorkflowInstance): Promise<never> {
        // Expire the workflow lease so that pullPendingWorkflows re-picks it up
        // (status=running, expired lease) once the type is unpaused or after a restart.
        await this.storage.extendWorkflowLease(wf.id, new Date(Date.now() - 1000));

        // Release the rate limiter slot so the paused workflow does not hold a slot.
        // When pullPendingWorkflows picks it up again, a fresh recordWorkflowStart
        // will re-acquire the slot. This mirrors the step-retry suspension pattern.
        if (this.rateLimiter) {
            this.rateLimiter.recordWorkflowEnd(wf.name, wf.id);
        }

        throw new WorkflowSuspendedError(`Workflow '${wf.name}' paused at step boundary`);
    }

    private async populateWaitingWorkflowsFromDB(): Promise<void> {
        if (!this.rateLimiter) return;

        try {
            const result = await this.storage.listWorkflows({ status: 'waiting' });
            for (const wf of result.workflows) {
                this.waitingWorkflows.add(wf.id);
                this.rateLimiter.recordWorkflowStart(wf.name, wf.id);
            }
            if (result.workflows.length > 0) {
                this.logger.info('Populated waitingWorkflows from DB on startup', {
                    count: result.workflows.length,
                });
            }
        } catch (error) {
            this.logger.error('Failed to populate waitingWorkflows from DB', { error: (error as Error).message });
        }
    }

    private async pollWaitingWorkflows(): Promise<void> {
        if (this.waitingWorkflows.size === 0) return;

        const ids = Array.from(this.waitingWorkflows);
        for (const wfId of ids) {
            try {
                const wf = await this.storage.getWorkflowInstance(wfId);
                if (!wf || WorkflowHelper.isStatusFinal(wf.status)) {
                    this.waitingWorkflows.delete(wfId);
                    if (wf && this.rateLimiter) {
                        this.rateLimiter.recordWorkflowEnd(wf.name, wf.id);
                    }
                } else if (wf.status === 'running') {
                    this.pendingResumes.add(wfId);
                    this.waitingWorkflows.delete(wfId);
                }
            } catch (error) {
                this.logger.error('Error polling waiting workflow', { workflowId: wfId, error: (error as Error).message });
            }
        }
    }

    private async pollForceStartRequests(): Promise<void> {
        try {
            const wfs = await this.storage.getForceStartWorkflows(100);
            for (const wf of wfs) {
                if (this.rateLimiter && !this.rateLimiter.canStartWorkflow(wf.name)) continue;

                const claimed = await this.storage.claimForceStartWorkflow(wf.id);
                if (!claimed) continue;

                this.activeWorkflows.add(claimed.id);
                if (this.rateLimiter) this.rateLimiter.recordWorkflowStart(claimed.name, claimed.id);

                this.logger.info('Force-started workflow', { workflowId: claimed.id, name: claimed.name });

                // Force-start deliberately overrides an active pause for this workflow name,
                // so the step-boundary pause check must not suspend it.
                this.processWorkflow(claimed, { bypassPause: true }).finally(async () => {
                    this.activeWorkflows.delete(claimed.id);
                    if (this.rateLimiter) {
                        const finalWorkflow = await this.storage.getWorkflowInstance(claimed.id);
                        if (finalWorkflow && WorkflowHelper.isStatusFinal(finalWorkflow.status)) {
                            this.rateLimiter!.recordWorkflowEnd(claimed.name, claimed.id);
                        } else if (finalWorkflow && finalWorkflow.status === 'waiting') {
                            this.waitingWorkflows.add(claimed.id);
                        }
                    }
                });
            }
        } catch (error) {
            this.logger.error('Error polling force-start requests', {
                error: (error as Error).message
            });
        }
    }

    private async runLoopWithRateLimiter(): Promise<void> {
        let processedAny = false;

        // Process resumed workflows first - they already have rate limiter slots reserved
        if (this.pendingResumes.size > 0) {
            const resumeIds = Array.from(this.pendingResumes);
            this.pendingResumes.clear();

            for (const workflowId of resumeIds) {
                const wf = await this.storage.getWorkflowInstance(workflowId);
                if (wf && wf.status === 'running') {
                    this.activeWorkflows.add(wf.id);
                    // Extend lease immediately to prevent other workers from picking up this workflow
                    const leasedUntil = new Date(Date.now() + this.options.leaseDurationMs!);
                    await this.storage.extendWorkflowLease(wf.id, leasedUntil);
                    processedAny = true;
                    // Process resumed workflow in background - NO recordWorkflowStart since slot is already counted
                    this.processWorkflow(wf).finally(async () => {
                        this.activeWorkflows.delete(wf.id);
                        // Only decrement counter if workflow reached a final state.
                        // Otherwise keep the slot reserved (it's tracked via waitingWorkflows or pendingResumes).
                        const finalWorkflow = await this.storage.getWorkflowInstance(wf.id);
                        if (finalWorkflow && WorkflowHelper.isStatusFinal(finalWorkflow.status)) {
                            this.rateLimiter!.recordWorkflowEnd(wf.name, wf.id);
                        } else if (finalWorkflow && finalWorkflow.status === 'waiting') {
                            this.waitingWorkflows.add(wf.id);
                        }
                    });
                } else {
                    // Workflow no longer in running state (e.g., already completed/failed) - release the slot
                    if (wf) {
                        this.rateLimiter!.recordWorkflowEnd(wf.name, wf.id);
                    }
                }
            }
        }

        // Pause state must be authoritative before claiming new work. The debounced
        // refresh below can be up to pausedNamesRefreshMs stale, which lets a workflow
        // start after its type was paused.
        await this.refreshPausedWorkflowNames(true);

        // Find workflow types that have available capacity for new workflows
        const availableTypes = this.getWorkflowTypesWithCapacity()
            .filter(type => !this.isWorkflowNamePausedCached(type));

        if (availableTypes.length > 0) {
            // Pull and start workflows one by one to ensure rate limits are respected
            for (const workflowType of availableTypes) {
                if (this.isWorkflowNamePausedCached(workflowType)) {
                    continue;
                }

                const availableSlots = this.getAvailableSlotsForType(workflowType);
                if (availableSlots > 0) {
                    // Pull one workflow at a time and check capacity again before starting
                    const workflows = await this.storage.pullPendingWorkflows(1, workflowType);
                    if (workflows.length > 0 && this.rateLimiter!.canStartWorkflow(workflowType)) {
                        const wf = workflows[0];
                        // Skip if already being processed (e.g., picked up via pendingResumes)
                        if (this.activeWorkflows.has(wf.id)) {
                            continue;
                        }
                        this.rateLimiter!.recordWorkflowStart(wf.name, wf.id);
                        this.activeWorkflows.add(wf.id);
                        processedAny = true;
                        // Process workflow in background
                        this.processWorkflow(wf).finally(async () => {
                            this.activeWorkflows.delete(wf.id);
                            // Only decrement counter if workflow reached a final state.
                            // Otherwise keep the slot reserved (it's tracked via waitingWorkflows or pendingResumes).
                            const finalWorkflow = await this.storage.getWorkflowInstance(wf.id);
                            if (finalWorkflow && WorkflowHelper.isStatusFinal(finalWorkflow.status)) {
                                this.rateLimiter!.recordWorkflowEnd(wf.name, wf.id);
                            } else if (finalWorkflow && finalWorkflow.status === 'waiting') {
                                this.waitingWorkflows.add(wf.id);
                            }
                        });
                    }
                }
            }
        }

        // Periodically log rate limiter counters for debugging (every 10s)
        const now = Date.now();
        if (this.rateLimiter && now - this.lastRateLimiterLogTime >= 10_000) {
            this.lastRateLimiterLogTime = now;
            const counts = this.rateLimiter.getAllActiveCounts();
            const totalActive = this.rateLimiter.getTotalActiveCount();
            const globalLimit = this.rateLimiter.getGlobalLimit();

            const saturated: Array<{ name: string; active: number; limit: number | undefined }> = [];
            for (const [name, count] of Object.entries(counts)) {
                const limit = this.rateLimiter.getWorkflowLimit(name);
                if (limit !== undefined && limit > 0 && count >= limit) {
                    saturated.push({ name, active: count, limit });
                }
            }

            this.logger.info('[rate-limiter-dump] periodic snapshot', {
                totalActive,
                globalLimit: globalLimit ?? 'none',
                typeCount: Object.keys(counts).length,
                saturatedTypes: saturated,
                allCounts: counts,
            });
        }

        if (!processedAny) {
            // No workflows were processed, wait before checking again
            await this.sleep(this.options.loopDelayMs!);
        }
    }

    private getWorkflowTypesWithCapacity(): string[] {
        // Get all registered workflow types from the manager
        const registeredTypes = this.manager.getRegisteredWorkflowNames();

        // Filter to only those that have available capacity according to the rate limiter
        return registeredTypes.filter(type => this.rateLimiter!.canStartWorkflow(type));
    }

    private getAvailableSlotsForType(workflowType: string): number {
        // Calculate how many workflows of this type can be started
        const currentActive = this.rateLimiter!.getActiveCount(workflowType);
        const globalActive = this.rateLimiter!.getTotalActiveCount();
        const globalLimit = this.rateLimiter!.getGlobalLimit() ?? this.options.concurrency;

        // Get workflow-specific limit
        const workflowLimit = this.rateLimiter!.getWorkflowLimit(workflowType);

        // If we can't start any workflows of this type, return 0
        if (!this.rateLimiter!.canStartWorkflow(workflowType)) {
            return 0;
        }

        // Calculate available slots for this workflow type
        let availableForType: number;
        if (workflowLimit === undefined) {
            // No workflow-specific limit, so unlimited for this type
            availableForType = Infinity;
        } else if (workflowLimit <= 0) {
            // Zero or negative limit means unlimited
            availableForType = Infinity;
        } else {
            // Positive limit - calculate remaining capacity
            availableForType = workflowLimit - currentActive;
        }

        // Also respect global limit
        const availableGlobal = globalLimit - globalActive;

        // Return the minimum of workflow-specific and global available slots
        return Math.max(0, Math.min(availableForType, availableGlobal));
    }

    private async runLoopWithGlobalConcurrency(): Promise<void> {
        // Process resumed workflows first (same as rate limiter path)
        if (this.pendingResumes.size > 0) {
            const resumeIds = Array.from(this.pendingResumes);
            this.pendingResumes.clear();

            for (const workflowId of resumeIds) {
                const wf = await this.storage.getWorkflowInstance(workflowId);
                if (wf && wf.status === 'running') {
                    this.activeWorkflows.add(wf.id);
                    // Extend lease immediately to prevent other workers from picking up this workflow
                    const leasedUntil = new Date(Date.now() + this.options.leaseDurationMs!);
                    await this.storage.extendWorkflowLease(wf.id, leasedUntil);
                    // Process resumed workflow in background
                    this.processWorkflow(wf).finally(() => {
                        this.activeWorkflows.delete(wf.id);
                    });
                }
            }
        }

        // Pause state must be authoritative before claiming new work (see above).
        await this.refreshPausedWorkflowNames(true);

        // Compute allowed workflow names: all registered minus paused
        const allNames = this.manager.getRegisteredWorkflowNames();
        const allowedNames = allNames.filter(n => !this.isWorkflowNamePausedCached(n));

        // Calculate how many workflows we can start based on concurrency limit
        const availableSlots = this.options.concurrency - this.activeWorkflows.size;
        if (availableSlots > 0) {
            const workflows = await this.storage.pullPendingWorkflows(
                availableSlots,
                allowedNames.length > 0 ? allowedNames : []
            );

            for (const wf of workflows) {
                // Skip if already being processed (e.g., picked up via pendingResumes)
                if (this.activeWorkflows.has(wf.id)) {
                    continue;
                }
                this.activeWorkflows.add(wf.id);
                // Process workflow in background
                this.processWorkflow(wf).finally(() => {
                    this.activeWorkflows.delete(wf.id);
                });
            }

            // If we couldn't fill all available slots, wait before checking again
            if (workflows.length < availableSlots) {
                await this.sleep(this.options.loopDelayMs!);
            }
        } else {
            // At concurrency limit, wait before checking again
            await this.sleep(this.options.loopDelayMs!);
        }
    }

    private async sleep(ms: number): Promise<void> {
        return new Promise(resolve => {
            const timeout = setTimeout(resolve, ms);
            // Clear timeout if we're stopping
            const checkStop = () => {
                if (!this.running) {
                    clearTimeout(timeout);
                    resolve();
                } else {
                    setTimeout(checkStop, 1000); // Check every 1000ms
                }
            };
            checkStop();
        });
    }

    async runWorkflow(workflowId: string): Promise<void> {
        const wf = await this.storage.getWorkflowInstance(workflowId);
        if (!wf) {
            throw new Error(`Workflow ${workflowId} not found`);
        }

        // A manual start must never rely on a stale pause cache.
        await this.refreshPausedWorkflowNames(true);
        if (this.isWorkflowNamePausedCached(wf.name)) {
            throw new Error(`Workflow '${wf.name}' is paused`);
        }

        // Check rate limit before starting
        if (this.rateLimiter && !this.rateLimiter.canStartWorkflow(wf.name)) {
            throw new Error(`Workflow '${wf.name}' cannot be started due to rate limit`);
        }

        // If workflow is in retry status, change it to running (similar to pullPendingWorkflows)
        if (wf.status === 'retry') {
            await this.storage.updateWorkflowStatus(workflowId, 'running');
            wf.status = 'running';
        }

        this.activeWorkflows.add(wf.id);
        if (this.rateLimiter) {
            this.rateLimiter.recordWorkflowStart(wf.name, wf.id);
        }

        try {
            await this.processWorkflow(wf);
        } finally {
            this.activeWorkflows.delete(wf.id);
            if (this.rateLimiter) {
                const finalWorkflow = await this.storage.getWorkflowInstance(wf.id);
                if (finalWorkflow && WorkflowHelper.isStatusFinal(finalWorkflow.status)) {
                    this.rateLimiter.recordWorkflowEnd(wf.name, wf.id);
                } else if (finalWorkflow && finalWorkflow.status === 'waiting') {
                    this.waitingWorkflows.add(wf.id);
                }
            }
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

        // Check rate limit before starting
        if (this.rateLimiter && !this.rateLimiter.canStartWorkflow(wf.name)) {
            throw new Error(`Workflow '${wf.name}' cannot be started due to rate limit`);
        }

        this.activeWorkflows.add(wf.id);
        if (this.rateLimiter) {
            this.rateLimiter.recordWorkflowStart(wf.name, wf.id);
        }

        try {
            await this.processStep(step, workflow, workflowId);
        } finally {
            this.activeWorkflows.delete(wf.id);
            if (this.rateLimiter) {
                const finalWorkflow = await this.storage.getWorkflowInstance(workflowId);
                if (finalWorkflow && WorkflowHelper.isStatusFinal(finalWorkflow.status)) {
                    this.rateLimiter.recordWorkflowEnd(wf.name, wf.id);
                } else if (finalWorkflow && finalWorkflow.status === 'waiting') {
                    this.waitingWorkflows.add(wf.id);
                }
            }
        }
    }



    async stop(): Promise<void> {
        this.logger.info("Stopping worker...", { size: this.activeWorkflows.size })
        this.running = false;
        if (this.waitingWorkflowsInterval) {
            clearInterval(this.waitingWorkflowsInterval);
            this.waitingWorkflowsInterval = null;
        }
        if (this.forceStartRequestsInterval) {
            clearInterval(this.forceStartRequestsInterval);
            this.forceStartRequestsInterval = null;
        }
        // Wait for active workflows to finish
        while (this.activeWorkflows.size > 0) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        this.logWriter?.close();
        this.logger.info("No more active work")
    }

    // Update workflow status with validation (business logic layer)
    async updateWorkflowStatusWithValidation(workflowId: string, newStatus: WorkflowStatus): Promise<void> {
        const workflow = await this.storage.getWorkflowInstance(workflowId);
        if (!workflow) {
            throw new Error(`Workflow ${workflowId} not found`);
        }

        // Validate the transition
        WorkflowStateMachine.validateTransition(workflow.status, newStatus);

        // Then call simple storage update
        await this.storage.updateWorkflowStatus(workflowId, newStatus);
    }

    // Update step status with validation (business logic layer)
    async updateStepStatusWithValidation(stepId: string, currentStatus: StepStatus, newStatus: StepStatus): Promise<void> {
        // Validate the transition
        StepStateMachine.validateTransition(currentStatus, newStatus);

        // Then call simple storage update
        await this.storage.updateStepStatus(stepId, newStatus);
    }

    // Resume a suspended workflow with wait results
    async resumeWorkflow(workflowId: string, triggerType: WaitType, triggerId: string, resumeData: WaitResultWrapper<any>): Promise<void> {
        const workflow = await this.storage.getWorkflowInstance(workflowId);
        if (!workflow || workflow.status !== 'waiting') {
            this.logWorkflowEvent(workflowId, workflow?.name ?? 'unknown', {
                level: 'debug',
                message: 'resumeWorkflow: skipped (workflow missing or not waiting)',
                event: 'resume_workflow.skipped_not_waiting',
                data: { triggerType, triggerId, workflowStatus: workflow?.status ?? 'missing' },
            });
            return;
        }

        const waitState = await this.storage.getWaitState(workflowId);
        if (!waitState) {
            this.logWorkflowEvent(workflowId, workflow.name, {
                level: 'debug',
                message: 'resumeWorkflow: skipped (no wait state)',
                event: 'resume_workflow.skipped_no_wait_state',
                data: { triggerType, triggerId },
            });
            return; // Not waiting
        }

        const triggerMatches = waitState.type === triggerType && waitState.id === triggerId;

        if (!triggerMatches) {
            this.logWorkflowEvent(workflowId, workflow.name, {
                level: 'warn',
                message: 'resumeWorkflow: trigger mismatch',
                event: 'resume_workflow.trigger_mismatch',
                data: {
                    storedType: waitState.type,
                    storedId: waitState.id,
                    storedStatus: waitState.status,
                    triggerType,
                    triggerId,
                },
            });
            // Not waiting for this trigger - call cancelWait to clean up
            const { waitRegistry } = await import('./wait-registry');
            const handler = waitRegistry.get(waitState.type as WaitType);
            if (handler) {
                try {
                    const handlerContext: WaitHandlerContext = {
                        workflowId,
                        logger: this.logger.clone('wait-handler')
                    };
                    await handler.cancelWait(waitState.id, handlerContext);
                    this.logWorkflowEvent(workflowId, workflow.name, {
                        level: 'warn',
                        message: `Wait '${waitState.type}:${waitState.id}' cancelled due to non-matching trigger '${triggerType}:${triggerId}'`,
                        event: 'wait.cancelled',
                        data: {
                            waitType: waitState.type,
                            waitId: waitState.id,
                            receivedTriggerType: triggerType,
                            receivedTriggerId: triggerId,
                            storedWaitState: { type: waitState.type, id: waitState.id, status: waitState.status },
                        },
                    });
                } catch (error) {
                    this.logger.error("Failed to cancel wait", { workflowId, error: (error as Error).message });
                }
            }
            return; // Not waiting for this trigger
        }

        this.logWorkflowEvent(workflowId, workflow.name, {
            level: 'debug',
            message: 'resumeWorkflow: trigger matched wait state',
            event: 'resume_workflow.matched',
            data: { storedType: waitState.type, storedId: waitState.id, triggerType, triggerId },
        });

        // IMPORTANT: Mark as active BEFORE any DB state changes that make the workflow eligible for pickup.
        // This prevents a race condition where runLoopWithRateLimiter's pullPendingWorkflows could also
        // pick up this workflow (status=running, expired lease) while we're about to process it via pendingResumes.
        // Without this guard, two concurrent processWorkflow() calls could run for the same workflow,
        // each pulling different steps and breaking sequential step execution.
        this.activeWorkflows.add(workflowId);

        // Store result in wait state instead of workflow data
        await this.storage.updateWaitState(workflowId, {
            status: 'completed',
            result: resumeData,
            completedAt: new Date()
        });

        // Reset any waiting steps to running with expired lease so they get re-executed
        const steps = await this.storage.getWorkflowSteps(workflowId);

        for (const step of steps) {
            if (step.status === 'waiting') {
                await this.updateStepStatusWithValidation(step.id, 'waiting', 'running');
                await this.storage.extendStepLease(step.id, new Date(Date.now() - 1000)); // Expire the lease
            }
        }

        // Mark as running so it gets picked up by the normal processing loop (lease is expired so it will be picked up)
        await this.updateWorkflowStatusWithValidation(workflowId, 'running');
        await this.storage.extendWorkflowLease(workflowId, new Date(Date.now() - 1000)); // Expire the lease

        // Add to pending resumes queue so the run loop picks it up without requiring a new rate limiter slot
        // (the slot is already reserved from when the workflow first started)
        this.pendingResumes.add(workflowId);

        // Remove from waitingWorkflows so pollWaitingWorkflows does not re-queue this
        // workflow (now 'running') back into pendingResumes and trigger a duplicate
        // processWorkflow call.
        this.waitingWorkflows.delete(workflowId);

        this.logger.info("Workflow resumed", { workflowId, triggerType, triggerId });
        this.logWorkflowEvent(workflowId, workflow.name, {
            level: 'info',
            message: `Workflow resumed by trigger '${triggerType}:${triggerId}'`,
            event: 'workflow.resumed',
            data: { triggerType, triggerId },
        });
    }

    private logWorkflowEvent(wfId: string, wfName: string, args: {
        stepId?: string;
        stepName?: string;
        level: WorkflowLogEntry['level'];
        message: string;
        event: string;
        data?: Record<string, unknown>;
    }): void {
        if (!this.logWriter) return;
        this.logWriter.write({
            source: 'system',
            workflowId: wfId,
            workflowName: wfName,
            timestamp: new Date(),
            level: args.level,
            message: args.message,
            data: { _system_event: args.event, ...args.data },
            ...(args.stepId !== undefined ? { stepId: args.stepId } : {}),
            ...(args.stepName !== undefined ? { stepName: args.stepName } : {}),
        });
    }

    private async processWorkflow(wf: WorkflowInstance, options?: { bypassPause?: boolean }): Promise<void> {
        // Safety net: detect duplicate concurrent processing of the same workflow.
        // This should never happen if the activeWorkflows guard works correctly, but if it does,
        // log an error and bail out to prevent concurrent step execution within the same workflow.
        if (this.processingWorkflows.has(wf.id)) {
            this.logger.error("DUPLICATE WORKFLOW PROCESSING DETECTED - workflow is already being processed, skipping to prevent concurrent step execution", {
                workflowId: wf.id,
                workflowName: wf.name
            });
            return;
        }
        this.processingWorkflows.add(wf.id);

        // Ensure workflow is in running state and started_at is set
        if (wf.status !== 'running') {
            await this.storage.updateWorkflowStatus(wf.id, 'running');
            wf.status = 'running';
        }

        this.tracer?.startWorkflow(wf.id, wf.name, wf.traceId);
        this.metrics.increment('workflow.started', 1, { workflow_name: wf.name, workflow_id: wf.id });
        const workflowStartTime = Date.now();

        // Start heartbeat timer for workflow lease
        const heartbeatTimer = setInterval(async () => {
            try {
                const leasedUntil = new Date(Date.now() + this.options.leaseDurationMs!);
                await this.storage.extendWorkflowLease(wf.id, leasedUntil);
            } catch (error) {
                this.logger.error("Failed to extend workflow lease", { workflowId: wf.id, error: (error as Error).message });
            }
        }, this.options.heartbeatIntervalMs!);

        let workflow: Workflow<any, any> | undefined;

        try {
            workflow = this.manager.getWorkflow(wf.name);
            if (!workflow) {
                this.logger.error("Workflow definition not found for instance", { workflowName: wf.name, workflowId: wf.id });
                await this.storage.updateWorkflowStatus(wf.id, 'failed');
                await this.storage.updateWorkflowStatusMessage(wf.id, 'Workflow definition not found');
                return;
            }

            // Process steps sequentially for now (can be parallelized later)
            // Keep processing available steps until none remain
            let hasMoreSteps = true;
            let workflowFailed = false;
            while (hasMoreSteps) {
                // Respect workflow-name pauses at step boundaries: stop before pulling
                // the next step so an in-flight workflow halts cleanly without completing.
                // Only 'stop'-mode pauses halt at boundaries; 'drain'-mode pauses merely
                // block new pickups and let in-flight workflows finish. The step currently
                // in flight always runs to completion. Force-started workflows bypass this.
                if (!options?.bypassPause) {
                    await this.refreshPausedWorkflowNames();
                    if (this.isWorkflowNameStopPausedCached(wf.name)) {
                        this.logWorkflowEvent(wf.id, wf.name, {
                            level: 'info',
                            message: `Workflow '${wf.name}' paused at step boundary`,
                            event: 'workflow.paused',
                        });
                        await this.suspendWorkflowForPause(wf);
                    }
                }

                const pendingSteps = await this.storage.pullPendingSteps(wf.id, 1);
                if (pendingSteps.length === 0) {
                    hasMoreSteps = false;
                    break;
                }

                for (const step of pendingSteps) {
                    try {
                        await this.processStep(step, workflow, wf.id);
                    } catch (error) {
                        if (error instanceof WorkflowSuspendedError) {
                            throw error; // Re-throw suspension to properly suspend the workflow
                        }
                        this.logger.error("Error while processing step", {
                            stepName: step.stepName,
                            error: (error as Error).message,
                            stack: (error as Error).stack,
                        })
                        // If a step fails, mark workflow as failed, abort remaining steps, and stop processing
                        workflowFailed = true;
                        await this.storage.abortRemainingSteps(wf.id);
                        this.logWorkflowEvent(wf.id, wf.name, {
                            level: 'warn',
                            message: `Aborted remaining steps due to error in step '${step.stepName}'`,
                            event: 'workflow.aborted_remaining',
                        });
                        hasMoreSteps = false;
                        break;
                    }
                }
            }

            // Check current workflow status - don't override if already set by a step (e.g., aborted)
            const currentWorkflow = await this.storage.getWorkflowInstance(wf.id);
            if (currentWorkflow && (currentWorkflow.status === 'running' || currentWorkflow.status === 'pending')) {
                if (workflowFailed) {
                    await this.storage.updateWorkflowStatus(wf.id, 'failed');
                    this.logger.error("Workflow failed due to step error", { workflowId: wf.id });
                    this.logWorkflowEvent(wf.id, wf.name, {
                        level: 'error',
                        message: 'Workflow failed due to step error',
                        event: 'workflow.failed',
                    });
                } else {
                    await this.storage.updateWorkflowStatus(wf.id, 'completed');
                    this.logger.info("Workflow completed", { workflowId: wf.id });
                    this.logWorkflowEvent(wf.id, wf.name, {
                        level: 'info',
                        message: 'Workflow completed successfully',
                        event: 'workflow.completed',
                    });
                }
            }
        } catch (error) {
            if (error instanceof WorkflowSuspendedError) {
                return
            }
            const errorMessage = (error as Error).message;
            this.logger.error("Workflow failed", { workflowId: wf.id, error: errorMessage });
            this.logWorkflowEvent(wf.id, wf.name, {
                level: 'error',
                message: `Workflow failed: ${errorMessage}`,
                event: 'workflow.failed',
            });
            await this.storage.updateWorkflowStatusMessage(wf.id, errorMessage, { stack: (error as Error).stack });
            await this.storage.updateWorkflowStatus(wf.id, 'failed');
        } finally {
            // Remove from processing tracking
            this.processingWorkflows.delete(wf.id);
            // Clear heartbeat timer
            clearInterval(heartbeatTimer);

            // Get final workflow status for tracing
            const finalWorkflow = await this.storage.getWorkflowInstance(wf.id);
            if (finalWorkflow) {
                this.tracer?.endWorkflow(wf.id, finalWorkflow.status);
                const workflowDurationMs = Date.now() - workflowStartTime;
                this.metrics.timing('workflow.duration', workflowDurationMs, { workflow_name: wf.name, workflow_id: wf.id, status: finalWorkflow.status });
                this.metrics.increment('workflow.completed', 1, { workflow_name: wf.name, workflow_id: wf.id, status: finalWorkflow.status });

                // Notify group manager of workflow completion
                if (this.groupManager && (finalWorkflow.status === 'completed' || finalWorkflow.status === 'failed' || finalWorkflow.status === 'aborted')) {
                    try {
                        await this.groupManager.notifyWorkflowCompletion(wf.id);
                    } catch (error) {
                        this.logger.error("Failed to notify group manager", { workflowId: wf.id, error: (error as Error).message });
                    }
                }

                if (workflow) {
                    const def = workflow.getDefinition();
                    if (def.terminationCallback) {
                        try {
                            const data = await workflow.deserializeData(JSON.stringify(finalWorkflow.data));
                            await def.terminationCallback(workflow.getDeps(), data, {
                                workflowId: finalWorkflow.id,
                                status: finalWorkflow.status,
                                statusMessage: finalWorkflow.statusMessages,
                                statusData: finalWorkflow.statusData,
                            }, {
                                logger: this.logWriter
                                    ? new WorkflowStepLogger(this.logger.clone('termination-callback'), this.logWriter, {
                                        workflowId: finalWorkflow.id,
                                        workflowName: wf.name,
                                        source: 'system',
                                    })
                                    : this.logger.clone('termination-callback')
                            });
                        } catch (error) {
                            this.logger.error("Termination callback failed", { workflowId: wf.id, error: (error as Error).message });
                        }
                    }
                }
            }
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

        const stepDef = workflow.getDefinition().steps.find((s: WorkflowStep<any, any>) => s.name === step.stepName);
        if (!stepDef) {
            this.logger.error("Step definition not found for workflow", { stepName: step.stepName, workflowId });
            await this.updateStepStatusWithValidation(step.id, step.status, 'failed');
            await this.storage.updateStepStatusMessage(step.id, 'Step definition not found');
            await this.updateWorkflowStatusWithValidation(workflowId, 'failed');
            await this.storage.updateWorkflowStatusMessage(workflowId, `Step '${step.stepName}': definition not found`);
            await this.storage.abortRemainingSteps(workflowId, step.id);
            return;
        }

        // Get current workflow data
        const wfInstance = await this.storage.getWorkflowInstance(workflowId);
        if (!wfInstance) {
            await this.updateStepStatusWithValidation(step.id, step.status, 'failed');
            await this.storage.updateStepStatusMessage(step.id, 'Workflow instance not found');
            await this.updateWorkflowStatusWithValidation(workflowId, 'failed');
            await this.storage.updateWorkflowStatusMessage(workflowId, `Step '${step.stepName}': workflow instance not found`);
            await this.storage.abortRemainingSteps(workflowId, step.id);
            return;
        }

        let data = wfInstance.data as WorkflowDataObject;

        const logger = this.logger.clone('process-step');
        logger.setContext({ workflow: wfInstance.name, step: step.stepName, workflowId: workflowId, stepId: step.id });
        logger.info("Step starting");

        const stepLogger: ILogger = this.logWriter
            ? new WorkflowStepLogger(logger, this.logWriter, {
                workflowId,
                stepId: step.id,
                workflowName: wfInstance.name,
                stepName: step.stepName,
            })
            : logger;
        this.tracer?.startStep(step.id, step.stepName, workflowId);
        this.metrics.increment('step.started', 1, { workflow_name: wfInstance.name, step_name: step.stepName, workflow_id: workflowId });
        const stepStartTime = Date.now();

        let helperMethodCalled: 'error' | 'complete' | 'abort' | undefined;
        let helperMethodData: { message: string, data?: Record<string, unknown> }

        // Extract tracing metadata from workflow data if extractor is defined
        const extractor = workflow.getTracingContextExtractor();
        const tracingMetadata = extractor ? extractor(wfInstance.data as any) : undefined;

        const ctx = {
            workflowId,
            getDeps: () => createTracedDeps(workflow.getDeps(), {
                workflowId,
                stepId: step.id,
                traceId: wfInstance.traceId!,
                metadata: tracingMetadata
            }, this.tracer),
            getData: () => data,
            setData: async (partialData: WorkflowDataObject) => {
                data = { ...data, ...partialData };
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'debug',
                    message: 'Workflow data updated',
                    event: 'data.set',
                    data: data,
                });
                await this.storage.updateWorkflowData(workflowId, data);
                await this.storage.updateStepData(step.id, data);
                return {};
            },
            scheduleWorkflow: async (name: string, initialData: WorkflowDataObject, options?: ScheduleWorkflowOptions) => {
                // Inherit traceId from parent workflow if not explicitly provided
                const childOptions = options || {};
                if (!childOptions.traceId && wfInstance.traceId) {
                    childOptions.traceId = wfInstance.traceId;
                }
                if (childOptions.priority === undefined && wfInstance.priority !== undefined) {
                    childOptions.priority = wfInstance.priority;
                }
                this.tracer?.scheduleWorkflow(name, initialData, childOptions);
                const result = await this.manager.scheduleWorkflow(name, initialData, childOptions);
                if (this.logWriter && 'workflowId' in result && !('error' in result)) {
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'info',
                        message: `Scheduled child workflow '${name}'`,
                        event: 'child.scheduled',
                        data: { childWorkflowId: result.workflowId, childName: name },
                    });
                }
                return result;
            },
            findWorkflow: (id?: string, customId?: string) => this.storage.findWorkflow(id, customId),
            error: async (message: string, data?: Record<string, unknown>) => {
                if (helperMethodCalled) {
                    return
                }
                helperMethodCalled = 'error'
                helperMethodData = { message, data }
                this.tracer?.error(message, data);
            },
            complete: async (message: string, data?: Record<string, unknown>) => {
                if (helperMethodCalled) {
                    return
                }
                helperMethodCalled = 'complete'
                helperMethodData = { message, data }
                this.tracer?.complete(message, data);
            },
            abort: async (message: string, data?: Record<string, unknown>) => {
                if (helperMethodCalled) {
                    return
                }
                helperMethodCalled = 'abort'
                helperMethodData = { message, data }
                this.tracer?.abort(message, data);
            },
            assert: async (truthy: boolean, errMsg: string) => {
                if (!truthy) {
                    await ctx.error(errMsg);
                    return;
                }
            },
            waitFor: async <T extends WaitType>(
                type: T,
                id: string,
                options: WaitOptionsForType<T> = {} as WaitOptionsForType<T>
            ): Promise<WaitResultWrapper<T>> => {
                // Check if wait has already been resolved (check wait state)
                const waitState = await this.storage.getWaitState(workflowId);
                if (waitState) {
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'debug',
                        message: 'waitFor: read existing wait state',
                        event: 'wait_for.read_existing_wait_state',
                        data: {
                            requestedType: type,
                            requestedId: id,
                            storedType: waitState.type,
                            storedId: waitState.id,
                            storedStatus: waitState.status,
                            hasResult: !!waitState.result,
                            isStale: waitState.type !== type || waitState.id !== id,
                            completedAt: waitState.completedAt,
                        },
                    });
                }
                if (waitState?.status === 'completed' && waitState.result) {
                    logger.info('wait completed, returning results', { callId: id, type: type })
                    // Rows written before the handlers agreed on the shape hold a bare payload
                    // (`ExternalApiResult` and friends) instead of a `WaitResultWrapper`; wrap
                    // those on read so a workflow resumed from an old row still gets a result.
                    const wrapper: WaitResultWrapper<T> = isWaitResultWrapper(waitState.result)
                        ? waitState.result as WaitResultWrapper<T>
                        : { timeout: false, result: waitState.result as WaitResult<T> };
                    const wr = wrapper as { timeout?: boolean; result?: unknown };
                    const groupLogData = extractGroupLogData(type, wr.timeout ? null : wr.result);
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'info',
                        message: 'Wait resolved, resuming: ' + type + ':' + id,
                        event: 'step.resumed',
                        data: {
                            waitType: type,
                            waitId: id,
                            timeout: wr.timeout ?? false,
                            hasResult: wr.result !== undefined,
                            ...groupLogData,
                        },
                    });
                    return wrapper;
                }

                // Import waitRegistry here to avoid circular dependencies
                const { waitRegistry } = await import('./wait-registry');
                const handler = waitRegistry.get(type);
                if (!handler) {
                    throw new Error(`Unknown wait type: ${type}`);
                }

                // Check if already complete
                const handlerContext: WaitHandlerContext = {
                    workflowId,
                    logger: logger.clone('wait-handler')
                };
                const result = await handler.checkCompletion(id, handlerContext);
                if (result) {
                    const groupLogData = extractGroupLogData(type, result);
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'info',
                        message: 'Wait completed via handler, resuming: ' + type + ':' + id,
                        event: 'step.resumed',
                        data: {
                            waitType: type,
                            waitId: id,
                            viaHandler: true,
                            ...groupLogData,
                        },
                    });
                    // Wrap the result
                    return {
                        timeout: false,
                        result: result as WaitResult<T>
                    };
                }

                // Not complete - setup waiting
                logger.info('setting up wait handler', { callId: id, type: type })
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'debug',
                    message: 'waitFor: not yet complete, proceeding to setupWait',
                    event: 'wait_for.check_completion_null',
                    data: { waitType: type, waitId: id },
                });
                const setupResult = await handler.setupWait(id, options, handlerContext);
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'debug',
                    message: 'waitFor: setupWait done',
                    event: 'wait_for.setup_wait_done',
                    data: { waitType: type, waitId: id, setupResult: setupResult ?? null },
                });

                // Determine final options based on handler's preference
                let finalOptions = options;
                if (setupResult && typeof setupResult === 'object' && 'skipWorkerWaitState' in setupResult && setupResult.skipWorkerWaitState) {
                    // Handler wants to control wait state options
                    finalOptions = {
                        ...options,
                        ...setupResult.waitStateOptions
                    };
                }

                // Store wait state separately from workflow data
                // Only set timeout if timeoutSeconds is explicitly provided and > 0
                const timeoutAt = (options.timeoutSeconds !== undefined && options.timeoutSeconds > 0)
                    ? new Date(Date.now() + options.timeoutSeconds * 1000)
                    : undefined;

                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'debug',
                    message: 'waitFor: creating wait state',
                    event: 'wait_for.create_wait_state',
                    data: {
                        waitType: type,
                        waitId: id,
                        hasTimeout: timeoutAt !== undefined,
                        timeoutAt,
                        finalOptions,
                    },
                });

                try {
                    await this.storage.createWaitState(workflowId, {
                        type,
                        id,
                        timeoutAt,
                        options: finalOptions
                    });
                } catch (error) {
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'error',
                        message: 'waitFor: createWaitState failed',
                        event: 'wait_for.create_wait_state_failed',
                        data: { waitType: type, waitId: id, error: (error as Error).message },
                    });
                    throw error;
                }

                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'debug',
                    message: 'waitFor: wait state created',
                    event: 'wait_for.wait_state_created',
                    data: { waitType: type, waitId: id },
                });

                // Mark workflow as waiting
                await this.updateWorkflowStatusWithValidation(workflowId, 'waiting');

                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'info',
                    message: `Waiting for ${type}: ${id}`,
                    event: 'step.waited',
                    data: { waitType: type, waitId: id },
                });

                // Suspend execution
                throw new WorkflowSuspendedError(`Waiting for ${type}: ${id}`);
            },
            createWorkflowGroup: async (name?: string) => {
                return this.storage.createWorkflowGroup(name);
            },
            addWorkflowToGroup: async (groupId: string, workflowIdToAdd: string) => {
                await this.storage.addWorkflowToGroup(groupId, workflowIdToAdd);
            },
            once: async <T>(fn: () => Promise<T> | T, options: { name: string; key?: string }) => {
                const actionKey = options.key ?? '';
                const existing = await this.storage.getOnceResult(workflowId, step.stepName, options.name, actionKey);
                if (existing !== undefined) {
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'debug',
                        message: `once: returning cached result for '${options.name}' (key: '${actionKey}')`,
                        event: 'once.hit',
                        data: { actionName: options.name, actionKey, existing },
                    });
                    return existing as T;
                }

                let result: T;
                try {
                    result = await fn();
                } catch (error) {
                    const errorMessage = error instanceof Error ? error.message : String(error);
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'error',
                        message: `once: running once throw error`,
                        event: 'once.error',
                        data: { actionName: options.name, actionKey, errorMessage },
                    });

                    throw error;
                }
                if (result === undefined || JSON.stringify(result) === undefined) {
                    throw new Error(`once: result of '${options.name}' must be JSON-serializable (got ${typeof result})`);
                }

                await this.storage.saveOnceResult(workflowId, step.stepName, options.name, actionKey, result);
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'info',
                    message: `once: executed and saved result for '${options.name}' (key: '${actionKey}')`,
                    event: 'once.executed',
                    data: { actionName: options.name, actionKey },
                });

                // Re-read so concurrent winners of a race return the same stored value
                const stored = await this.storage.getOnceResult(workflowId, step.stepName, options.name, actionKey);
                return (stored ?? result) as T;
            },
            logger: { logger: stepLogger }
        };

        try {
            this.logWorkflowEvent(workflowId, wfInstance.name, {
                stepId: step.id,
                stepName: step.stepName,
                level: 'debug',
                message: '----> Step execution start <----',
                event: 'step.started',
            });
            await this.runWithStepContext(
                workflowId, wfInstance, step, tracingMetadata,
                () => stepDef.execute(ctx),
            );

            if (helperMethodCalled) {
                let status: StepStatus
                switch (helperMethodCalled) {
                    case 'abort': status = 'aborted'; break
                    case 'complete': status = 'completed'; break
                    case 'error': status = 'failed'; break
                }
                const { message, data } = helperMethodData!;
                logger.log(helperMethodCalled === 'error' ? 'error' : 'info', "Helper method called", { stepName: step.stepName, helperMethodCalled, message, data });
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: helperMethodCalled === 'error' ? 'error' : helperMethodCalled === 'abort' ? 'warn' : 'info',
                    message: `Step ${helperMethodCalled}: ${message}`,
                    event: `step.${helperMethodCalled}`,
                    data: data ? { reason: message, ...data } : { reason: message },
                });
                await this.updateStepStatusWithValidation(step.id, step.status, status);
                await this.storage.updateStepStatusMessage(step.id, message, data);
                // Use validated status update to prevent invalid transitions
                await this.updateWorkflowStatusWithValidation(workflowId, status);
                await this.storage.updateWorkflowStatusMessage(workflowId, message, data);
                await this.storage.abortRemainingSteps(workflowId, step.id);
            } else {
                await this.updateStepStatusWithValidation(step.id, step.status, 'completed');
                logger.info("Step completed", { stepName: step.stepName });
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'info',
                    message: '----> Step completed successfully <----',
                    event: 'step.completed',
                });
            }

        } catch (error) {
            // Re-throw WorkflowSuspendedError immediately without retries
            if (error instanceof WorkflowSuspendedError) {
                // Mark step as waiting to match workflow status
                await this.updateStepStatusWithValidation(step.id, step.status, 'waiting');
                throw error;
            }

            if ((error as Error).message.includes('terminated') || (error as Error).message.includes('completed') || (error as Error).message.includes('aborted')) {
                // Mark step as failed before re-throwing
                await this.updateStepStatusWithValidation(step.id, step.status, 'failed');
                await this.storage.updateStepStatusMessage(step.id, (error as Error).message);
                throw error;
            }

            // Don't retry configuration errors (like unknown wait types)
            const isConfigurationError = (error as Error).message.includes('Unknown wait type');

            const definition = workflow.getDefinition();
            const maxRetries = definition.maxRetries ?? 3;

            if (!isConfigurationError && step.retryCount < maxRetries) {
                await this.storage.incrementStepRetryCount(step.id);
                const retryDelayMs = definition.retryDelayMs ?? 1000;
                logger.warn("Step threw exception, retrying", { stepName: step.stepName, retryDelayMs, attempt: step.retryCount + 1, maxRetries, error: (error as Error).message });
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'warn',
                    message: `Retrying step (attempt ${step.retryCount + 1}/${maxRetries}) after ${retryDelayMs}ms: ${(error as Error).message}`,
                    event: 'step.retried',
                    data: { attempt: step.retryCount + 1, maxRetries, retryDelayMs, error: (error as Error).message },
                });
                const retryAfter = new Date(Date.now() + retryDelayMs);
                await this.storage.scheduleStepRetry(step.id, retryAfter, workflowId);

                // Check if workflow was suspended due to retry
                const currentWorkflow = await this.storage.getWorkflowInstance(workflowId);
                if (currentWorkflow?.status === 'retry') {
                    // Release the rate limiter slot since the workflow is now suspended.
                    // When pullPendingWorkflows picks it up again, a fresh recordWorkflowStart
                    // will re-acquire the slot. This prevents double-counting the same workflow.
                    if (this.rateLimiter) {
                        this.rateLimiter.recordWorkflowEnd(currentWorkflow.name, currentWorkflow.id);
                    }
                    // Workflow has been suspended, throw suspension error
                    throw new WorkflowSuspendedError(`Workflow suspended for step retry: ${step.stepName}`);
                }

            } else {
                await this.updateStepStatusWithValidation(step.id, step.status, 'failed');
                const errorMessage = (error as Error).message;
                logger.error("Step failed permanently after retries", { stepName: step.stepName, maxRetries, error: errorMessage, stack: (error as Error).stack });
                this.logWorkflowEvent(workflowId, wfInstance.name, {
                    stepId: step.id,
                    stepName: step.stepName,
                    level: 'error',
                    message: `Step failed permanently after ${maxRetries} retries: ${errorMessage}`,
                    event: 'step.failed_permanently',
                    data: { maxRetries, error: errorMessage },
                });
                await this.storage.updateStepStatusMessage(step.id, errorMessage, { stack: (error as Error).stack });
                // Throw exception to fail the workflow
                throw new Error(`Step '${step.stepName}' failed permanently after ${maxRetries} retries: ${errorMessage}`);
            }
        }
        finally {
            clearInterval(heartbeatTimer);

            // Get final step status for tracing
            const finalStep = await this.storage.getStepInstance(workflowId, step.stepName);
            if (finalStep) {
                this.tracer?.endStep(step.id, finalStep.status);
                const stepDurationMs = Date.now() - stepStartTime;
                this.metrics.timing('step.duration', stepDurationMs, { workflow_name: wfInstance.name, step_name: step.stepName, workflow_id: workflowId, status: finalStep.status });
                this.metrics.increment('step.completed', 1, { workflow_name: wfInstance.name, step_name: step.stepName, workflow_id: workflowId, status: finalStep.status });

                // Clean up wait state if step reached terminal state
                if (['completed', 'failed', 'aborted'].includes(finalStep.status)) {
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'debug',
                        message: 'processStep: deleting wait state',
                        event: 'process_step.delete_wait_state',
                        data: { finalStepStatus: finalStep.status },
                    });
                    await this.storage.deleteWaitState(workflowId);
                } else {
                    this.logWorkflowEvent(workflowId, wfInstance.name, {
                        stepId: step.id,
                        stepName: step.stepName,
                        level: 'debug',
                        message: 'processStep: keeping wait state (step not terminal)',
                        event: 'process_step.skip_delete_wait_state',
                        data: { finalStepStatus: finalStep.status },
                    });
                }
            }
        }
    }
}
