import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from './workflow-data';
import { MockWorkflowStorage } from './storage/mock/mock';
import { noopLogger } from '../utils/logger';
import { InMemoryRateLimiter } from './rate-limiter';

const dataSchema = z.object({
    counter: z.number(),
    ran: z.array(z.string()),
});

type Data = z.infer<typeof dataSchema>;

type TestRegistry = {
    'retry-workflow': Workflow<{}, Data>;
};

const STEP_1 = 'step-1';
const STEP_2 = 'step-2';
const STEP_3 = 'step-3';

function registerRetryWorkflow(manager: WorkflowManager<TestRegistry>, failOnce: Set<string>): void {
    const workflow = new Workflow<{}, Data, TestRegistry>({}, new BasicWorkflowData(dataSchema));
    workflow.setMaxRetries(0);

    workflow.setSteps([
        {
            name: STEP_1,
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1, ran: [...data.ran, STEP_1] });
            }
        },
        {
            name: STEP_2,
            execute: async (ctx) => {
                if (failOnce.has(ctx.workflowId)) {
                    failOnce.delete(ctx.workflowId);
                    throw new Error('transient failure');
                }
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 10, ran: [...data.ran, STEP_2] });
            }
        },
        {
            name: STEP_3,
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 100, ran: [...data.ran, STEP_3] });
            }
        },
    ]);

    manager.registerWorkflow('retry-workflow', workflow);
}

function createWorkerSet(storage: MockWorkflowStorage, failOnce: Set<string>, rateLimiter?: InMemoryRateLimiter) {
    const manager = new WorkflowManager<TestRegistry>(storage, { logger: noopLogger });
    registerRetryWorkflow(manager, failOnce);

    const rl = rateLimiter ?? new InMemoryRateLimiter({ 'retry-workflow': { maxConcurrent: 5 } }, 20);

    const worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, {
        logger: noopLogger,
        httpClient: { request: vi.fn() }
    }, rl);

    return { manager, worker, rateLimiter: rl };
}

async function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs: number, intervalMs = 10): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await predicate()) {
            return;
        }
        await sleep(intervalMs);
    }
    throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function getWf(storage: MockWorkflowStorage, id: string) {
    return storage.getWorkflows().find(w => w.id === id);
}

describe('Retry failed workflows - E2E', () => {
    let storage: MockWorkflowStorage;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
    });

    it('retries a failed workflow into pending and completes it via the rate-limited worker loop without re-running completed steps', async () => {
        const failOnce = new Set<string>();
        const first = createWorkerSet(storage, failOnce);

        const scheduleResult = await first.manager.scheduleWorkflow('retry-workflow', { counter: 0, ran: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;
        failOnce.add(workflowId);

        const firstRunPromise = first.worker.runLoop();

        // First run fails on step-2 (step-3 gets aborted)
        await waitFor(async () => (await storage.getWorkflowInstance(workflowId))?.status === 'failed', 5000);

        expect(getWf(storage, workflowId)!.status).toBe('failed');
        expect((await storage.getStepInstance(workflowId, STEP_1))?.status).toBe('completed');
        expect((await storage.getStepInstance(workflowId, STEP_2))?.status).toBe('failed');
        expect((await storage.getStepInstance(workflowId, STEP_3))?.status).toBe('aborted');

        // Stop the worker so the retry does not race with pickup, and we can
        // deterministically observe the pending state the retry produces.
        await first.worker.stop();
        await firstRunPromise;

        // Retry from the failed step
        const result = await first.manager.retryFailedWorkflows({ name: 'retry-workflow', mode: 'failed-step' });
        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });

        // Retried workflow must be queued as pending, not running
        expect(getWf(storage, workflowId)!.status).toBe('pending');

        // A fresh worker picks it up through the rate-limited loop and completes it
        const second = createWorkerSet(storage, failOnce);
        const secondRunPromise = second.worker.runLoop();

        await waitFor(async () => getWf(storage, workflowId)?.status === 'completed', 5000);

        const wf = getWf(storage, workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data.counter).toBe(111); // 1 + 10 + 100
        expect(wf.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);

        // Step-1 was not re-run; step-2 and step-3 completed on the retry
        expect((await storage.getStepInstance(workflowId, STEP_1))?.status).toBe('completed');
        expect((await storage.getStepInstance(workflowId, STEP_2))?.status).toBe('completed');
        expect((await storage.getStepInstance(workflowId, STEP_3))?.status).toBe('completed');

        await second.worker.stop();
        await secondRunPromise;
    }, 15000);

    it('retries multiple failed workflows and processes them within the maxConcurrent rate limit', async () => {
        const failOnce = new Set<string>();
        let active = 0;
        let maxActive = 0;

        const manager = new WorkflowManager<TestRegistry>(storage, { logger: noopLogger });

        const workflow = new Workflow<{}, Data, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(0);
        workflow.setSteps([
            {
                name: STEP_1,
                execute: async (ctx) => {
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 1, ran: [...data.ran, STEP_1] });
                }
            },
            {
                name: STEP_2,
                execute: async (ctx) => {
                    if (failOnce.has(ctx.workflowId)) {
                        failOnce.delete(ctx.workflowId);
                        throw new Error('transient failure');
                    }
                    active++;
                    maxActive = Math.max(maxActive, active);
                    try {
                        await sleep(50);
                    } finally {
                        active--;
                    }
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 10, ran: [...data.ran, STEP_2] });
                }
            },
            {
                name: STEP_3,
                execute: async (ctx) => {
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 100, ran: [...data.ran, STEP_3] });
                }
            },
        ]);
        manager.registerWorkflow('retry-workflow', workflow);

        const rateLimiter = new InMemoryRateLimiter({ 'retry-workflow': { maxConcurrent: 1 } }, 10);
        const worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, {
            logger: noopLogger,
            httpClient: { request: vi.fn() }
        }, rateLimiter);

        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
            const r = await manager.scheduleWorkflow('retry-workflow', { counter: 0, ran: [] });
            const id = (r as { workflowId: string }).workflowId;
            failOnce.add(id);
            ids.push(id);
        }

        const runPromise = worker.runLoop();

        // All three fail on their first run
        await waitFor(async () => {
            const instances = await Promise.all(ids.map(id => storage.getWorkflowInstance(id)));
            return instances.every(w => w?.status === 'failed');
        }, 8000);

        // Retry all of them
        const result = await manager.retryFailedWorkflows({ name: 'retry-workflow', mode: 'failed-step' });
        expect(result.matched).toBe(3);
        expect(result.resumed).toBe(3);
        expect(result.skipped).toBe(0);
        expect(result.failures).toEqual([]);

        // All three complete
        await waitFor(async () => {
            const instances = await Promise.all(ids.map(id => storage.getWorkflowInstance(id)));
            return instances.every(w => w?.status === 'completed');
        }, 10000);

        // Rate limit respected: at most one step-2 execution at a time despite 3 queued retries
        expect(maxActive).toBe(1);

        await worker.stop();
        await runPromise;
    }, 20000);
});
