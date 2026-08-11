import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TimeDelayWaitHandler } from './time-delay-handler';
import { MockWorkflowStorage } from '../storage/mock/mock';

describe('TimeDelayWaitHandler', () => {
    let handler: TimeDelayWaitHandler;
    let mockStorage: MockWorkflowStorage;

    beforeEach(() => {
        mockStorage = new MockWorkflowStorage();
        handler = new TimeDelayWaitHandler(mockStorage);
    });

    describe('setupWait', () => {
        it('should create a time delay record', async () => {
            const delayId = 'test-delay';
            const workflowId = 'test-workflow';

            await handler.setupWait(delayId, { customData: { delaySeconds: 300 } }, { workflowId });

            // Check that delay was created in storage
            const delay = await mockStorage.getTimeDelay(delayId);
            expect(delay).toBeDefined();
            expect(delay?.workflowId).toBe(workflowId);
            expect(delay?.completionTime.getTime()).toBeGreaterThan(Date.now());
        });

        it('should use default delay of 1 hour if not specified', async () => {
            const delayId = 'test-delay-default';
            const workflowId = 'test-workflow';

            const before = Date.now();
            await handler.setupWait(delayId, {}, { workflowId });
            const after = Date.now();

            const delay = await mockStorage.getTimeDelay(delayId);
            expect(delay?.completionTime.getTime()).toBeGreaterThanOrEqual(before + 3600000); // 1 hour
            expect(delay?.completionTime.getTime()).toBeLessThanOrEqual(after + 3600000);
        });
    });

    describe('checkCompletion', () => {
        it('should return null if delay does not exist', async () => {
            const result = await handler.checkCompletion('non-existent', { workflowId: 'test' });
            expect(result).toBeNull();
        });

        it('should return null if delay is not yet complete', async () => {
            const delayId = 'future-delay';
            const workflowId = 'test-workflow';

            // Create delay that completes in 1 hour
            await handler.setupWait(delayId, { customData: { delaySeconds: 3600 } }, { workflowId });

            const result = await handler.checkCompletion(delayId, { workflowId });
            expect(result).toBeNull();
        });

        it('should return TimeDelayResult if delay is complete', async () => {
            const delayId = 'past-delay';
            const workflowId = 'test-workflow';

            // Create delay that completed 1 hour ago
            await handler.setupWait(delayId, { customData: { delaySeconds: -3600 } }, { workflowId });

            const result = await handler.checkCompletion(delayId, { workflowId });
            expect(result).toEqual({
                type: 'time-delay',
                delayId,
                completedAt: expect.any(Date)
            });
        });

        it('should clean up stale delay from a different workflow and return null', async () => {
            const delayId = 'stale-delay';
            const originalWorkflowId = 'original-workflow';
            const newWorkflowId = 'new-workflow';

            await handler.setupWait(delayId, { customData: { delaySeconds: -3600 } }, { workflowId: originalWorkflowId });

            const result = await handler.checkCompletion(delayId, { workflowId: newWorkflowId });

            expect(result).toBeNull();

            const delay = await mockStorage.getTimeDelay(delayId);
            expect(delay).toBeNull();
        });
    });

    describe('cancelWait', () => {
        it('should delete the delay record', async () => {
            const delayId = 'cancel-test';
            const workflowId = 'test-workflow';

            await handler.setupWait(delayId, { customData: { delaySeconds: 300 } }, { workflowId });

            // Verify delay exists
            let delay = await mockStorage.getTimeDelay(delayId);
            expect(delay).toBeDefined();

            // Cancel the wait
            await handler.cancelWait(delayId, { workflowId });

            // Verify delay is deleted
            delay = await mockStorage.getTimeDelay(delayId);
            expect(delay).toBeNull();
        });
    });

    describe('checkPendingWaits', () => {
        it('should return completed delays', async () => {
            const delayId = 'completed-delay';
            const workflowId = 'test-workflow';

            // Create delay that completed in the past
            await handler.setupWait(delayId, { customData: { delaySeconds: -60 } }, { workflowId });

            const completedWaits = await handler.checkPendingWaits();

            expect(completedWaits).toHaveLength(1);
            expect(completedWaits[0]).toEqual({
                workflowId,
                waitType: 'time-delay',
                waitId: delayId,
                result: expect.objectContaining({
                    type: 'time-delay',
                    delayId,
                    completedAt: expect.any(Date)
                })
            });
        });

        it('should not return incomplete delays', async () => {
            const delayId = 'incomplete-delay';
            const workflowId = 'test-workflow';

            // Create delay that completes in the future
            await handler.setupWait(delayId, { customData: { delaySeconds: 3600 } }, { workflowId });

            const completedWaits = await handler.checkPendingWaits();

            expect(completedWaits).toHaveLength(0);
        });
    });

    describe('getCheckInterval', () => {
        it('should return 5 minutes', () => {
            expect(handler.getCheckInterval()).toBe(60 * 1000); // 5 minutes in ms
        });
    });
});
