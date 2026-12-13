import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WorkflowGroupManager } from './workflow-group-manager';
import { WorkflowGroupResult } from './wait-registry';
import { WorkflowGroup } from './storage/storage';

describe('WorkflowGroupManager', () => {
    let mockStorage: any;
    let mockWorker: any;
    let manager: WorkflowGroupManager;

    beforeEach(() => {
        mockStorage = {
            getWorkflowInstance: vi.fn(),
            incrementGroupCompletedTasks: vi.fn(),
            incrementGroupFailedTasks: vi.fn(),
            getWorkflowGroup: vi.fn(),
            getWorkflowsInGroup: vi.fn(),
        };

        mockWorker = {
            resumeWorkflow: vi.fn(),
        };

        manager = new WorkflowGroupManager(mockStorage, mockWorker, { info: vi.fn() } as any);
    });

    describe('notifyWorkflowCompletion', () => {
        it('should increment completed tasks for completed workflow', async () => {
            const workflowId = 'workflow-1';
            const groupId = 'group-1';

            // Mock workflow as completed
            mockStorage.getWorkflowInstance.mockResolvedValue({
                id: workflowId,
                status: 'completed'
            });

            // Mock group membership
            (manager as any).getWorkflowGroupsForWorkflow = vi.fn().mockResolvedValue([groupId]);

            // Mock group as not complete yet
            mockStorage.getWorkflowGroup.mockResolvedValue({
                id: groupId,
                totalTasks: 3,
                completedTasks: 1,
                failedTasks: 0,
                status: 'active'
            });

            await manager.notifyWorkflowCompletion(workflowId);

            expect(mockStorage.incrementGroupCompletedTasks).toHaveBeenCalledWith(groupId);
        });

        it('should increment failed tasks for failed workflow', async () => {
            const workflowId = 'workflow-1';
            const groupId = 'group-1';

            mockStorage.getWorkflowInstance.mockResolvedValue({
                id: workflowId,
                status: 'failed'
            });

            (manager as any).getWorkflowGroupsForWorkflow = vi.fn().mockResolvedValue([groupId]);

            // Mock group lookup
            mockStorage.getWorkflowGroup.mockResolvedValue({
                id: groupId,
                totalTasks: 2,
                completedTasks: 0,
                failedTasks: 0,
                status: 'active'
            });

            await manager.notifyWorkflowCompletion(workflowId);

            expect(mockStorage.incrementGroupFailedTasks).toHaveBeenCalledWith(groupId);
        });

        it('should resume waiting workflow when group completes', async () => {
            const workflowId = 'workflow-1';
            const groupId = 'group-1';
            const waitingWorkflowId = 'waiting-workflow-1';

            mockStorage.getWorkflowInstance.mockResolvedValue({
                id: workflowId,
                status: 'completed'
            });

            (manager as any).getWorkflowGroupsForWorkflow = vi.fn().mockResolvedValue([groupId]);

            // Mock group as complete after increment
            mockStorage.getWorkflowGroup.mockResolvedValue({
                id: groupId,
                totalTasks: 2,
                completedTasks: 1, // Will become 2 after increment
                failedTasks: 0,
                waitingWorkflowId,
                status: 'active'
            });

            // Mock increment to make group complete
            mockStorage.incrementGroupCompletedTasks.mockImplementation(async () => {
                mockStorage.getWorkflowGroup.mockResolvedValue({
                    id: groupId,
                    totalTasks: 2,
                    completedTasks: 2,
                    failedTasks: 0,
                    waitingWorkflowId,
                    status: 'completed'
                });
            });

            mockStorage.getWorkflowsInGroup.mockResolvedValue([]);

            await manager.notifyWorkflowCompletion(workflowId);

            expect(mockWorker.resumeWorkflow).toHaveBeenCalledWith(
                waitingWorkflowId,
                'workflow-group',
                groupId,
                expect.objectContaining({
                    result: {
                        type: 'workflow-group',
                        groupId,
                        totalTasks: 2,
                        completedTasks: 2,
                        failedTasks: 0,
                        status: 'completed',
                        memberWorkflows: [],
                        timeout: false
                    }, timeout: false
                })
            );
        });
    });

    describe('isGroupComplete', () => {
        it('should return true when all tasks are finished', () => {
            const group: WorkflowGroup = {
                id: 'group-1',
                totalTasks: 3,
                completedTasks: 2,
                failedTasks: 1,
                status: 'active'
            };

            expect((manager as any).isGroupComplete(group)).toBe(true);
        });

        it('should return false when tasks are still running', () => {
            const group: WorkflowGroup = {
                id: 'group-1',
                totalTasks: 3,
                completedTasks: 1,
                failedTasks: 0,
                status: 'active'
            };

            expect((manager as any).isGroupComplete(group)).toBe(false);
        });
    });
});
