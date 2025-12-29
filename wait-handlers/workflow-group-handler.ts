import { WaitHandler, WorkflowGroupResult, WaitOptions, WaitHandlerContext } from '../wait-registry';
import { WorkflowStorage } from '../storage/storage';

export class WorkflowGroupWaitHandler implements WaitHandler<'workflow-group'> {
    readonly type = 'workflow-group';

    constructor(private storage: WorkflowStorage) { }

    async checkCompletion(groupId: string, ctx: WaitHandlerContext): Promise<WorkflowGroupResult | null> {
        const group = await this.storage.getWorkflowGroup(groupId);
        if (!group) return null;

        // Handle empty groups - they complete immediately
        if (group.totalTasks === 0) {
            group.status = 'completed'
        }

        if (group.status === 'completed' || group.status === 'failed') {
            const memberWorkflows = await this.storage.getWorkflowsInGroup(groupId);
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

    async setupWait(groupId: string, options: WaitOptions, ctx: WaitHandlerContext): Promise<void> {
        // Set this workflow as waiting for the group
        await this.storage.setGroupWaitingWorkflow(groupId, ctx.workflowId || null);
    }

    async cancelWait(groupId: string, ctx: WaitHandlerContext): Promise<void> {
        // Remove this workflow from waiting for the group
        await this.storage.setGroupWaitingWorkflow(groupId, null);
    }
}
