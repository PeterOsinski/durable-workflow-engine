import { WaitHandler, WaitType, WorkflowGroupResult, WaitOptions, waitRegistry } from '../wait-registry';
import { WorkflowStepContext } from '../workflow';

export class WorkflowGroupWaitHandler implements WaitHandler<'workflow-group'> {
    readonly type = 'workflow-group';

    async checkCompletion(groupId: string, ctx: WorkflowStepContext<any, any>): Promise<WorkflowGroupResult | null> {
        const group = await ctx.getDeps().storage.getWorkflowGroup(groupId);
        if (!group) return null;

        if (group.status === 'completed' || group.status === 'failed') {
            const memberWorkflows = await ctx.getDeps().storage.getWorkflowsInGroup(groupId);
            return {
                type: 'workflow-group',
                groupId,
                totalTasks: group.totalTasks,
                completedTasks: group.completedTasks,
                failedTasks: group.failedTasks,
                status: group.status,
                timeout: false,
                memberWorkflows
            };
        }

        return null; // Not complete yet
    }

    async setupWait(groupId: string, options: WaitOptions, ctx: WorkflowStepContext<any, any>): Promise<void> {
        // Set this workflow as waiting for the group
        await ctx.getDeps().storage.setGroupWaitingWorkflow(groupId, ctx.workflowId);
    }

    async cancelWait(groupId: string, ctx: WorkflowStepContext<any, any>): Promise<void> {
        // Remove this workflow from waiting for the group
        await ctx.getDeps().storage.setGroupWaitingWorkflow(groupId, null);
    }

    getTimeoutSeconds(options: WaitOptions): number {
        // If timeoutSeconds is zero or negative, don't set a timeout (return large number)
        const timeoutSeconds = options.timeoutSeconds;
        if (timeoutSeconds !== undefined && timeoutSeconds <= 0) {
            return Number.MAX_SAFE_INTEGER; // Effectively no timeout
        }
        return timeoutSeconds || 3600; // 1 hour default
    }
}

// Register the handler
waitRegistry.register(new WorkflowGroupWaitHandler());
