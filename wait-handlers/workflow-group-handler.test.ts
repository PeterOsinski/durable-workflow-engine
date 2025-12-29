import { describe, it, expect, beforeEach, vi } from 'vitest';
import { WorkflowGroupWaitHandler } from './workflow-group-handler';
import { MockWorkflowStorage } from '../storage/mock/mock';
import { WaitHandlerContext } from '../wait-registry';

describe('WorkflowGroupWaitHandler', () => {
    let mockStorage: MockWorkflowStorage;
    let handler: WorkflowGroupWaitHandler;
    let context: WaitHandlerContext;

    beforeEach(() => {
        mockStorage = new MockWorkflowStorage();
        handler = new WorkflowGroupWaitHandler(mockStorage);
        context = { workflowId: 'test-workflow-123' };
    });

    describe('constructor and properties', () => {
        it('should have correct type property', () => {
            expect(handler.type).toBe('workflow-group');
        });

        it('should accept storage in constructor', () => {
            const storage = new MockWorkflowStorage();
            const testHandler = new WorkflowGroupWaitHandler(storage);
            expect(testHandler).toBeInstanceOf(WorkflowGroupWaitHandler);
        });
    });

    describe('checkCompletion', () => {
        it('should return null when group does not exist', async () => {
            const result = await handler.checkCompletion('non-existent-group', context);
            expect(result).toBeNull();
        });

        it('should return completed result for empty groups (totalTasks = 0)', async () => {
            // Create an empty group (totalTasks = 0)
            const groupId = await mockStorage.createWorkflowGroup('test-group');

            const result = await handler.checkCompletion(groupId, context);
            expect(result).not.toBeNull();
            expect(result).toEqual({
                type: 'workflow-group',
                groupId,
                totalTasks: 0,
                completedTasks: 0,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
            });
        });

        it('should return null when group has tasks but is not completed', async () => {
            // Create a group with tasks that are not completed
            const groupId = await mockStorage.createWorkflowGroup('test-group');
            await mockStorage.updateGroupTaskCount(groupId, 2); // 2 tasks total
            await mockStorage.incrementGroupCompletedTasks(groupId); // Only 1 completed

            const result = await handler.checkCompletion(groupId, context);
            expect(result).toBeNull();
        });

        it('should return WorkflowGroupResult when group status is completed', async () => {
            // Create a completed group
            const groupId = await mockStorage.createWorkflowGroup('test-group');
            await mockStorage.updateGroupTaskCount(groupId, 2);
            await mockStorage.incrementGroupCompletedTasks(groupId);
            await mockStorage.incrementGroupCompletedTasks(groupId); // Complete both tasks

            // Add some workflows to the group
            const workflow1 = await mockStorage.scheduleWorkflow('test-workflow', {});
            const workflow2 = await mockStorage.scheduleWorkflow('test-workflow', {});
            await mockStorage.addWorkflowToGroup(groupId, workflow1.workflowId);
            await mockStorage.addWorkflowToGroup(groupId, workflow2.workflowId);

            const result = await handler.checkCompletion(groupId, context);

            expect(result).not.toBeNull();
            expect(result).toEqual({
                type: 'workflow-group',
                groupId,
                totalTasks: 2,
                completedTasks: 2,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: expect.any(Array)
            });
            expect(result!.memberWorkflows).toHaveLength(2);
        });

        it('should return WorkflowGroupResult when group status is failed', async () => {
            // Create a failed group
            const groupId = await mockStorage.createWorkflowGroup('test-group');
            await mockStorage.updateGroupTaskCount(groupId, 2);
            await mockStorage.incrementGroupFailedTasks(groupId);
            await mockStorage.incrementGroupFailedTasks(groupId); // Fail both tasks

            // Add some workflows to the group
            const workflow1 = await mockStorage.scheduleWorkflow('test-workflow', {});
            const workflow2 = await mockStorage.scheduleWorkflow('test-workflow', {});
            await mockStorage.addWorkflowToGroup(groupId, workflow1.workflowId);
            await mockStorage.addWorkflowToGroup(groupId, workflow2.workflowId);

            const result = await handler.checkCompletion(groupId, context);

            expect(result).not.toBeNull();
            expect(result).toEqual({
                type: 'workflow-group',
                groupId,
                totalTasks: 2,
                completedTasks: 0,
                failedTasks: 2,
                status: 'failed',
                timeout: false,
                memberWorkflows: expect.any(Array)
            });
            expect(result!.memberWorkflows).toHaveLength(2);
        });

        it('should return WorkflowGroupResult with mixed completed/failed tasks', async () => {
            // Create a group with mixed results
            const groupId = await mockStorage.createWorkflowGroup('test-group');
            await mockStorage.updateGroupTaskCount(groupId, 3);
            await mockStorage.incrementGroupCompletedTasks(groupId);
            await mockStorage.incrementGroupCompletedTasks(groupId);
            await mockStorage.incrementGroupFailedTasks(groupId); // 2 completed, 1 failed

            const result = await handler.checkCompletion(groupId, context);

            expect(result).not.toBeNull();
            expect(result).toEqual({
                type: 'workflow-group',
                groupId,
                totalTasks: 3,
                completedTasks: 2,
                failedTasks: 1,
                status: 'completed', // Group completes when all tasks are done
                timeout: false,
                memberWorkflows: expect.any(Array)
            });
        });
    });

    describe('setupWait', () => {
        it('should call setGroupWaitingWorkflow with workflowId from context', async () => {
            const groupId = 'test-group-123';
            const testContext = { workflowId: 'test-workflow-456' };

            // Spy on the storage method
            const setGroupWaitingWorkflowSpy = vi.spyOn(mockStorage, 'setGroupWaitingWorkflow');

            await handler.setupWait(groupId, {}, testContext);

            expect(setGroupWaitingWorkflowSpy).toHaveBeenCalledWith(groupId, 'test-workflow-456');
        });

        it('should call setGroupWaitingWorkflow with null when workflowId is undefined', async () => {
            const groupId = 'test-group-123';
            const testContext = { workflowId: undefined };

            const setGroupWaitingWorkflowSpy = vi.spyOn(mockStorage, 'setGroupWaitingWorkflow');

            await handler.setupWait(groupId, {}, testContext);

            expect(setGroupWaitingWorkflowSpy).toHaveBeenCalledWith(groupId, null);
        });

        it('should call setGroupWaitingWorkflow with null when workflowId is not provided', async () => {
            const groupId = 'test-group-123';
            const testContext = {};

            const setGroupWaitingWorkflowSpy = vi.spyOn(mockStorage, 'setGroupWaitingWorkflow');

            await handler.setupWait(groupId, {}, testContext);

            expect(setGroupWaitingWorkflowSpy).toHaveBeenCalledWith(groupId, null);
        });
    });

    describe('cancelWait', () => {
        it('should call setGroupWaitingWorkflow with null', async () => {
            const groupId = 'test-group-123';

            const setGroupWaitingWorkflowSpy = vi.spyOn(mockStorage, 'setGroupWaitingWorkflow');

            await handler.cancelWait(groupId, context);

            expect(setGroupWaitingWorkflowSpy).toHaveBeenCalledWith(groupId, null);
        });
    });
});
