import { WorkflowInstance, StepInstance, WorkflowStatus, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions, DEFAULT_WORKFLOW_PRIORITY, normalizeWorkflowPriority } from '../../workflow';
import { WorkflowStorage, WorkflowGroup, ListWorkflowsOptions, WorkflowDateField, WorkflowPauseMode, WorkflowPurgeFilter } from '../storage';


// Mock WorkflowStorage
export class MockWorkflowStorage implements WorkflowStorage {
    private workflows: WorkflowInstance[] = [];
    private steps: StepInstance[] = [];
    private groups: WorkflowGroup[] = [];
    private groupMembers: { groupId: string; workflowId: string }[] = [];
    private workflowIdCounter = 1;
    private stepIdCounter = 1;
    private groupIdCounter = 1;



    async scheduleWorkflowWithSteps(workflowName: string, initialData: WorkflowDataObject, steps: { name: string; data: WorkflowDataObject; orderIndex?: number }[], options?: ScheduleWorkflowOptions): Promise<{ workflowId: string; }> {
        const id = `wf-${this.workflowIdCounter++}`;
        this.workflows.push({
            id,
            name: workflowName,
            status: 'pending',
            data: initialData,
            initialData,
            retryCount: 0,
            retryDelayMs: 1000,
            customId: options?.customId,
            executeAfter: options?.executeAfter,
            traceId: options?.traceId,
            priority: options?.priority !== undefined ? normalizeWorkflowPriority(options.priority) : DEFAULT_WORKFLOW_PRIORITY,
            createdAt: new Date(),
            updatedAt: new Date(),
            startedAt: undefined,
            finishedAt: undefined
        });

        // Create steps atomically
        const stepsWithIndices = steps.map((step, index) => ({
            ...step,
            orderIndex: step.orderIndex ?? index
        }));

        for (const step of stepsWithIndices) {
            this.steps.push({
                id: `step-${this.stepIdCounter++}`,
                workflowId: id,
                stepName: step.name,
                status: 'pending',
                data: step.data,
                retryCount: 0,
                retryDelayMs: 1000,
                createdAt: new Date(),
                updatedAt: new Date(),
                startedAt: undefined,
                finishedAt: undefined,
                // Store orderIndex for mock testing
                orderIndex: step.orderIndex
            } as any);
        }

        return { workflowId: id };
    }

    async pullPendingWorkflows(limit: number, workflowName?: string | string[]): Promise<WorkflowInstance[]> {
        const now = new Date();
        let nameFilter: (w: WorkflowInstance) => boolean;
        if (workflowName === undefined) {
            nameFilter = () => true;
        } else if (typeof workflowName === 'string') {
            nameFilter = (w) => w.name === workflowName;
        } else {
            const allowed = new Set(workflowName);
            nameFilter = (w) => allowed.has(w.name);
        }

        const available = this.workflows
            .filter(w =>
                // Normal pending workflows
                ((w.status === 'pending') ||
                    // Running workflows with expired leases
                    (w.status === 'running' && (!w.leasedUntil || w.leasedUntil < now)) ||
                    // Retry workflows that are ready
                    (w.status === 'retry'))
                && (!w.executeAfter || w.executeAfter <= now) // execute after is used with retry and pending status (for schduling workflow for the future)
            )
            .filter(nameFilter)
            .sort((a, b) => {
                const pa = a.priority ?? DEFAULT_WORKFLOW_PRIORITY;
                const pb = b.priority ?? DEFAULT_WORKFLOW_PRIORITY;
                if (pa !== pb) return pb - pa;
                return a.createdAt.getTime() - b.createdAt.getTime();
            })
            .slice(0, limit);

        // Set status to running and add lease
        available.forEach(w => {
            w.status = 'running';
            w.leasedUntil = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes from now
            // Set startedAt when status becomes running (if not already set)
            if (!w.startedAt) {
                w.startedAt = new Date();
            }
        });

        return available;
    }

    async updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.status = status;
            wf.updatedAt = new Date();

