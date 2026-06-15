import { describe, it, expect, beforeEach } from 'vitest';
import { UserInputWaitHandler } from './user-input-wait-handler';
import { MockWorkflowStorage } from '../storage/mock/mock';

describe('UserInputWaitHandler', () => {
    let storage: MockWorkflowStorage;
    let handler: UserInputWaitHandler;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        handler = new UserInputWaitHandler(storage);
    });

    describe('type', () => {
        it('should return user-input type', () => {
            expect(handler.type).toBe('user-input');
        });
    });

    describe('checkCompletion', () => {
        it('should always return null (not poll-based)', async () => {
            const result = await handler.checkCompletion('test-input', { workflowId: 'wf-1' });
            expect(result).toBeNull();
        });

        it('should return null even with context', async () => {
            const result = await handler.checkCompletion('any-id', { workflowId: 'wf-2' });
            expect(result).toBeNull();
        });
    });

    describe('setupWait', () => {
        it('should be a no-op', async () => {
            await expect(handler.setupWait('test-input', {}, { workflowId: 'wf-1' }))
                .resolves.toBeUndefined();
        });
    });

    describe('cancelWait', () => {
        it('should delete wait state when workflowId is provided', async () => {
            const workflowId = 'wf-1';
            await storage.createWaitState(workflowId, {
                type: 'user-input',
                id: 'test-input',
                options: {}
            });

            let waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();

            await handler.cancelWait('test-input', { workflowId });

            waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeNull();
        });

        it('should not throw when workflowId is missing', async () => {
            await expect(handler.cancelWait('test-input', {}))
                .resolves.toBeUndefined();
        });
    });
});
