import { WorkflowGroup, WorkflowStorage } from './storage/storage';
import { WorkflowWorker } from './worker';
import { Logger } from '../utils/logger';
import { WorkflowGroupResult } from './wait-registry';

export class WorkflowGroupManager {
    constructor(
        private storage: WorkflowStorage,
        private workflowWorker: WorkflowWorker,
        private logger: Logger
    ) { }

    async notifyWorkflowCompletion(workflowId: string): Promise<void> {
        // Find all groups containing this workflow
        const groups = await this.getWorkflowGroupsForWorkflow(workflowId);

        for (const groupId of groups) {
            const workflow = await this.storage.getWorkflowInstance(workflowId);
            if (!workflow) continue;

            // Update group counters
            if (workflow.status === 'completed') {
                await this.storage.incrementGroupCompletedTasks(groupId);
            } else if (workflow.status === 'failed' || workflow.status === 'aborted') {
                await this.storage.incrementGroupFailedTasks(groupId);
            }

            // Check completion and resume waiting workflow
            const group = await this.storage.getWorkflowGroup(groupId);
            if (this.isGroupComplete(group!) && group!.waitingWorkflowId) {
                await this.resumeWaitingWorkflow(group!.waitingWorkflowId, group!);
            }
        }
    }

    private isGroupComplete(group: WorkflowGroup): boolean {
        // Define completion criteria - all tasks finished
        return group.completedTasks + group.failedTasks >= group.totalTasks;
    }

    private async resumeWaitingWorkflow(waitingWorkflowId: string, group: WorkflowGroup): Promise<void> {
        // Build the result for the waiting workflow
        const result: WorkflowGroupResult = {
            type: 'workflow-group',
            groupId: group.id,
            totalTasks: group.totalTasks,
            completedTasks: group.completedTasks,
            failedTasks: group.failedTasks,
            status: group.status,
            timeout: false,
            memberWorkflows: await this.storage.getWorkflowsInGroup(group.id)
        };

        // Resume the waiting workflow with group results
        await this.workflowWorker.resumeWorkflow(waitingWorkflowId, 'workflow-group', group.id, { result, timeout: false });

        this.logger.info("Resumed workflow waiting for group completion", {
            waitingWorkflowId,
            groupId: group.id,
            completedTasks: group.completedTasks,
            totalTasks: group.totalTasks
        });
    }

    private async getWorkflowGroupsForWorkflow(workflowId: string): Promise<string[]> {
        return await this.storage.getWorkflowGroupsForWorkflow(workflowId);
    }
}
