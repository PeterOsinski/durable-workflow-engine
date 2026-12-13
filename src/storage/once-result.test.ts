import { describe, it, expect, beforeEach } from 'vitest';
import { WorkflowStorage } from './storage';

export function createOnceResultTests(storageFactory: () => WorkflowStorage) {
    describe('Once Result Management', () => {
        let storage: WorkflowStorage;

        beforeEach(() => {
            storage = storageFactory();
        });

        describe('getOnceResult', () => {
            it('should return undefined when no result is stored', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                const result = await storage.getOnceResult(workflowId, 'step1', 'action', 'key1');

                expect(result).toBeUndefined();
            });

            it('should return the stored result after saving', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', { value: 42 });

                const result = await storage.getOnceResult(workflowId, 'step1', 'action', 'key1');

                expect(result).toEqual({ value: 42 });
            });
        });

        describe('saveOnceResult', () => {
            it('should store complex JSON-serializable values', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);
                const value = {
                    nested: { array: [1, 'two', null, { three: true }] },
                    text: 'hello'
                };

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', value);

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key1')).toEqual(value);
            });

            it('should keep the first value when saving the same key twice', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', { attempt: 1 });
                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', { attempt: 2 });

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key1')).toEqual({ attempt: 1 });
            });

            it('should isolate results by action key', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', { result: 'a' });
                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key2', { result: 'b' });

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key1')).toEqual({ result: 'a' });
                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key2')).toEqual({ result: 'b' });
            });

            it('should isolate results by action name', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action-a', 'key1', { result: 'a' });
                await storage.saveOnceResult(workflowId, 'step1', 'action-b', 'key1', { result: 'b' });

                expect(await storage.getOnceResult(workflowId, 'step1', 'action-a', 'key1')).toEqual({ result: 'a' });
                expect(await storage.getOnceResult(workflowId, 'step1', 'action-b', 'key1')).toEqual({ result: 'b' });
            });

            it('should isolate results by step name', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [
                    { name: 'step1', data: {} },
                    { name: 'step2', data: {} }
                ], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', { result: 'a' });
                await storage.saveOnceResult(workflowId, 'step2', 'action', 'key1', { result: 'b' });

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key1')).toEqual({ result: 'a' });
                expect(await storage.getOnceResult(workflowId, 'step2', 'action', 'key1')).toEqual({ result: 'b' });
            });

            it('should isolate results by workflow', async () => {
                const { workflowId: workflowId1 } = await storage.scheduleWorkflowWithSteps('workflow1', {}, [], undefined);
                const { workflowId: workflowId2 } = await storage.scheduleWorkflowWithSteps('workflow2', {}, [], undefined);

                await storage.saveOnceResult(workflowId1, 'step1', 'action', 'key1', { result: 'a' });
                await storage.saveOnceResult(workflowId2, 'step1', 'action', 'key1', { result: 'b' });

                expect(await storage.getOnceResult(workflowId1, 'step1', 'action', 'key1')).toEqual({ result: 'a' });
                expect(await storage.getOnceResult(workflowId2, 'step1', 'action', 'key1')).toEqual({ result: 'b' });
            });

            it('should store results with an empty key', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', '', { result: 'default' });

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', '')).toEqual({ result: 'default' });
            });

            it('should store primitive string results', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', '2026-08-27T12:00:00.000Z');

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key1')).toBe('2026-08-27T12:00:00.000Z');
            });

            it('should store primitive number and boolean results', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'num', 0.123456);
                await storage.saveOnceResult(workflowId, 'step1', 'action', 'bool', true);
                await storage.saveOnceResult(workflowId, 'step1', 'action', 'null', null);

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'num')).toBeCloseTo(0.123456);
                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'bool')).toBe(true);
                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'null')).toBeNull();
            });

            it('should store array results', async () => {
                const { workflowId } = await storage.scheduleWorkflowWithSteps('test-workflow', {}, [], undefined);

                await storage.saveOnceResult(workflowId, 'step1', 'action', 'key1', [1, 'two', null, { three: true }]);

                expect(await storage.getOnceResult(workflowId, 'step1', 'action', 'key1')).toEqual([1, 'two', null, { three: true }]);
            });
        });
    });
}

// Test runner for MockWorkflowStorage
import { MockWorkflowStorage } from './mock/mock';

describe('MockWorkflowStorage Once Result Tests', () => {
    createOnceResultTests(() => new MockWorkflowStorage());
});
