import { WaitOptionsForType, WaitType } from "../wait-registry";
import { WorkflowInstance, WorkflowStatus, StepInstance, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions, WorkflowStep } from "../workflow";

export interface WorkflowGroup {
    id: string;
    name?: string;
    totalTasks: number;
    completedTasks: number;
    failedTasks: number;
    waitingWorkflowId?: string;
    status: 'active' | 'completed' | 'failed';
    createdAt: Date;
    updatedAt: Date;
}

export type WorkflowDateField = 'created_at' | 'updated_at' | 'started_at' | 'finished_at';
export type WorkflowSortOrder = 'asc' | 'desc';

/**
 * How a workflow-type pause behaves:
 * - 'drain': stop picking up NEW workflows of this type, but let already-running
 *   instances run to completion.
 * - 'stop': additionally halt in-flight instances at the next step boundary, so
 *   they must be unpaused before they can finish.
 */
export type WorkflowPauseMode = 'drain' | 'stop';

export interface WorkflowPurgeFilter {
    /** Only purge runs of this workflow name. */
    name?: string;
    /** Only purge runs created before this instant. */
    olderThan?: Date;
    /** Hard cap on rows removed in one call (default 1000, max 100000). */
    limit?: number;
}

export interface ListWorkflowsOptions {
    limit?: number;
    offset?: number;
    status?: WorkflowStatus;
    name?: string;
    priority?: number;
    traceId?: string;
    createdAfter?: Date;
    createdBefore?: Date;
    dateField?: WorkflowDateField;
    dateFrom?: Date;
    dateTo?: Date;
    sortBy?: WorkflowDateField;
    sortOrder?: WorkflowSortOrder;
}

