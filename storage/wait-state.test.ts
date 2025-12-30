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
                const workflowId = 'wf-1';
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
                    result: undefined,
                    completedAt: undefined
                });
            });

            it('should create wait state without timeout', async () => {
                const workflowId = 'wf-2';
                const waitInfo = {
                    type: 'workflow-group',
                    id: 'wait-2',
                    options: { groupId: 'group-1' }
                };

                await storage.createWaitState(workflowId, waitInfo);

                const waitState = await storage.getWaitState(workflowId);
                expect(waitState?.timeoutAt).toBeUndefined();
                expect(waitState?.status).toBe('waiting');
            });

            it('should allow different workflows to have different wait states', async () => {
                const workflowId1 = 'wf-1';
                const workflowId2 = 'wf-2';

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
                const waitState = await storage.getWaitState('non-existent-wf');
                expect(waitState).toBeNull();
            });

            it('should return correct wait state data', async () => {
                const workflowId = 'test-wf';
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
                    result: undefined,
                    completedAt: undefined
                });
            });
        });

        describe('updateWaitState', () => {
            it('should update wait state status', async () => {
                const workflowId = 'wf-1';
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
                const workflowId = 'wf-1';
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
                const workflowId = 'wf-1';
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
                const workflowId = 'wf-1';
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
        });

        describe('deleteWaitState', () => {
            it('should delete existing wait state', async () => {
                const workflowId = 'wf-1';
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
                // Should not throw
                await expect(storage.deleteWaitState('non-existent')).resolves.toBeUndefined();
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

                await storage.createWaitState('wf-1', {
                    type: 'time-delay',
                    id: 'expired-wait',
                    timeoutAt: expiredTimeout,
                    options: { delayMs: 30000 }
                });

                await storage.createWaitState('wf-2', {
                    type: 'workflow-group',
                    id: 'future-wait',
                    timeoutAt: futureTimeout,
                    options: { groupId: 'group-1' }
                });

                await storage.createWaitState('wf-3', {
                    type: 'no-timeout',
                    id: 'no-timeout-wait',
                    options: {}
                });

                const expired = await storage.getExpiredWaitStates(now);

                expect(expired).toHaveLength(1);
                expect(expired[0].workflowId).toBe('wf-1');
                expect(expired[0].type).toBe('time-delay');
                expect(expired[0].id).toBe('expired-wait');
                expect(expired[0].timeoutAt).toEqual(expiredTimeout);
            });

            it('should not return wait states that are not waiting', async () => {
                const workflowId = 'wf-1';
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

                await storage.createWaitState('wf-1', {
                    type: 'time-delay',
                    id: 'wait-1',
                    timeoutAt: pastTime1,
                    options: {}
                });

                await storage.createWaitState('wf-2', {
                    type: 'time-delay',
                    id: 'wait-2',
                    timeoutAt: pastTime2,
                    options: {}
                });

                const expired = await storage.getExpiredWaitStates(new Date());
                expect(expired).toHaveLength(2);
                const workflowIds = expired.map(e => e.workflowId).sort();
                expect(workflowIds).toEqual(['wf-1', 'wf-2']);
            });
        });

        describe('deleteCompletedWaitStatesOlderThan', () => {
            it('should delete completed wait states older than cutoff date', async () => {
                const now = new Date();
                const oldDate = new Date(now.getTime() - 120000); // 2 minutes ago
                const recentDate = new Date(now.getTime() - 30000); // 30 seconds ago

                // Create old completed wait state
                await storage.createWaitState('wf-1', {
                    type: 'time-delay',
                    id: 'old-wait',
                    options: {}
                });
                await storage.updateWaitState('wf-1', {
                    status: 'completed',
                    completedAt: oldDate
                });

                // Create recent completed wait state
                await storage.createWaitState('wf-2', {
                    type: 'time-delay',
                    id: 'recent-wait',
                    options: {}
                });
                await storage.updateWaitState('wf-2', {
                    status: 'completed',
                    completedAt: recentDate
                });

                // Create waiting wait state (should not be deleted)
                await storage.createWaitState('wf-3', {
                    type: 'time-delay',
                    id: 'waiting-wait',
                    options: {}
                });

                const cutoffDate = new Date(now.getTime() - 60000); // 1 minute ago
                await storage.deleteCompletedWaitStatesOlderThan(cutoffDate);

                // Old completed should be gone
                const oldWaitState = await storage.getWaitState('wf-1');
                expect(oldWaitState).toBeNull();

                // Recent completed should still exist
                const recentWaitState = await storage.getWaitState('wf-2');
                expect(recentWaitState).not.toBeNull();

                // Waiting should still exist
                const waitingWaitState = await storage.getWaitState('wf-3');
                expect(waitingWaitState).not.toBeNull();
            });

            it('should handle empty wait states', async () => {
                const cutoffDate = new Date();
                // Should not throw
                await expect(storage.deleteCompletedWaitStatesOlderThan(cutoffDate)).resolves.toBeUndefined();
            });
        });

        describe('wait state lifecycle', () => {
            it('should support complete wait state lifecycle', async () => {
                const workflowId = 'lifecycle-wf';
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
                const workflowId = 'timeout-wf';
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

describe('MockWorkflowStorage Wait State Tests', () => {
    createWaitStateTests(() => new MockWorkflowStorage());
});

// PostgreSQL tests are in a separate file: psql/wait-state.test.ts
// This allows running PostgreSQL tests independently when the database is available