            // Set timestamps based on status transitions
            if (status === 'running' && !wf.startedAt) {
                wf.startedAt = new Date();
            } else if (status === 'completed' || status === 'failed' || status === 'aborted') {
                if (!wf.finishedAt) {
                    wf.finishedAt = new Date();
                }
            }
        }
    }

    async updateWorkflowData(workflowId: string, data: WorkflowDataObject): Promise<void> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.data = data;
            wf.updatedAt = new Date();
        }
    }

    async updateWorkflowStatusMessage(workflowId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.statusMessages = statusMessage;
            wf.statusData = statusData;
            wf.updatedAt = new Date();
        }
    }

    async updateWorkflowExecuteAfter(workflowId: string, executeAfter: Date): Promise<void> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.executeAfter = executeAfter;
            wf.updatedAt = new Date();
        }
    }

    async abortRemainingSteps(workflowId: string, currentStepId?: string): Promise<void> {
        this.steps
            .filter(s => s.workflowId === workflowId && s.id !== currentStepId && s.status !== 'completed' && s.status !== 'failed' && s.status !== 'aborted')
            .forEach(s => {
                s.status = 'aborted';
                s.updatedAt = new Date();
            });
    }

    async pullPendingSteps(workflowId: string, limit: number, now: Date = new Date()): Promise<StepInstance[]> {
        const available = this.steps
            .filter(s => s.workflowId === workflowId &&
                // Normal pending steps
                (s.status === 'pending') ||
                // Running steps with expired leases
                (s.status === 'running' && (!s.leasedUntil || s.leasedUntil < now))
            )
            .filter(s => !s.retryAfter || s.retryAfter <= now)
            // Sort by orderIndex for proper execution order
            .sort((a, b) => ((a as any).orderIndex ?? 0) - ((b as any).orderIndex ?? 0))
            .slice(0, limit);

        // Set status to running and add lease
        available.forEach(s => {
            s.status = 'running';
            s.leasedUntil = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes from now
            // Set startedAt when status becomes running (if not already set)
            if (!s.startedAt) {
                s.startedAt = new Date();
            }
        });

        return available;
    }

    async updateStepStatus(stepId: string, status: StepStatus, data?: WorkflowDataObject): Promise<void> {
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.status = status;
            if (data !== undefined) {
                step.data = data;
            }
            step.updatedAt = new Date();

            // Set timestamps based on status transitions
            if (status === 'running' && !step.startedAt) {
                step.startedAt = new Date();
            } else if (status === 'completed' || status === 'failed' || status === 'aborted') {
                if (!step.finishedAt) {
                    step.finishedAt = new Date();
                }
            }
        }
    }

    async updateStepData(stepId: string, data: WorkflowDataObject): Promise<void> {
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.data = data;
            step.updatedAt = new Date();
        }
    }

    async updateStepStatusMessage(stepId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void> {
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.statusMessages = statusMessage;
            step.statusData = statusData;
            step.updatedAt = new Date();
        }
    }

    async incrementStepRetryCount(stepId: string): Promise<void> {
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.retryCount++;
            step.updatedAt = new Date();
        }
    }



    async scheduleStepRetry(stepId: string, retryAfter: Date, workflowId?: string): Promise<void> {
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.status = 'pending';
            step.retryAfter = retryAfter;
            step.updatedAt = new Date();
        }

        // If workflowId provided, suspend workflow immediately
        if (workflowId) {
            await this.updateWorkflowStatus(workflowId, 'retry');
            await this.updateWorkflowExecuteAfter(workflowId, retryAfter);
        }
    }

    async getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null> {
        return this.workflows.find(w => w.id === workflowId) || null;
    }

    async getWorkflowInstancesByTraceId(traceId: string): Promise<WorkflowInstance[]> {
        return this.workflows.filter(w => w.traceId === traceId);
    }

    async getWorkflowInstancesByIds(workflowIds: string[]): Promise<WorkflowInstance[]> {
        return this.workflows.filter(w => workflowIds.includes(w.id));
    }

    async findWorkflow(id?: string, customId?: string): Promise<WorkflowInstance | null> {
        if (!id && !customId) {
            return null;
        }

        return this.workflows.find(w =>
            (id && w.id === id) || (customId && w.customId === customId)
        ) || null;
    }

    async listWorkflows(options?: ListWorkflowsOptions): Promise<{ workflows: WorkflowInstance[]; total: number }> {
        let filtered = [...this.workflows];

        if (options?.status) {
            filtered = filtered.filter(w => w.status === options.status);
        }

        if (options?.name) {
            filtered = filtered.filter(w => w.name === options.name);
        }

        if (options?.priority !== undefined) {
            filtered = filtered.filter(w => (w.priority ?? DEFAULT_WORKFLOW_PRIORITY) === options.priority);
        }

        if (options?.traceId) {
            filtered = filtered.filter(w => w.traceId === options.traceId);
        }

        if (options?.createdAfter) {
            filtered = filtered.filter(w => w.createdAt >= options.createdAfter!);
        }

        if (options?.createdBefore) {
            filtered = filtered.filter(w => w.createdAt <= options.createdBefore!);
        }

        const dateField = this.dateField(options?.dateField);

        if (options?.dateFrom) {
            const from = options.dateFrom.getTime();
            filtered = filtered.filter(w => {
                const value = w[dateField]?.getTime();
                return value !== undefined && value >= from;
            });
        }

        if (options?.dateTo) {
            const to = options.dateTo.getTime();
            filtered = filtered.filter(w => {
                const value = w[dateField]?.getTime();
                return value !== undefined && value <= to;
            });
        }

        const sortBy = this.dateField(options?.sortBy);
        const sortOrder = options?.sortOrder === 'asc' ? 1 : -1;

        filtered.sort((a, b) => {
            const av = a[sortBy]?.getTime();
            const bv = b[sortBy]?.getTime();

            // undefined dates always sort last, regardless of direction
            const avNorm = av ?? (sortOrder === 1 ? Infinity : -Infinity);
            const bvNorm = bv ?? (sortOrder === 1 ? Infinity : -Infinity);

            if (avNorm !== bvNorm) {
                return (avNorm - bvNorm) * sortOrder;
            }

            // Stable tiebreak by createdAt (then id)
            const createdDiff = a.createdAt.getTime() - b.createdAt.getTime();
            if (createdDiff !== 0) return createdDiff * sortOrder;
            return a.id.localeCompare(b.id);
        });

        const total = filtered.length;
        const limit = options?.limit || 50;
        const offset = options?.offset || 0;

        const workflows = filtered.slice(offset, offset + limit);

        return { workflows, total };
    }

    private dateField(field?: WorkflowDateField): 'createdAt' | 'updatedAt' | 'startedAt' | 'finishedAt' {
        switch (field) {
            case 'updated_at':
                return 'updatedAt';
            case 'started_at':
                return 'startedAt';
            case 'finished_at':
                return 'finishedAt';
            case 'created_at':
            default:
                return 'createdAt';
        }
    }

    async getWorkflowStatusCounts(dateFrom: Date, dateTo: Date): Promise<Array<{ name: string; status: string; count: number }>> {
        const filtered = this.workflows.filter(w =>
            w.createdAt >= dateFrom && w.createdAt <= dateTo
        );

        const groupMap = new Map<string, Map<string, number>>();
        for (const wf of filtered) {
            let statusMap = groupMap.get(wf.name);
            if (!statusMap) {
                statusMap = new Map<string, number>();
                groupMap.set(wf.name, statusMap);
            }
            statusMap.set(wf.status, (statusMap.get(wf.status) || 0) + 1);
        }

        const result: Array<{ name: string; status: string; count: number }> = [];
        for (const [name, statusMap] of groupMap) {
            for (const [status, count] of statusMap) {
                result.push({ name, status, count });
            }
        }

        result.sort((a, b) => a.name.localeCompare(b.name) || a.status.localeCompare(b.status));
        return result;
    }

    async getPendingWorkflowPriorityCounts(dateFrom: Date, dateTo: Date): Promise<Array<{ name: string; priority: number; count: number }>> {
        const filtered = this.workflows.filter(w =>
            w.status === 'pending' &&
            w.createdAt >= dateFrom && w.createdAt <= dateTo
        );

        const groupMap = new Map<string, Map<number, number>>();
        for (const wf of filtered) {
            const priority = wf.priority ?? DEFAULT_WORKFLOW_PRIORITY;
            let priorityMap = groupMap.get(wf.name);
            if (!priorityMap) {
                priorityMap = new Map<number, number>();
                groupMap.set(wf.name, priorityMap);
            }
            priorityMap.set(priority, (priorityMap.get(priority) || 0) + 1);
        }

        const result: Array<{ name: string; priority: number; count: number }> = [];
        for (const [name, priorityMap] of groupMap) {
            for (const [priority, count] of priorityMap) {
                result.push({ name, priority, count });
            }
        }

        result.sort((a, b) => a.name.localeCompare(b.name) || b.priority - a.priority);
        return result;
    }

    async getWorkflowCountsByStatus(workflowName?: string, statuses?: WorkflowStatus[]): Promise<Array<{ status: string; count: number }>> {
        let filtered = this.workflows;

        if (workflowName) {
            filtered = filtered.filter(w => w.name === workflowName);
        }

        if (statuses && statuses.length > 0) {
            filtered = filtered.filter(w => statuses.includes(w.status as WorkflowStatus));
        }

        const counts = new Map<string, number>();
        for (const wf of filtered) {
            counts.set(wf.status, (counts.get(wf.status) || 0) + 1);
        }

        const result = Array.from(counts.entries()).map(([status, count]) => ({ status, count }));
        result.sort((a, b) => a.status.localeCompare(b.status));
        return result;
    }

    async getStepStatusCounts(workflowName: string, dateFrom: Date, dateTo: Date): Promise<Array<{ stepName: string; status: string; count: number }>> {
        const workflowIds = this.workflows
            .filter(w => w.name === workflowName && w.createdAt >= dateFrom && w.createdAt <= dateTo)
            .map(w => w.id);

        const workflowIdSet = new Set(workflowIds);
        const filteredSteps = this.steps.filter(s => workflowIdSet.has(s.workflowId));

        const groupMap = new Map<string, Map<string, number>>();
        for (const step of filteredSteps) {
            let statusMap = groupMap.get(step.stepName);
            if (!statusMap) {
                statusMap = new Map<string, number>();
                groupMap.set(step.stepName, statusMap);
            }
            statusMap.set(step.status, (statusMap.get(step.status) || 0) + 1);
        }

        const result: Array<{ stepName: string; status: string; count: number }> = [];
        for (const [stepName, statusMap] of groupMap) {
            for (const [status, count] of statusMap) {
                result.push({ stepName, status, count });
            }
        }

        result.sort((a, b) => a.stepName.localeCompare(b.stepName) || a.status.localeCompare(b.status));
        return result;
    }

    async getStepInstance(workflowId: string, stepName: string): Promise<StepInstance | null> {
        return this.steps.find(s => s.workflowId === workflowId && s.stepName === stepName) || null;
    }

    async getWorkflowSteps(workflowId: string, status?: StepStatus): Promise<StepInstance[]> {
        return this.steps
            .filter(s => s.workflowId === workflowId)
            .filter(s => status ? s.status === status : true)
            .sort((a, b) => ((a as any).orderIndex ?? 0) - ((b as any).orderIndex ?? 0));
    }

    async extendWorkflowLease(workflowId: string, leasedUntil: Date): Promise<void> {
        // Mock implementation - update the lease
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.leasedUntil = leasedUntil;
            wf.updatedAt = new Date();
        }
    }

    async extendStepLease(stepId: string, leasedUntil: Date): Promise<void> {
        // Mock implementation - update the lease
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.leasedUntil = leasedUntil;
            step.updatedAt = new Date();
        }
    }

    // Group management methods
    async createWorkflowGroup(name?: string, waitingWorkflowId?: string): Promise<string> {
        const id = `group-${this.groupIdCounter++}`;
        const now = new Date();
        this.groups.push({
            id,
            name,
            totalTasks: 0,
            completedTasks: 0,
            failedTasks: 0,
            waitingWorkflowId,
            status: 'active',
            createdAt: now,
            updatedAt: now
        });
        return id;
    }

    async addWorkflowToGroup(groupId: string, workflowId: string): Promise<void> {
        // Check if already exists (mock doesn't enforce unique constraint strictly)
        const existing = this.groupMembers.find(m => m.groupId === groupId && m.workflowId === workflowId);
        if (!existing) {
            this.groupMembers.push({ groupId, workflowId });
            // Auto-increment totalTasks when adding a workflow to the group
            const group = this.groups.find(g => g.id === groupId);
            if (group) {
                group.totalTasks++;
            }
        }
    }

    async incrementGroupCompletedTasks(groupId: string): Promise<void> {
        const group = this.groups.find(g => g.id === groupId);
        if (group) {
            group.completedTasks++;
            if (group.completedTasks + group.failedTasks >= group.totalTasks) {
                // Group completes when all tasks are done, regardless of failures
                group.status = 'completed';
            }
        }
    }

    async incrementGroupFailedTasks(groupId: string): Promise<void> {
        const group = this.groups.find(g => g.id === groupId);
        if (group) {
            group.failedTasks++;
            if (group.completedTasks + group.failedTasks >= group.totalTasks) {
                // Group fails only if ALL tasks failed, otherwise it completes
                group.status = group.completedTasks === 0 ? 'failed' : 'completed';
            }
        }
    }

    async getWorkflowGroup(groupId: string): Promise<WorkflowGroup | null> {
        return this.groups.find(g => g.id === groupId) || null;
    }

    async getWorkflowsInGroup(groupId: string): Promise<WorkflowInstance[]> {
        const memberWorkflowIds = this.groupMembers
            .filter(m => m.groupId === groupId)
            .map(m => m.workflowId);

        return this.workflows.filter(w => memberWorkflowIds.includes(w.id));
    }

    async setGroupWaitingWorkflow(groupId: string, workflowId: string | null): Promise<void> {
        const group = this.groups.find(g => g.id === groupId);
        if (group) {
            group.waitingWorkflowId = workflowId || undefined;
        }
    }

    async getWorkflowGroupsForWorkflow(workflowId: string): Promise<string[]> {
        return this.groupMembers
            .filter(m => m.workflowId === workflowId)
            .map(m => m.groupId);
    }

    // Time delay management methods
    private timeDelays: Array<{ id: string; workflowId: string; completionTime: Date; createdAt: Date }> = [];

    async createTimeDelay(delay: { id: string; workflowId: string; completionTime: Date; createdAt: Date }): Promise<void> {
        this.timeDelays.push(delay);
    }

    async getTimeDelay(delayId: string): Promise<{ id: string; workflowId: string; completionTime: Date; createdAt: Date } | null> {
        return this.timeDelays.find(d => d.id === delayId) || null;
    }

    async getTimeDelaysDueBefore(dueBefore: Date): Promise<Array<{ id: string; workflowId: string; completionTime: Date; createdAt: Date }>> {
        return this.timeDelays
            .filter(d => d.completionTime <= dueBefore)
            .sort((a, b) => a.completionTime.getTime() - b.completionTime.getTime());
    }

    async deleteTimeDelay(delayId: string): Promise<void> {
        this.timeDelays = this.timeDelays.filter(d => d.id !== delayId);
    }

    // Helper methods for testing
    createWorkflow(workflow: WorkflowInstance): void {
        this.workflows.push(workflow);
    }

    getWorkflows(): WorkflowInstance[] {
        return this.workflows;
    }

    getSteps(): StepInstance[] {
        return this.steps;
    }

    getGroups(): WorkflowGroup[] {
        return this.groups;
    }

    getGroupMembers(): { groupId: string; workflowId: string }[] {
        return this.groupMembers;
    }

    getTimeDelays(): Array<{ id: string; workflowId: string; completionTime: Date; createdAt: Date }> {
        return this.timeDelays;
    }

    // Wait state management
    private waitStates: Map<string, { type: string; id: string; timeoutAt?: Date; options: any; status: 'waiting' | 'completed' | 'cancelled'; result?: any; completedAt?: Date }> = new Map();

    async createWaitState(workflowId: string, waitInfo: { type: string; id: string; timeoutAt?: Date; options: any }): Promise<void> {
        this.waitStates.set(workflowId, {
            ...waitInfo,
            status: 'waiting'
        });
    }

    async getWaitState(workflowId: string): Promise<{ type: string; id: string; timeoutAt?: Date | null; options: any; status: 'waiting' | 'completed' | 'cancelled'; result?: any; completedAt?: Date | null } | null> {
        const waitState = this.waitStates.get(workflowId);
        if (!waitState) return null;

        return {
            type: waitState.type,
            id: waitState.id,
            timeoutAt: waitState.timeoutAt,
            options: waitState.options,
            status: waitState.status,
            result: waitState.result ?? null,
            completedAt: waitState.completedAt ?? null
        };
    }

    async updateWaitState(workflowId: string, updates: Partial<{ status: 'waiting' | 'completed' | 'cancelled'; result: any; completedAt: Date; timeoutAt: Date; options: any }>): Promise<void> {
        const existing = this.waitStates.get(workflowId);
        if (existing) {
            this.waitStates.set(workflowId, { ...existing, ...updates });
        }
    }

    async deleteWaitState(workflowId: string): Promise<void> {
        this.waitStates.delete(workflowId);
    }

    // Idempotent once-action results (per step)
    private onceResults: Map<string, unknown> = new Map();

    private onceKey(workflowId: string, stepName: string, actionName: string, actionKey: string): string {
        return `${workflowId}:${stepName}:${actionName}:${actionKey}`;
    }

    async getOnceResult(workflowId: string, stepName: string, actionName: string, actionKey: string): Promise<unknown> {
        const key = this.onceKey(workflowId, stepName, actionName, actionKey);
        return this.onceResults.get(key);
    }

    async saveOnceResult(workflowId: string, stepName: string, actionName: string, actionKey: string, result: unknown): Promise<void> {
        const key = this.onceKey(workflowId, stepName, actionName, actionKey);
        if (!this.onceResults.has(key)) {
            this.onceResults.set(key, result);
        }
    }

    async getExpiredWaitStates(beforeDate: Date): Promise<Array<{ workflowId: string; type: string; id: string; timeoutAt: Date; options: any }>> {
        const expired: Array<{ workflowId: string; type: string; id: string; timeoutAt: Date; options: any }> = [];
        for (const [workflowId, waitState] of this.waitStates.entries()) {
            if (waitState.status === 'waiting' && waitState.timeoutAt && waitState.timeoutAt <= beforeDate) {
                expired.push({
                    workflowId,
                    type: waitState.type,
                    id: waitState.id,
                    timeoutAt: waitState.timeoutAt,
                    options: waitState.options
                });
            }
        }
        return expired;
    }

    async deleteCompletedWaitStatesOlderThan(cutoffDate: Date): Promise<void> {
        for (const [workflowId, waitState] of this.waitStates.entries()) {
            if (waitState.status === 'completed' && waitState.completedAt && waitState.completedAt < cutoffDate) {
                this.waitStates.delete(workflowId);
            }
        }
    }

    async getPendingWaitStatesByType(waitType: string, dueBefore: Date): Promise<Array<{ workflowId: string; waitId: string; options: any }>> {
        const pending: Array<{ workflowId: string; waitId: string; options: any }> = [];
        for (const [workflowId, waitState] of this.waitStates.entries()) {
            if (waitState.type === waitType &&
                waitState.status === 'waiting' &&
                waitState.options.nextCheckAt) {
                const checkAt = new Date(waitState.options.nextCheckAt);
                if (checkAt <= dueBefore) {
                    pending.push({
                        workflowId,
                        waitId: waitState.id,
                        options: waitState.options
                    });
                }
            }
        }
        return pending;
    }

    // Pending purge

    private pendingPurgeTargets(filter: WorkflowPurgeFilter = {}): WorkflowInstance[] {
        return this.workflows.filter(w => {
            if (w.status !== 'pending') return false;
            if (filter.name && w.name !== filter.name) return false;
            if (filter.olderThan && w.createdAt >= filter.olderThan) return false;
            return true;
        });
    }

    async countPendingWorkflows(filter: WorkflowPurgeFilter = {}): Promise<number> {
        return this.pendingPurgeTargets(filter).length;
    }

    async purgePendingWorkflows(filter: WorkflowPurgeFilter = {}): Promise<{ deletedCount: number }> {
        const limit = filter.limit ?? 1000;
        if (!Number.isInteger(limit) || limit <= 0 || limit > 100000) {
            throw new Error('Invalid limit parameter');
        }
        const targets = this.pendingPurgeTargets(filter).slice(0, limit);
        const ids = new Set(targets.map(w => w.id));
        if (ids.size === 0) return { deletedCount: 0 };
        this.workflows = this.workflows.filter(w => !ids.has(w.id));
        this.steps = this.steps.filter(s => !ids.has(s.workflowId));
        this.timeDelays = this.timeDelays.filter(d => !ids.has(d.workflowId));
        for (const id of ids) this.waitStates.delete(id);
        this.groupMembers = this.groupMembers.filter(m => !ids.has(m.workflowId));
        return { deletedCount: ids.size };
    }

    // Data cleanup methods
    async deleteCompletedWorkflowsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }> {
        const toDelete = this.workflows
            .filter(w => w.status === 'completed' && w.finishedAt && w.finishedAt < olderThan)
            .slice(0, limit);

        const idsToDelete = new Set(toDelete.map(w => w.id));
        this.workflows = this.workflows.filter(w => !idsToDelete.has(w.id));

        return { deletedCount: toDelete.length };
    }

    async deleteOrphanedWorkflowGroupsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }> {
        const groupIdsWithMembers = new Set(this.groupMembers.map(m => m.groupId));
        const toDelete = this.groups
            .filter(g => !groupIdsWithMembers.has(g.id) && g.updatedAt < olderThan)
            .slice(0, limit);

        const idsToDelete = new Set(toDelete.map(g => g.id));
        this.groups = this.groups.filter(g => !idsToDelete.has(g.id));

        return { deletedCount: toDelete.length };
    }

    async deleteCompletedWorkflowGroupsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }> {
        const toDelete = this.groups
            .filter(g => g.status === 'completed' && g.updatedAt < olderThan)
            .slice(0, limit);

        const idsToDelete = new Set(toDelete.map(g => g.id));
        this.groups = this.groups.filter(g => !idsToDelete.has(g.id));

        return { deletedCount: toDelete.length };
    }

    // Paused workflow names

    private pausedWorkflowNames = new Map<string, WorkflowPauseMode>();

    async addPausedWorkflowName(name: string, mode: WorkflowPauseMode = 'drain'): Promise<void> {
        this.pausedWorkflowNames.set(name, mode);
    }

    async removePausedWorkflowName(name: string): Promise<void> {
        this.pausedWorkflowNames.delete(name);
    }

    async isWorkflowNamePaused(name: string): Promise<boolean> {
        return this.pausedWorkflowNames.has(name);
    }

    async getPausedWorkflowNames(): Promise<string[]> {
        return Array.from(this.pausedWorkflowNames.keys()).sort();
    }

    async getPausedWorkflowNameModes(): Promise<Array<{ name: string; mode: WorkflowPauseMode }>> {
        return Array.from(this.pausedWorkflowNames.entries())
            .map(([name, mode]) => ({ name, mode }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    // Force-start workflow

    private forceStartWorkflowIds = new Set<string>();

    async setForceStartFlag(workflowId: string): Promise<void> {
        this.forceStartWorkflowIds.add(workflowId);
    }

    async getForceStartWorkflows(limit: number): Promise<WorkflowInstance[]> {
        const results: WorkflowInstance[] = [];
        for (const wf of this.workflows) {
            if (this.forceStartWorkflowIds.has(wf.id) && (wf.status === 'pending' || wf.status === 'retry')) {
                results.push(wf);
            }
        }
        results.sort((a, b) => {
            const pa = a.priority ?? DEFAULT_WORKFLOW_PRIORITY;
            const pb = b.priority ?? DEFAULT_WORKFLOW_PRIORITY;
            if (pa !== pb) return pb - pa;
            return a.createdAt.getTime() - b.createdAt.getTime();
        });
        return results.slice(0, limit);
    }

    async claimForceStartWorkflow(workflowId: string): Promise<WorkflowInstance | null> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (!wf || !this.forceStartWorkflowIds.has(workflowId)) return null;
        if (wf.status !== 'pending' && wf.status !== 'retry') return null;

        this.forceStartWorkflowIds.delete(workflowId);
        wf.status = 'running';
        wf.leasedUntil = new Date(Date.now() + 5 * 60 * 1000);
        wf.startedAt = wf.startedAt || new Date();
        wf.updatedAt = new Date();
        return wf;
    }

}
