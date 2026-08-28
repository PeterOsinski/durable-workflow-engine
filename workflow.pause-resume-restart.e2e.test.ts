import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from './workflow-data';
import { MockWorkflowStorage } from './storage/mock/mock';
import { noopLogger } from '../utils/logger';
import { InMemoryRateLimiter } from './rate-limiter';
import { TimeDelayWaitHandler } from './wait-handlers/time-delay-handler';
import { waitRegistry } from './wait-registry';

const dataSchema = z.object({
    counter: z.number(),
    ran: z.array(z.string()),
});

type Data = z.infer<typeof dataSchema>;

type TestRegistry = {
    'multi-step-workflow': Workflow<{}, Data>;
};

const STEP_1 = 'step-1';
const STEP_2 = 'step-2';
const STEP_3 = 'step-3';

interface WorkflowSet {
    manager: WorkflowManager<TestRegistry>;
    worker: WorkflowWorker;
    rateLimiter: InMemoryRateLimiter;
}

function registerMultiStepWorkflow(manager: WorkflowManager<TestRegistry>): void {
    const workflow = new Workflow<{}, Data, TestRegistry>({}, new BasicWorkflowData(dataSchema));

    workflow.setSteps([
        {
            name: STEP_1,
            execute: async (ctx) => {
                await new Promise(resolve => setTimeout(resolve, 80));
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1, ran: [...data.ran, STEP_1] });
            }
        },
        {
            name: STEP_2,
            execute: async (ctx) => {
                await new Promise(resolve => setTimeout(resolve, 80));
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

    manager.registerWorkflow('multi-step-workflow', workflow);
}

function createWorkerSet(storage: MockWorkflowStorage, rateLimiter?: InMemoryRateLimiter): WorkflowSet {
    const manager = new WorkflowManager<TestRegistry>(storage, { logger: noopLogger });
    registerMultiStepWorkflow(manager);

    const rl = rateLimiter ?? new InMemoryRateLimiter({ 'multi-step-workflow': { maxConcurrent: 5 } }, 20);

    const worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, {
        logger: noopLogger,
        httpClient: { request: vi.fn() }
    }, rl);

    (worker as any).pausedNamesRefreshMs = 10;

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

describe('Workflow Pause/Resume at Step Boundary - E2E', () => {
    let storage: MockWorkflowStorage;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
    });

    it('pauses a running workflow at the next step boundary and resumes without re-running completed steps', async () => {
        const { manager, worker } = createWorkerSet(storage);

        const scheduleResult = await manager.scheduleWorkflow('multi-step-workflow', { counter: 0, ran: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const runPromise = worker.runLoop();

        await waitFor(async () => (await storage.getWorkflowInstance(workflowId))?.status === 'running', 2000);

        // Pause while step-1 is mid-flight (its 80ms delay is still elapsing)
        await storage.addPausedWorkflowName('multi-step-workflow', 'stop');

        // Step-1 must finish, then the workflow must stop before starting step-2
        await waitFor(async () => (await storage.getStepInstance(workflowId, STEP_1))?.status === 'completed', 2000);

        // Ample time for the worker to (incorrectly) start step-2/step-3 if pause were ignored
        await sleep(400);

        const pausedWf = getWf(storage, workflowId)!;
        expect(pausedWf.status).not.toBe('completed');
        expect(pausedWf.status).not.toBe('failed');
        expect(pausedWf.data.counter).toBe(1);
        expect(pausedWf.data.ran).toEqual([STEP_1]);

        const step1 = await storage.getStepInstance(workflowId, STEP_1);
        const step2 = await storage.getStepInstance(workflowId, STEP_2);
        const step3 = await storage.getStepInstance(workflowId, STEP_3);
        expect(step1?.status).toBe('completed');
        expect(step2?.status).toBe('pending');
        expect(step3?.status).toBe('pending');

        // Resume — workflow continues from step-2, without re-running step-1
        await storage.removePausedWorkflowName('multi-step-workflow');

        await waitFor(async () => getWf(storage, workflowId)?.status === 'completed', 5000);

        const finalWf = getWf(storage, workflowId)!;
        expect(finalWf.status).toBe('completed');
        expect(finalWf.data.counter).toBe(111);
        expect(finalWf.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);

        await worker.stop();
        await runPromise;
    }, 15000);

    it('pauses cleanly at the next boundary when triggered after the first step has already completed', async () => {
        const { manager, worker } = createWorkerSet(storage);

        const scheduleResult = await manager.scheduleWorkflow('multi-step-workflow', { counter: 0, ran: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const runPromise = worker.runLoop();

        // Wait for step-1 to complete before pausing.
        //
        // The step-1/step-2 boundary is already gone by the time this observation is
        // possible: the worker evaluates the pause and pulls step-2 in the same microtask
        // chain in which step-1 is marked completed, whereas this poll can only run on a
        // later timer tick. The pause therefore lands while step-2 is in flight, and an
        // in-flight step always runs to completion (same guarantee the first test relies
        // on for step-1). So the workflow must halt at the step-2/step-3 boundary.
        await waitFor(async () => (await storage.getStepInstance(workflowId, STEP_1))?.status === 'completed', 2000);

        await storage.addPausedWorkflowName('multi-step-workflow', 'stop');
        await sleep(400);

        const pausedWf = getWf(storage, workflowId)!;
        expect(pausedWf.status).not.toBe('completed');
        expect(pausedWf.status).not.toBe('failed');
        expect(pausedWf.data.counter).toBe(11);
        expect(pausedWf.data.ran).toEqual([STEP_1, STEP_2]);

        const step3 = await storage.getStepInstance(workflowId, STEP_3);
        expect(step3?.status).toBe('pending');

        await storage.removePausedWorkflowName('multi-step-workflow');
        await waitFor(async () => getWf(storage, workflowId)?.status === 'completed', 5000);

        const finalWf = getWf(storage, workflowId)!;
        expect(finalWf.data.counter).toBe(111);
        expect(finalWf.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);

        await worker.stop();
        await runPromise;
    }, 15000);
});

describe('Workflow Pause/Resume Surviving Process Restart - E2E', () => {
    let storage: MockWorkflowStorage;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
    });

    it('reloads a paused mid-flight workflow after worker restart and continues from the next step', async () => {
        const first = createWorkerSet(storage);

        const scheduleResult = await first.manager.scheduleWorkflow('multi-step-workflow', { counter: 0, ran: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const firstRunPromise = first.worker.runLoop();

        await waitFor(async () => (await storage.getWorkflowInstance(workflowId))?.status === 'running', 2000);

        // Pause while step-1 is mid-flight
        await storage.addPausedWorkflowName('multi-step-workflow', 'stop');
        await waitFor(async () => (await storage.getStepInstance(workflowId, STEP_1))?.status === 'completed', 2000);
        await sleep(200);

        // Simulate process restart: drain old worker, start a fresh worker on the same storage
        await first.worker.stop();
        await firstRunPromise;

        const second = createWorkerSet(storage);
        const secondRunPromise = second.worker.runLoop();

        // After restart the workflow must remain paused (durable state), not complete
        await sleep(300);
        let wf = getWf(storage, workflowId)!;
        expect(wf.status).not.toBe('completed');
        expect(wf.data.counter).toBe(1);
        expect(wf.data.ran).toEqual([STEP_1]);

        const step2 = await storage.getStepInstance(workflowId, STEP_2);
        expect(step2?.status).toBe('pending');

        // Unpause — the reloaded workflow continues from step-2
        await storage.removePausedWorkflowName('multi-step-workflow');
        await waitFor(async () => getWf(storage, workflowId)?.status === 'completed', 5000);

        wf = getWf(storage, workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data.counter).toBe(111);
        expect(wf.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);

        await second.worker.stop();
        await secondRunPromise;
    }, 20000);

    it('keeps pending workflows paused across restart and completes them after unpause', async () => {
        const first = createWorkerSet(storage);

        const r1 = await first.manager.scheduleWorkflow('multi-step-workflow', { counter: 0, ran: [] });
        const r2 = await first.manager.scheduleWorkflow('multi-step-workflow', { counter: 0, ran: [] });
        const id1 = (r1 as { workflowId: string }).workflowId;
        const id2 = (r2 as { workflowId: string }).workflowId;

        await storage.addPausedWorkflowName('multi-step-workflow');

        const firstRunPromise = first.worker.runLoop();
        await sleep(150);
        await first.worker.stop();
        await firstRunPromise;

        expect(getWf(storage, id1)!.status).toBe('pending');
        expect(getWf(storage, id2)!.status).toBe('pending');

        const second = createWorkerSet(storage);
        const secondRunPromise = second.worker.runLoop();
        await sleep(200);

        expect(getWf(storage, id1)!.status).toBe('pending');
        expect(getWf(storage, id2)!.status).toBe('pending');

        await storage.removePausedWorkflowName('multi-step-workflow');

        await waitFor(async () =>
            getWf(storage, id1)?.status === 'completed' && getWf(storage, id2)?.status === 'completed', 5000);

        expect(getWf(storage, id1)!.data.counter).toBe(111);
        expect(getWf(storage, id1)!.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);
        expect(getWf(storage, id2)!.data.counter).toBe(111);
        expect(getWf(storage, id2)!.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);

        await second.worker.stop();
        await secondRunPromise;
    }, 20000);

    it('reloads a running workflow whose lease expired during restart and completes it', async () => {
        const { manager, worker } = createWorkerSet(storage);

        const scheduleResult = await manager.scheduleWorkflow('multi-step-workflow', { counter: 0, ran: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Manually place the workflow + its first step into a running/expired-lease state,
        // simulating a process that crashed mid-step and lost its in-memory leases.
        await storage.updateWorkflowStatus(workflowId, 'running');
        await storage.extendWorkflowLease(workflowId, new Date(Date.now() - 1000));
        const steps = await storage.getWorkflowSteps(workflowId);
        const firstStep = steps.find(s => s.stepName === STEP_1)!;
        await storage.updateStepStatus(firstStep.id, 'running');
        await storage.extendStepLease(firstStep.id, new Date(Date.now() - 1000));

        // Fresh worker (restart) must pick it up and complete it
        const second = createWorkerSet(storage);
        const runPromise = second.worker.runLoop();

        await waitFor(async () => getWf(storage, workflowId)?.status === 'completed', 5000);

        const wf = getWf(storage, workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data.counter).toBe(111);
        expect(wf.data.ran).toEqual([STEP_1, STEP_2, STEP_3]);

        await second.worker.stop();
        await runPromise;
    }, 15000);
});

describe('Waiting Workflows Respect Pause Across Restart - E2E', () => {
    let storage: MockWorkflowStorage;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        waitRegistry.register(new TimeDelayWaitHandler(storage, 10));
    });

    it('does not complete a waiting workflow while its type is paused, even after its wait is fulfilled', async () => {
        const { manager, worker } = createWorkerSet(storage);

        const waitingSchema = z.object({ counter: z.number() });
        type WaitingData = z.infer<typeof waitingSchema>;
        type WaitingRegistry = { 'waiting-workflow': Workflow<{}, WaitingData> };

        const workflow = new Workflow<{}, WaitingData, WaitingRegistry>({}, new BasicWorkflowData(waitingSchema));
        workflow.setSteps([
            {
                name: 'wait-step',
                execute: async (ctx) => {
                    await ctx.waitFor('time-delay', 'phase-1', { timeoutSeconds: 30 });
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 1 });
                }
            },
            {
                name: 'after-wait-step',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 10 });
                }
            },
        ]);
        manager.registerWorkflow('waiting-workflow', workflow);

        const scheduleResult = await manager.scheduleWorkflow('waiting-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const runPromise = worker.runLoop();

        await waitFor(async () => (await storage.getWorkflowInstance(workflowId))?.status === 'waiting', 2000);

        // Pause the type, then fulfill the wait — the workflow must not proceed
        await storage.addPausedWorkflowName('waiting-workflow', 'stop');

        await worker.resumeWorkflow(workflowId, 'time-delay', 'phase-1', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-1', completedAt: new Date() }
        });

        await sleep(400);

        let wf = getWf(storage, workflowId)!;
        expect(wf.status).not.toBe('completed');
        expect(wf.status).not.toBe('failed');
        expect(wf.data.counter).toBe(0);

        // Unpause — the workflow resumes and completes
        await storage.removePausedWorkflowName('waiting-workflow');
        await waitFor(async () => getWf(storage, workflowId)?.status === 'completed', 5000);

        wf = getWf(storage, workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data.counter).toBe(11);

        await worker.stop();
        await runPromise;
    }, 15000);
});
