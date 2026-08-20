import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { noopLogger } from '../utils/logger';

async function waitForStatus(
    storage: MockWorkflowStorage,
    workflowId: string,
    targetStatus: string,
    maxAttempts: number = 100
): Promise<void> {
    let attempts = 0;
    while (attempts < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 10));
        attempts++;
        const workflow = storage.getWorkflows().find(w => w.id === workflowId);
        if (workflow?.status === targetStatus) {
            return;
        }
    }
    throw new Error(`Workflow ${workflowId} did not reach status ${targetStatus} within ${maxAttempts * 10}ms`);
}

describe('Workflow TerminationCallback - E2E', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: noopLogger });
        const mockHttpClient = { request: vi.fn() };
        worker = new WorkflowWorker(storage, manager, { concurrency: 1, loopDelayMs: 10 }, { logger: noopLogger, httpClient: mockHttpClient });
    });

    afterEach(async () => {
        await worker.stop();
    });

    describe('Success scenario', () => {
        it('should invoke terminationCallback with final data and completed status via runLoop', async () => {
            const terminationCallback = vi.fn();

            const dataSchema = z.object({
                step1Done: z.boolean().optional(),
                step2Done: z.boolean().optional()
            });

            type TestRegistry = {
                'e2e-success': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            };

            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'e2e-dep-value' },
                new BasicWorkflowData(dataSchema)
            );
            workflow.setSteps([
                {
                    name: 'step-1',
                    execute: async (ctx) => {
                        ctx.setData({ step1Done: true });
                    }
                },
                {
                    name: 'step-2',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        ctx.setData({ step1Done: data.step1Done, step2Done: true });
                    }
                }
            ]);
            workflow.setTerminationCallback(terminationCallback);

            manager.registerWorkflow('e2e-success', workflow);
            const scheduleResult = await manager.scheduleWorkflow('e2e-success', {});
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = worker.runLoop();
            await waitForStatus(storage, workflowId, 'completed');
            await worker.stop();
            await runLoopPromise;

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect(wf.data).toEqual({ step1Done: true, step2Done: true });

            expect(terminationCallback).toHaveBeenCalledTimes(1);
            expect(terminationCallback).toHaveBeenCalledWith(
                { dep: expect.any(Function) as unknown },
                { step1Done: true, step2Done: true },
                { workflowId, status: 'completed', statusMessage: undefined, statusData: undefined },
                expect.any(Object)
            );
        });

        it('should invoke terminationCallback with statusMessage and statusData from ctx.complete helper', async () => {
            const terminationCallback = vi.fn();

            const dataSchema = z.object({ step1Done: z.boolean().optional() });

            type TestRegistry = {
                'e2e-helper': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            };

            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'e2e-dep' },
                new BasicWorkflowData(dataSchema)
            );
            workflow.setSteps([
                {
                    name: 'do-work',
                    execute: async (ctx) => {
                        ctx.setData({ step1Done: true });
                    }
                },
                {
                    name: 'finalize',
                    execute: async (ctx) => {
                        ctx.complete('E2E completion message', { customKey: 'customValue' });
                    }
                }
            ]);
            workflow.setTerminationCallback(terminationCallback);

            manager.registerWorkflow('e2e-helper', workflow);
            const scheduleResult = await manager.scheduleWorkflow('e2e-helper', {});
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = worker.runLoop();
            await waitForStatus(storage, workflowId, 'completed');
            await worker.stop();
            await runLoopPromise;

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect(wf.statusMessages).toBe('E2E completion message');
            expect(wf.statusData).toEqual({ customKey: 'customValue' });

            expect(terminationCallback).toHaveBeenCalledTimes(1);
            expect(terminationCallback).toHaveBeenCalledWith(
                { dep: expect.any(Function) as unknown },
                { step1Done: true },
                { workflowId, status: 'completed', statusMessage: 'E2E completion message', statusData: { customKey: 'customValue' } },
                expect.any(Object)
            );
        });
    });

    describe('Failure scenario', () => {
        it('should invoke terminationCallback with failed status when a step throws', async () => {
            const terminationCallback = vi.fn();

            const dataSchema = z.object({ step1Done: z.boolean().optional() });

            type TestRegistry = {
                'e2e-failure': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            };

            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'e2e-dep' },
                new BasicWorkflowData(dataSchema)
            );
            workflow.setSteps([
                {
                    name: 'step-ok',
                    execute: async (ctx) => {
                        ctx.setData({ step1Done: true });
                    }
                },
                {
                    name: 'step-fail',
                    execute: async () => {
                        throw new Error('E2E simulated failure');
                    }
                }
            ]);
            workflow.setMaxRetries(0);
            workflow.setTerminationCallback(terminationCallback);

            manager.registerWorkflow('e2e-failure', workflow);
            const scheduleResult = await manager.scheduleWorkflow('e2e-failure', {});
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = worker.runLoop();
            await waitForStatus(storage, workflowId, 'failed');
            await worker.stop();
            await runLoopPromise;

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('failed');
            expect(wf.data).toEqual({ step1Done: true });

            expect(terminationCallback).toHaveBeenCalledTimes(1);
            expect(terminationCallback).toHaveBeenCalledWith(
                { dep: expect.any(Function) as unknown },
                { step1Done: true },
                { workflowId, status: 'failed', statusMessage: undefined, statusData: undefined },
                expect.any(Object)
            );
        });

        it('should invoke terminationCallback with aborted status when ctx.abort is called', async () => {
            const terminationCallback = vi.fn();

            const dataSchema = z.object({ step1Done: z.boolean().optional() });

            type TestRegistry = {
                'e2e-abort': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            };

            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'e2e-dep' },
                new BasicWorkflowData(dataSchema)
            );
            workflow.setSteps([
                {
                    name: 'step-ok',
                    execute: async (ctx) => {
                        ctx.setData({ step1Done: true });
                    }
                },
                {
                    name: 'step-abort',
                    execute: async (ctx) => {
                        ctx.abort('E2E abort reason', { abortCode: 42 });
                    }
                }
            ]);
            workflow.setTerminationCallback(terminationCallback);

            manager.registerWorkflow('e2e-abort', workflow);
            const scheduleResult = await manager.scheduleWorkflow('e2e-abort', {});
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = worker.runLoop();
            await waitForStatus(storage, workflowId, 'aborted');
            await worker.stop();
            await runLoopPromise;

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('aborted');
            expect(wf.statusMessages).toBe('E2E abort reason');
            expect(wf.statusData).toEqual({ abortCode: 42 });
            expect(wf.data).toEqual({ step1Done: true });

            expect(terminationCallback).toHaveBeenCalledTimes(1);
            expect(terminationCallback).toHaveBeenCalledWith(
                { dep: expect.any(Function) as unknown },
                { step1Done: true },
                { workflowId, status: 'aborted', statusMessage: 'E2E abort reason', statusData: { abortCode: 42 } },
                expect.any(Object)
            );
        });
    });

    describe('Edge cases', () => {
        it('should not crash runLoop when terminationCallback throws', async () => {
            const terminationCallback = vi.fn().mockRejectedValue(new Error('Callback throws'));

            const dataSchema = z.object({ step1Done: z.boolean().optional() });

            type TestRegistry = {
                'e2e-throw': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            };

            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'e2e-dep' },
                new BasicWorkflowData(dataSchema)
            );
            workflow.setSteps([
                {
                    name: 'step-ok',
                    execute: async (ctx) => {
                        ctx.setData({ step1Done: true });
                    }
                }
            ]);
            workflow.setTerminationCallback(terminationCallback);

            manager.registerWorkflow('e2e-throw', workflow);
            const scheduleResult = await manager.scheduleWorkflow('e2e-throw', {});
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = worker.runLoop();
            await waitForStatus(storage, workflowId, 'completed');
            await worker.stop();
            await runLoopPromise; // should resolve without error

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect(terminationCallback).toHaveBeenCalledTimes(1);
        });
    });
});
