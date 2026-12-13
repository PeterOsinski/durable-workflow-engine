import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from './workflow-data';
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';
import { WorkflowLogWriter, WorkflowLogEntry } from './log-writer';

function createMockLogWriter(): { writer: WorkflowLogWriter; entries: WorkflowLogEntry[] } {
    const entries: WorkflowLogEntry[] = [];
    return {
        entries,
        writer: {
            write: (entry) => { entries.push(entry); },
            flush: async () => {},
            close: () => {},
        },
    };
}

describe('WorkflowWorker - ctx.once', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: { request: vi.fn() } });
    });

    it('should run the action once across a step retry and return the cached result', async () => {
        const action = vi.fn().mockResolvedValue(42);
        const dataSchema = z.object({ value: z.number().optional(), attempt: z.number().optional() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    const value = await ctx.once(action, { name: 'random', key: '1234' });
                    await ctx.setData({ value });
                    if (!data.attempt) {
                        await ctx.setData({ attempt: 1 });
                        throw new Error('fail once');
                    }
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // First run: step throws after once succeeds, workflow suspended for retry
        await worker.runWorkflow(workflowId);
        expect(storage.getWorkflows()[0].status).toBe('retry');

        // Wait for retry delay, run again: step re-executes and completes
        await new Promise(resolve => setTimeout(resolve, 50));
        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data.value).toBe(42);
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('should re-run the action if it throws before a result is saved', async () => {
        const action = vi.fn()
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValue('ok');
        const dataSchema = z.object({ value: z.string().optional() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    const value = await ctx.once(action, { name: 'fetch' });
                    await ctx.setData({ value });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);
        expect(storage.getWorkflows()[0].status).toBe('retry');

        await new Promise(resolve => setTimeout(resolve, 50));
        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data.value).toBe('ok');
        expect(action).toHaveBeenCalledTimes(2);
    });

    it('should cache results independently by key and dedupe them on retry', async () => {
        const actionA = vi.fn().mockResolvedValue('a');
        const actionB = vi.fn().mockResolvedValue('b');
        const dataSchema = z.object({ a: z.string().optional(), b: z.string().optional(), attempt: z.number().optional() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    const a = await ctx.once(actionA, { name: 'action', key: 'k1' });
                    const b = await ctx.once(actionB, { name: 'action', key: 'k2' });
                    await ctx.setData({ a, b });
                    if (!data.attempt) {
                        await ctx.setData({ attempt: 1 });
                        throw new Error('fail once');
                    }
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);
        await new Promise(resolve => setTimeout(resolve, 50));
        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data.a).toBe('a');
        expect(wf.data.b).toBe('b');
        expect(actionA).toHaveBeenCalledTimes(1);
        expect(actionB).toHaveBeenCalledTimes(1);
    });

    it('should dedupe keyless actions of the same name within a step', async () => {
        const action = vi.fn().mockResolvedValue('shared');
        const dataSchema = z.object({ value: z.string().optional(), attempt: z.number().optional() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    const value = await ctx.once(action, { name: 'no-key' });
                    await ctx.setData({ value });
                    if (!data.attempt) {
                        await ctx.setData({ attempt: 1 });
                        throw new Error('fail once');
                    }
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);
        await new Promise(resolve => setTimeout(resolve, 50));
        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data.value).toBe('shared');
        expect(action).toHaveBeenCalledTimes(1);
    });

    it('should fail the step when the action returns a non-serializable result', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(0);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    await ctx.once(async () => undefined as any, { name: 'bad' });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed');
        const step = storage.getSteps()[0];
        expect(step.status).toBe('failed');
        expect(step.statusMessages).toContain('JSON-serializable');
    });

    it('should log a once.error event and fail the step when the action throws', async () => {
        const action = vi.fn().mockRejectedValue(new Error('boom'));
        const { writer, entries } = createMockLogWriter();

        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(0);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    await ctx.once(action, { name: 'fetch', key: 'k1' });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const workerWithLogs = new WorkflowWorker(
            storage,
            manager,
            { concurrency: 1 },
            { logger: new MemoryLogger(), httpClient: { request: vi.fn() } },
            undefined,
            undefined,
            writer,
        );
        await workerWithLogs.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed');
        expect(action).toHaveBeenCalledTimes(1);

        const onceError = entries.find(e => e.data?._system_event === 'once.error');
        expect(onceError).toBeDefined();
        expect(onceError!.level).toBe('error');
        expect(onceError!.message).toBe('once: running once throw error');
        expect(onceError!.stepName).toBe('once-step');
        expect(onceError!.data).toEqual({
            _system_event: 'once.error',
            actionName: 'fetch',
            actionKey: 'k1',
            errorMessage: 'boom',
        });
    });

    it('should log a once.error event on the failing attempt and still recover on retry', async () => {
        const action = vi.fn()
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValue('ok');
        const { writer, entries } = createMockLogWriter();

        const dataSchema = z.object({ value: z.string().optional() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10);
        workflow.setSteps([
            {
                name: 'once-step',
                execute: async (ctx) => {
                    const value = await ctx.once(action, { name: 'fetch' });
                    await ctx.setData({ value });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const workerWithLogs = new WorkflowWorker(
            storage,
            manager,
            { concurrency: 1 },
            { logger: new MemoryLogger(), httpClient: { request: vi.fn() } },
            undefined,
            undefined,
            writer,
        );

        await workerWithLogs.runWorkflow(workflowId);
        expect(storage.getWorkflows()[0].status).toBe('retry');

        await new Promise(resolve => setTimeout(resolve, 50));
        await workerWithLogs.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data.value).toBe('ok');
        expect(action).toHaveBeenCalledTimes(2);

        const onceErrors = entries.filter(e => e.data?._system_event === 'once.error');
        expect(onceErrors).toHaveLength(1);
        expect(onceErrors[0].data).toEqual({
            _system_event: 'once.error',
            actionName: 'fetch',
            actionKey: '',
            errorMessage: 'boom',
        });
    });
});
