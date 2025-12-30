import { describe, it, expect, beforeEach } from 'vitest';
import { WorkflowStorage } from './storage';

export function createTimeDelayTests(storageFactory: () => WorkflowStorage) {
    describe('Time Delay Management', () => {
        let storage: WorkflowStorage;

        beforeEach(() => {
            storage = storageFactory();
        });

        describe('createTimeDelay', () => {
            it('should create a time delay', async () => {
                const delayId = 'delay-1';
                const workflowId = 'wf-1';
                const completionTime = new Date(Date.now() + 60000); // 1 minute from now
                const createdAt = new Date();

                await storage.createTimeDelay({
                    id: delayId,
                    workflowId,
                    completionTime,
                    createdAt
                });

                const delay = await storage.getTimeDelay(delayId);
                expect(delay).toEqual({
                    id: delayId,
                    workflowId,
                    completionTime,
                    createdAt
                });
            });

            it('should allow multiple time delays', async () => {
                const delay1 = {
                    id: 'delay-1',
                    workflowId: 'wf-1',
                    completionTime: new Date(Date.now() + 60000),
                    createdAt: new Date()
                };

                const delay2 = {
                    id: 'delay-2',
                    workflowId: 'wf-2',
                    completionTime: new Date(Date.now() + 120000),
                    createdAt: new Date()
                };

                await storage.createTimeDelay(delay1);
                await storage.createTimeDelay(delay2);

                const retrieved1 = await storage.getTimeDelay('delay-1');
                const retrieved2 = await storage.getTimeDelay('delay-2');

                expect(retrieved1?.id).toBe('delay-1');
                expect(retrieved2?.id).toBe('delay-2');
            });
        });

        describe('getTimeDelay', () => {
            it('should return null for non-existent delay', async () => {
                const delay = await storage.getTimeDelay('non-existent');
                expect(delay).toBeNull();
            });

            it('should return correct delay data', async () => {
                const delayData = {
                    id: 'test-delay',
                    workflowId: 'test-wf',
                    completionTime: new Date(Date.now() + 300000), // 5 minutes
                    createdAt: new Date()
                };

                await storage.createTimeDelay(delayData);

                const retrieved = await storage.getTimeDelay('test-delay');
                expect(retrieved).toEqual(delayData);
            });
        });

        describe('getTimeDelaysDueBefore', () => {
            it('should return empty array when no delays exist', async () => {
                const dueBefore = new Date();
                const delays = await storage.getTimeDelaysDueBefore(dueBefore);
                expect(delays).toEqual([]);
            });

            it('should return delays due before specified time', async () => {
                const now = new Date();
                const pastTime = new Date(now.getTime() - 60000); // 1 minute ago
                const futureTime = new Date(now.getTime() + 60000); // 1 minute from now

                await storage.createTimeDelay({
                    id: 'past-delay',
                    workflowId: 'wf-1',
                    completionTime: pastTime,
                    createdAt: now
                });

                await storage.createTimeDelay({
                    id: 'future-delay',
                    workflowId: 'wf-2',
                    completionTime: futureTime,
                    createdAt: now
                });

                const dueBefore = new Date(now.getTime() + 30000); // 30 seconds from now
                const delays = await storage.getTimeDelaysDueBefore(dueBefore);

                expect(delays).toHaveLength(1);
                expect(delays[0].id).toBe('past-delay');
                expect(delays[0].completionTime).toEqual(pastTime);
            });

            it('should return multiple delays ordered by completion time', async () => {
                const now = new Date();
                const time1 = new Date(now.getTime() - 120000); // 2 minutes ago
                const time2 = new Date(now.getTime() - 60000); // 1 minute ago

                await storage.createTimeDelay({
                    id: 'delay-1',
                    workflowId: 'wf-1',
                    completionTime: time2,
                    createdAt: now
                });

                await storage.createTimeDelay({
                    id: 'delay-2',
                    workflowId: 'wf-2',
                    completionTime: time1,
                    createdAt: now
                });

                const delays = await storage.getTimeDelaysDueBefore(now);

                expect(delays).toHaveLength(2);
                expect(delays[0].id).toBe('delay-2'); // Earlier completion time
                expect(delays[1].id).toBe('delay-1'); // Later completion time
            });

            it('should include delays with exact due time', async () => {
                const exactTime = new Date(Date.now() + 60000);

                await storage.createTimeDelay({
                    id: 'exact-delay',
                    workflowId: 'wf-1',
                    completionTime: exactTime,
                    createdAt: new Date()
                });

                const delays = await storage.getTimeDelaysDueBefore(exactTime);
                expect(delays).toHaveLength(1);
                expect(delays[0].id).toBe('exact-delay');
            });
        });

        describe('deleteTimeDelay', () => {
            it('should delete existing delay', async () => {
                const delayId = 'delay-to-delete';
                await storage.createTimeDelay({
                    id: delayId,
                    workflowId: 'wf-1',
                    completionTime: new Date(Date.now() + 60000),
                    createdAt: new Date()
                });

                // Verify it exists
                let delay = await storage.getTimeDelay(delayId);
                expect(delay).not.toBeNull();

                // Delete it
                await storage.deleteTimeDelay(delayId);

                // Verify it's gone
                delay = await storage.getTimeDelay(delayId);
                expect(delay).toBeNull();
            });

            it('should handle deleting non-existent delay gracefully', async () => {
                // Should not throw
                await expect(storage.deleteTimeDelay('non-existent')).resolves.toBeUndefined();
            });

            it('should not affect other delays when deleting', async () => {
                await storage.createTimeDelay({
                    id: 'delay-1',
                    workflowId: 'wf-1',
                    completionTime: new Date(Date.now() + 60000),
                    createdAt: new Date()
                });

                await storage.createTimeDelay({
                    id: 'delay-2',
                    workflowId: 'wf-2',
                    completionTime: new Date(Date.now() + 120000),
                    createdAt: new Date()
                });

                await storage.deleteTimeDelay('delay-1');

                const remainingDelay = await storage.getTimeDelay('delay-2');
                expect(remainingDelay).not.toBeNull();
                expect(remainingDelay?.id).toBe('delay-2');
            });
        });

        describe('time delay lifecycle', () => {
            it('should support complete time delay lifecycle', async () => {
                const delayId = 'lifecycle-delay';
                const workflowId = 'lifecycle-wf';
                const completionTime = new Date(Date.now() + 60000);

                // Create delay
                await storage.createTimeDelay({
                    id: delayId,
                    workflowId,
                    completionTime,
                    createdAt: new Date()
                });

                // Verify creation
                let delay = await storage.getTimeDelay(delayId);
                expect(delay?.workflowId).toBe(workflowId);

                // Check if it's due (should not be yet)
                const futureTime = new Date(Date.now() + 30000);
                let dueDelays = await storage.getTimeDelaysDueBefore(futureTime);
                expect(dueDelays).toHaveLength(0);

                // Check if it's due after completion time
                const pastTime = new Date(Date.now() + 120000);
                dueDelays = await storage.getTimeDelaysDueBefore(pastTime);
                expect(dueDelays).toHaveLength(1);
                expect(dueDelays[0].id).toBe(delayId);

                // Delete delay
                await storage.deleteTimeDelay(delayId);

                // Verify deletion
                delay = await storage.getTimeDelay(delayId);
                expect(delay).toBeNull();
            });
        });
    });
}

// Test runner for MockWorkflowStorage
import { MockWorkflowStorage } from './mock/mock';

describe('MockWorkflowStorage Time Delay Tests', () => {
    createTimeDelayTests(() => new MockWorkflowStorage());
});

// PostgreSQL tests are in a separate file: psql/time-delay.test.ts
// This allows running PostgreSQL tests independently when the database is available