export interface WorkflowStorage {
    /** Atomic workflow scheduling that creates both workflow and steps in a single transaction */
    scheduleWorkflowWithSteps(workflowName: string, initialData: WorkflowDataObject, steps: { name: string; data: WorkflowDataObject; orderIndex?: number }[], options?: ScheduleWorkflowOptions): Promise<{ workflowId: string; }>;
    findWorkflow(id?: string, customId?: string): Promise<WorkflowInstance | null>;
    pullPendingWorkflows(limit: number, workflowName?: string | string[]): Promise<WorkflowInstance[]>;
    listWorkflows(options?: ListWorkflowsOptions): Promise<{ workflows: WorkflowInstance[]; total: number }>;
    updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void>;
    updateWorkflowData(workflowId: string, data: WorkflowDataObject): Promise<void>;
    updateWorkflowStatusMessage(workflowId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void>;
    abortRemainingSteps(workflowId: string, currentStepId?: string): Promise<void>;
    pullPendingSteps(workflowId: string, limit: number, now?: Date): Promise<StepInstance[]>;
    updateStepStatus(stepId: string, status: StepStatus, data?: WorkflowDataObject): Promise<void>;
    updateStepData(stepId: string, data: WorkflowDataObject): Promise<void>;
    updateStepStatusMessage(stepId: string, statusMessage?: string, statusData?: Record<string, unknown>): Promise<void>;
    incrementStepRetryCount(stepId: string): Promise<void>;
    scheduleStepRetry(stepId: string, retryAfter: Date, workflowId?: string): Promise<void>;
    updateWorkflowExecuteAfter(workflowId: string, executeAfter: Date): Promise<void>;
    getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null>;
    getWorkflowInstancesByTraceId(traceId: string): Promise<WorkflowInstance[]>;
    getWorkflowInstancesByIds(workflowIds: string[]): Promise<WorkflowInstance[]>;
    getStepInstance(workflowId: string, stepName: string): Promise<StepInstance | null>;
    getWorkflowSteps(workflowId: string, status?: StepStatus): Promise<StepInstance[]>;
    extendWorkflowLease(workflowId: string, leasedUntil: Date): Promise<void>;
    extendStepLease(stepId: string, leasedUntil: Date): Promise<void>;

    // Group management
    createWorkflowGroup(name?: string, waitingWorkflowId?: string): Promise<string>;
    addWorkflowToGroup(groupId: string, workflowId: string): Promise<void>;
    incrementGroupCompletedTasks(groupId: string): Promise<void>;
    incrementGroupFailedTasks(groupId: string): Promise<void>;
    getWorkflowGroup(groupId: string): Promise<WorkflowGroup | null>;
    getWorkflowsInGroup(groupId: string): Promise<WorkflowInstance[]>;
    setGroupWaitingWorkflow(groupId: string, workflowId: string | null): Promise<void>;
    getWorkflowGroupsForWorkflow(workflowId: string): Promise<string[]>;

    getWorkflowStatusCounts(dateFrom: Date, dateTo: Date): Promise<Array<{ name: string; status: string; count: number }>>;

    getPendingWorkflowPriorityCounts(dateFrom: Date, dateTo: Date): Promise<Array<{ name: string; priority: number; count: number }>>;

    getWorkflowCountsByStatus(workflowName?: string, statuses?: WorkflowStatus[]): Promise<Array<{ status: string; count: number }>>;

    getStepStatusCounts(workflowName: string, dateFrom: Date, dateTo: Date): Promise<Array<{ stepName: string; status: string; count: number }>>;

    // Time delay management
    createTimeDelay(delay: { id: string; workflowId: string; completionTime: Date; createdAt: Date }): Promise<void>;
    getTimeDelay(delayId: string): Promise<{ id: string; workflowId: string; completionTime: Date; createdAt: Date } | null>;
    getTimeDelaysDueBefore(dueBefore: Date): Promise<Array<{ id: string; workflowId: string; completionTime: Date; createdAt: Date }>>;
    deleteTimeDelay(delayId: string): Promise<void>;

    // Wait state management (separate from workflow data)
    createWaitState(workflowId: string, waitInfo: { type: string; id: string; timeoutAt?: Date; options: any }): Promise<void>;
    getWaitState<T extends WaitType>(workflowId: string): Promise<{ type: string; id: string; timeoutAt?: Date | null; options: WaitOptionsForType<T>; status: 'waiting' | 'completed' | 'cancelled'; result?: any; completedAt?: Date | null } | null>;
    getExpiredWaitStates(beforeDate: Date): Promise<Array<{ workflowId: string; type: string; id: string; timeoutAt: Date; options: any }>>;
    updateWaitState(workflowId: string, updates: Partial<{ status: 'waiting' | 'completed' | 'cancelled'; result: any; completedAt: Date; timeoutAt: Date; options: any }>): Promise<void>;
    deleteWaitState(workflowId: string): Promise<void>;
    deleteCompletedWaitStatesOlderThan(cutoffDate: Date): Promise<void>;
    getPendingWaitStatesByType(waitType: string, dueBefore: Date): Promise<Array<{ workflowId: string; waitId: string; options: any }>>;

    // Idempotent once-action results (per step)
    // Returns undefined when no result is stored; a stored JSON null is returned as null.
    getOnceResult(workflowId: string, stepName: string, actionName: string, actionKey: string): Promise<unknown>;
    saveOnceResult(workflowId: string, stepName: string, actionName: string, actionKey: string, result: unknown): Promise<void>;

    // Paused workflow names
    addPausedWorkflowName(name: string, mode?: WorkflowPauseMode): Promise<void>;
    removePausedWorkflowName(name: string): Promise<void>;
    isWorkflowNamePaused(name: string): Promise<boolean>;
    getPausedWorkflowNames(): Promise<string[]>;
    getPausedWorkflowNameModes(): Promise<Array<{ name: string; mode: WorkflowPauseMode }>>;

    // Force-start workflow
    setForceStartFlag(workflowId: string): Promise<void>;
    getForceStartWorkflows(limit: number): Promise<WorkflowInstance[]>;
    claimForceStartWorkflow(workflowId: string): Promise<WorkflowInstance | null>;

    // Pending purge: removes runs that have not started, and their steps (cascade).
    purgePendingWorkflows(filter?: WorkflowPurgeFilter): Promise<{ deletedCount: number }>;
    countPendingWorkflows(filter?: WorkflowPurgeFilter): Promise<number>;

    // Data cleanup methods
    deleteCompletedWorkflowsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }>;
    deleteOrphanedWorkflowGroupsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }>;
    deleteCompletedWorkflowGroupsOlderThan(olderThan: Date, limit: number): Promise<{ deletedCount: number }>;

}
