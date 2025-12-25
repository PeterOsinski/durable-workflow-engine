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
                memberWorkflows
            };
        }

        return null; // Not complete yet
    }

    async setupWait(groupId: string, options: WaitOptions, ctx: WorkflowStepContext<any, any>): Promise<void> {
        // Set this workflow as waiting for the group
        await ctx.getDeps().storage.setGroupWaitingWorkflow(groupId, ctx.workflowId);
    }

    getTimeoutSeconds(options: WaitOptions): number {
        return options.timeoutSeconds || 3600; // 1 hour default
    }
}

// Register the handler
waitRegistry.register(new WorkflowGroupWaitHandler());
