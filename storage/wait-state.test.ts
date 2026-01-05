import { describe, it, expect, beforeEach } from 'vitest';
import { WorkflowStorage } from './storage';

export function createWaitStateTests(storageFactory: () => WorkflowStorage) {
    describe('Wait State Management', () => {
        let storage: WorkflowStorage;

        beforeEach(() => {
            storage = storageFactory();
        });

        describe('createWaitState', () => {
            it('should create a wait state', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const waitInfo = {
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: new Date(Date.now() + 300000), // 5 minutes
                    options: { delayMs: 60000 }
                };

                await storage.createWaitState(workflowId, waitInfo);

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState).toEqual({
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: waitInfo.timeoutAt,
                    options: { delayMs: 60000 },
                    status: 'waiting',
                    result: null,
                    completedAt: null
                });
            });

            it('should create wait state without timeout', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const waitInfo = {
                    type: 'workflow-group',
                    id: 'wait-2',
                    options: { groupId: 'group-1' }
                };

                await storage.createWaitState(workflowId, waitInfo);

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.timeoutAt).toBeUndefined(); // PostgreSQL returns null for missing optional fields
                expect(waitState?.status).toBe('waiting');
            });

            it('should allow different workflows to have different wait states', async () => {
                const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);

                await storage.createWaitState(workflowId1, {
                    type: 'time-delay',
                    id: 'wait-1',
                    options: {}
                });

                await storage.createWaitState(workflowId2, {
                    type: 'workflow-group',
                    id: 'wait-2',
                    options: {}
                });

                const waitState1 = await storage.getWaitState(workflowId1);
                const waitState2 = await storage.getWaitState(workflowId2);

                expect(waitState1?.type).toBe('time-delay');
                expect(waitState2?.type).toBe('workflow-group');
            });
        });

        describe('getWaitState', () => {
            it('should return null for workflow without wait state', async () => {
                // For PostgreSQL, we need to use a valid UUID format, but it won't exist
                // For mock storage, any string works
                const nonExistentId = storage instanceof MockWorkflowStorage ?
                    'non-existent-wf' :
                    '00000000-0000-0000-0000-000000000000';
                const waitState = await storage.getWaitState(nonExistentId);
                expect(waitState).toBeNull();
            });

            it('should return correct wait state data', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const waitInfo = {
                    type: 'custom-wait',
                    id: 'test-wait',
                    timeoutAt: new Date(Date.now() + 60000),
                    options: { customData: 'test' }
                };

                await storage.createWaitState(workflowId, waitInfo);

                const retrieved = await storage.getWaitState(workflowId);
                expect(retrieved).toEqual({
                    type: 'custom-wait',
                    id: 'test-wait',
                    timeoutAt: waitInfo.timeoutAt,
                    options: { customData: 'test' },
                    status: 'waiting',
                    result: null,
                    completedAt: null
                });
            });
        });

        describe('updateWaitState', () => {
            it('should update wait state status', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    options: {}
                });

                await storage.updateWaitState(workflowId, { status: 'completed' });

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.status).toBe('completed');
            });

            it('should update wait state result', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    options: {}
                });

                const result = { success: true, data: 'completed' };
                await storage.updateWaitState(workflowId, {
                    status: 'completed',
                    result,
                    completedAt: new Date()
                });

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.status).toBe('completed');
                expect(waitState?.result).toEqual(result);
                expect(waitState?.completedAt).toBeInstanceOf(Date);
            });

            it('should update timeout', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const originalTimeout = new Date(Date.now() + 60000);
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: originalTimeout,
                    options: {}
                });

                const newTimeout = new Date(Date.now() + 120000);
                await storage.updateWaitState(workflowId, { timeoutAt: newTimeout });

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.timeoutAt).toEqual(newTimeout);
            });

            it('should handle partial updates', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const originalTimeout = new Date(Date.now() + 60000);
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: originalTimeout,
                    options: { original: true }
                });

                // Only update status, leave other fields unchanged
                await storage.updateWaitState(workflowId, { status: 'cancelled' });

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.status).toBe('cancelled');
                expect(waitState?.timeoutAt).toEqual(originalTimeout);
                expect(waitState?.options).toEqual({ original: true });
            });

            it('should update wait state options', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const originalOptions = { delayMs: 30000, retryCount: 0 };
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    options: originalOptions
                });

                const newOptions = { delayMs: 60000, retryCount: 1, additionalData: 'updated' };
                await storage.updateWaitState(workflowId, { options: newOptions });

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.options).toEqual(newOptions);
                expect(waitState?.status).toBe('waiting'); // Other fields unchanged
            });
        });

        describe('deleteWaitState', () => {
            it('should delete existing wait state', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    options: {}
                });

                // Verify it exists
                let waitState = await storage.getWaitState(workflowId);
                expect(waitState).not.toBeNull();

                // Delete it
                await storage.deleteWaitState(workflowId);

                // Verify it's gone
                waitState = await storage.getWaitState(workflowId);
                expect(waitState).toBeNull();
            });

            it('should handle deleting non-existent wait state gracefully', async () => {
                // For PostgreSQL, we need to use a valid UUID format, but it won't exist
                // For mock storage, any string works
                const nonExistentId = storage instanceof MockWorkflowStorage ?
                    'non-existent' :
                    '00000000-0000-0000-0000-000000000000';
                // Should not throw
                await expect(storage.deleteWaitState(nonExistentId)).resolves.toBeUndefined();
            });
        });

        describe('getExpiredWaitStates', () => {
            it('should return empty array when no wait states exist', async () => {
                const beforeDate = new Date();
                const expired = await storage.getExpiredWaitStates(beforeDate);
                expect(expired).toEqual([]);
            });

            it('should return wait states with expired timeouts', async () => {
                const now = new Date();
                const expiredTimeout = new Date(now.getTime() - 60000); // 1 minute ago
                const futureTimeout = new Date(now.getTime() + 60000); // 1 minute from now

                const { workflowId: wf1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: wf2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);
                const { workflowId: wf3 } = await storage.scheduleWorkflowWithSteps('workflow3', {}, [], undefined);

                await storage.createWaitState(wf1, {
                    type: 'time-delay',
                    id: 'expired-wait',
                    timeoutAt: expiredTimeout,
                    options: { delayMs: 30000 }
                });

                await storage.createWaitState(wf2, {
                    type: 'workflow-group',
                    id: 'future-wait',
                    timeoutAt: futureTimeout,
                    options: { groupId: 'group-1' }
                });

                await storage.createWaitState(wf3, {
                    type: 'no-timeout',
                    id: 'no-timeout-wait',
                    options: {}
                });

                const expired = await storage.getExpiredWaitStates(now);

                expect(expired).toHaveLength(1);
                expect(expired[0].workflowId).toBe(wf1);
                expect(expired[0].type).toBe('time-delay');
                expect(expired[0].id).toBe('expired-wait');
                expect(expired[0].timeoutAt).toEqual(expiredTimeout);
            });

            it('should not return wait states that are not waiting', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const pastTimeout = new Date(Date.now() - 60000);

                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: pastTimeout,
                    options: {}
                });

                // Mark as completed
                await storage.updateWaitState(workflowId, { status: 'completed' });

                const expired = await storage.getExpiredWaitStates(new Date());
                expect(expired).toHaveLength(0);
            });

            it('should return multiple expired wait states', async () => {
                const pastTime1 = new Date(Date.now() - 120000);
                const pastTime2 = new Date(Date.now() - 60000);

                const { workflowId: wf1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: wf2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);

                await storage.createWaitState(wf1, {
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: pastTime1,
                    options: {}
                });

                await storage.createWaitState(wf2, {
                    type: 'time-delay',
                    id: 'wait-2',
                    timeoutAt: pastTime2,
                    options: {}
                });

                const expired = await storage.getExpiredWaitStates(new Date());
                expect(expired).toHaveLength(2);
                const workflowIds = expired.map(e => e.workflowId).sort();
                expect(workflowIds).toEqual([wf1, wf2].sort());
            });
        });

        describe('deleteCompletedWaitStatesOlderThan', () => {
            it('should delete completed wait states older than cutoff date', async () => {
                const now = new Date();
                const oldDate = new Date(now.getTime() - 120000); // 2 minutes ago
                const recentDate = new Date(now.getTime() - 30000); // 30 seconds ago

                const { workflowId: wf1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: wf2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);
                const { workflowId: wf3 } = await storage.scheduleWorkflowWithSteps('workflow3', {}, [], undefined);

                // Create old completed wait state
                await storage.createWaitState(wf1, {
                    type: 'time-delay',
                    id: 'old-wait',
                    options: {}
                });
                await storage.updateWaitState(wf1, {
                    status: 'completed',
                    completedAt: oldDate
                });

                // Create recent completed wait state
                await storage.createWaitState(wf2, {
                    type: 'time-delay',
                    id: 'recent-wait',
                    options: {}
                });
                await storage.updateWaitState(wf2, {
                    status: 'completed',
                    completedAt: recentDate
                });

                // Create waiting wait state (should not be deleted)
                await storage.createWaitState(wf3, {
                    type: 'time-delay',
                    id: 'waiting-wait',
                    options: {}
                });

                const cutoffDate = new Date(now.getTime() - 60000); // 1 minute ago
                await storage.deleteCompletedWaitStatesOlderThan(cutoffDate);

                // Old completed should be gone
                const oldWaitState = await storage.getWaitState(wf1);
                expect(oldWaitState).toBeNull();

                // Recent completed should still exist
                const recentWaitState = await storage.getWaitState(wf2);
                expect(recentWaitState).not.toBeNull();

                // Waiting should still exist
                const waitingWaitState = await storage.getWaitState(wf3);
                expect(waitingWaitState).not.toBeNull();
            });

            it('should handle empty wait states', async () => {
                const cutoffDate = new Date();
                // Should not throw
                await expect(storage.deleteCompletedWaitStatesOlderThan(cutoffDate)).resolves.toBeUndefined();
            });
        });

        describe('getPendingWaitStatesByType', () => {
            it('should return empty array when no wait states exist', async () => {
                const dueBefore = new Date();
                const pending = await storage.getPendingWaitStatesByType('external-api', dueBefore);
                expect(pending).toEqual([]);
            });

            it('should return pending wait states of specified type due before date', async () => {
                const pastTime = new Date(Date.now() - 120000); // 2 minutes ago
                const futureTime = new Date(Date.now() + 120000); // 2 minutes from now
                const now = new Date(Date.now() - 10000); // 10 seconds ago (between past and future)

                const { workflowId: wf1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: wf2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);
                const { workflowId: wf3 } = await storage.scheduleWorkflowWithSteps('workflow3', {}, [], undefined);

                // Create external-api wait state due in past
                await storage.createWaitState(wf1, {
                    type: 'external-api',
                    id: 'api-wait-1',
                    options: {
                        method: 'GET',
                        url: 'https://api.example.com',
                        nextCheckAt: pastTime
                    }
                });

                // Create external-api wait state due in future
                await storage.createWaitState(wf2, {
                    type: 'external-api',
                    id: 'api-wait-2',
                    options: {
                        method: 'POST',
                        url: 'https://api.example.com/webhook',
                        nextCheckAt: futureTime
                    }
                });

                // Create time-delay wait state (different type)
                await storage.createWaitState(wf3, {
                    type: 'time-delay',
                    id: 'delay-wait',
                    options: { delayMs: 30000 }
                });

                const pending = await storage.getPendingWaitStatesByType('external-api', now);

                expect(pending).toHaveLength(1);

                expect(pending[0]).toEqual({
                    workflowId: wf1,
                    waitId: 'api-wait-1',
                    options: { method: 'GET', url: 'https://api.example.com', nextCheckAt: pastTime }
                });
            });

            it('should return multiple pending wait states of same type', async () => {
                const pastTime = new Date(Date.now() - 60000);

                const { workflowId: wf1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: wf2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);

                await storage.createWaitState(wf1, {
                    type: 'external-api',
                    id: 'api-wait-1',
                    options: { method: 'GET', url: 'https://api1.example.com', nextCheckAt: pastTime }
                });

                await storage.createWaitState(wf2, {
                    type: 'external-api',
                    id: 'api-wait-2',
                    options: { method: 'POST', url: 'https://api2.example.com', nextCheckAt: pastTime }
                });

                const pending = await storage.getPendingWaitStatesByType('external-api', new Date());

                expect(pending).toHaveLength(2);
                const workflowIds = pending.map(p => p.workflowId).sort();
                expect(workflowIds).toEqual([wf1, wf2].sort());
            });

            it('should not return completed wait states', async () => {
                const pastTime = new Date(Date.now() - 60000);

                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                await storage.createWaitState(workflowId, {
                    type: 'external-api',
                    id: 'api-wait-1',
                    options: { method: 'GET', url: 'https://api.example.com', nextCheckAt: pastTime }
                });

                // Mark as completed
                await storage.updateWaitState(workflowId, { status: 'completed' });

                const pending = await storage.getPendingWaitStatesByType('external-api', new Date());
                expect(pending).toHaveLength(0);
            });

            it('should filter by dueBefore date correctly', async () => {
                const pastTime = new Date(Date.now() - 120000); // 2 minutes ago
                const futureTime = new Date(Date.now() + 120000); // 2 minutes from now
                const middleTime = new Date(Date.now() - 10000); // 10 seconds ago

                const { workflowId: wf1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: wf2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);

                const waitId1 = randomUUID();
                const waitId2 = randomUUID();

                await storage.createWaitState(wf1, {
                    type: 'external-api',
                    id: waitId1,
                    options: { nextCheckAt: pastTime }
                });

                await storage.createWaitState(wf2, {
                    type: 'external-api',
                    id: waitId2,
                    options: { nextCheckAt: futureTime }
                });

                const pending = await storage.getPendingWaitStatesByType('external-api', middleTime);

                expect(pending).toHaveLength(1);
                expect(pending[0].workflowId).toBe(wf1);
                expect(pending[0].waitId).toBe(waitId1);
            });
        });

        describe('wait state lifecycle', () => {
            it('should support complete wait state lifecycle', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('lifecycle-workflow', {}, [], undefined);
                const timeoutAt = new Date(Date.now() + 60000);

                // Create wait state
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'lifecycle-wait',
                    timeoutAt,
                    options: { delayMs: 30000 }
                });

                // Verify creation
                let waitState = await storage.getWaitState(workflowId);
                expect(waitState?.status).toBe('waiting');
                expect(waitState?.type).toBe('time-delay');

                // Update to completed
                const result = { success: true };
                const completedAt = new Date();
                await storage.updateWaitState(workflowId, {
                    status: 'completed',
                    result,
                    completedAt
                });

                // Verify update
                waitState = await storage.getWaitState(workflowId);
                expect(waitState?.status).toBe('completed');
                expect(waitState?.result).toEqual(result);
                expect(waitState?.completedAt).toEqual(completedAt);

                // Should not be considered expired
                const expired = await storage.getExpiredWaitStates(new Date());
                expect(expired.find(e => e.workflowId === workflowId)).toBeUndefined();

                // Delete wait state
                await storage.deleteWaitState(workflowId);

                // Verify deletion
                waitState = await storage.getWaitState(workflowId);
                expect(waitState).toBeNull();
            });

            it('should handle timeout scenario', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('timeout-workflow', {}, [], undefined);
                const pastTimeout = new Date(Date.now() - 60000);

                // Create wait state with past timeout
                await storage.createWaitState(workflowId, {
                    type: 'time-delay',
                    id: 'timeout-wait',
                    timeoutAt: pastTimeout,
                    options: { delayMs: 30000 }
                });

                // Should be detected as expired
                const expired = await storage.getExpiredWaitStates(new Date());
                expect(expired).toHaveLength(1);
                expect(expired[0].workflowId).toBe(workflowId);

                // Update to cancelled due to timeout
                await storage.updateWaitState(workflowId, {
                    status: 'cancelled',
                    completedAt: new Date()
                });

                // Should no longer be expired
                const expiredAfter = await storage.getExpiredWaitStates(new Date());
                expect(expiredAfter).toHaveLength(0);
            });
        });
    });
}

// Test runner for MockWorkflowStorage
import { MockWorkflowStorage } from './mock/mock';
import { randomUUID } from 'crypto';

describe('MockWorkflowStorage Wait State Tests', () => {
    createWaitStateTests(() => new MockWorkflowStorage());
});
