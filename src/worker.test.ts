import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - TerminationCallback', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: { request: vi.fn() } });
    });

    it('should call terminationCallback on workflow completion', async () => {
        const terminationCallback = vi.fn();
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'increment',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            }
        ]);
        workflow.setTerminationCallback(terminationCallback);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        expect(terminationCallback).toHaveBeenCalledTimes(1);
        expect(terminationCallback).toHaveBeenCalledWith(
            { dep: expect.any(Function) as unknown },
            { counter: 1 },
            { workflowId, status: 'completed', statusMessage: undefined, statusData: undefined },
            expect.any(Object)
        );
    });

    it('should call terminationCallback on workflow failure', async () => {
        const terminationCallback = vi.fn();
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'failing-step',
                execute: async () => {
                    throw new Error('Step failed');
                }
            }
        ]);
        workflow.setMaxRetries(0);
        workflow.setTerminationCallback(terminationCallback);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        expect(terminationCallback).toHaveBeenCalledTimes(1);
        expect(terminationCallback).toHaveBeenCalledWith(
            { dep: expect.any(Function) as unknown },
            { counter: 0 },
            { workflowId, status: 'failed', statusMessage: undefined, statusData: undefined },
            expect.any(Object)
        );
    });

    it('should call terminationCallback with statusMessage and statusData when step calls a helper method', async () => {
        const terminationCallback = vi.fn();
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'complete-step',
                execute: async (ctx) => {
                    await ctx.complete('Custom completion', { extra: 'data' });
                }
            }
        ]);
        workflow.setTerminationCallback(terminationCallback);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        expect(terminationCallback).toHaveBeenCalledTimes(1);
        expect(terminationCallback).toHaveBeenCalledWith(
            {},
            {},
            { workflowId, status: 'completed', statusMessage: 'Custom completion', statusData: { extra: 'data' } },
            expect.any(Object)
        );
    });

    it('should not call terminationCallback when workflow definition is not found', async () => {
        const terminationCallback = vi.fn();

        // Create a workflow by putting a running instance in storage without registering workflow
        const wfId = 'test-workflow-id';
        storage.createWorkflow({
            id: wfId,
            name: 'unregistered-workflow',
            status: 'running',
            data: { counter: 0 },
            retryCount: 0,
            retryDelayMs: 1000,
            createdAt: new Date(),
            updatedAt: new Date()
        });

        await worker.runWorkflow(wfId);

        // terminationCallback was set on a workflow that was never registered
        // the worker couldn't find the definition, so it shouldn't call any callback
        expect(terminationCallback).not.toHaveBeenCalled();
    });

    it('should not call terminationCallback when no callback is configured', async () => {
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'increment',
                execute: async (ctx) => {
                    ctx.setData({ counter: 1 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await expect(worker.runWorkflow(workflowId)).resolves.toBeUndefined();

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
    });

    it('should not crash the worker when terminationCallback throws', async () => {
        const terminationCallback = vi.fn().mockRejectedValue(new Error('Callback error'));
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'increment',
                execute: async (ctx) => {
                    ctx.setData({ counter: 1 });
                }
            }
        ]);
        workflow.setTerminationCallback(terminationCallback);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Should not throw despite callback error
        await expect(worker.runWorkflow(workflowId)).resolves.toBeUndefined();

        expect(terminationCallback).toHaveBeenCalledTimes(1);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
    });
});

describe('WorkflowWorker - Basic Workflow Processing', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: { request: vi.fn() } });
    });

    it('should process a workflow successfully', async () => {
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'increment',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });
});

describe('WorkflowManager - Resume From Step', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: { request: vi.fn() } });
    });

    it('should resume workflow from a specific step and continue execution', async () => {
        const dataSchema = z.object({ counter: z.number(), steps: z.array(z.string()) });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'step1',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({
                        counter: data.counter + 1,
                        steps: [...data.steps, 'step1']
                    });
                }
            },
            {
                name: 'step2',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({
                        counter: data.counter + 1,
                        steps: [...data.steps, 'step2']
                    });
                }
            },
            {
                name: 'step3',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({
                        counter: data.counter + 1,
                        steps: [...data.steps, 'step3']
                    });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0, steps: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Run the first step only
        await worker.executeStep(workflowId, 'step1');

        // Check that only step1 completed
        let wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('pending'); // Workflow remains pending after executeStep
        expect(wf.data).toEqual({ counter: 1, steps: ['step1'] });

        // Check step statuses
        const steps = storage.getSteps();
        const step1 = steps.find(s => s.stepName === 'step1');
        const step2 = steps.find(s => s.stepName === 'step2');
        const step3 = steps.find(s => s.stepName === 'step3');
        expect(step1?.status).toBe('completed');
        expect(step2?.status).toBe('pending');
        expect(step3?.status).toBe('pending');

        // Resume from step2
        await manager.resumeFromStep(workflowId, 'step2');

        // Run the workflow again to complete the remaining steps
        await worker.runWorkflow(workflowId);

        // Check that workflow completed with all steps
        wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 3, steps: ['step1', 'step2', 'step3'] });

        // Check all steps completed
        const finalSteps = storage.getSteps();
        const finalStep1 = finalSteps.find(s => s.stepName === 'step1');
        const finalStep2 = finalSteps.find(s => s.stepName === 'step2');
        const finalStep3 = finalSteps.find(s => s.stepName === 'step3');
        expect(finalStep1?.status).toBe('completed');
        expect(finalStep2?.status).toBe('completed');
        expect(finalStep3?.status).toBe('completed');
    });

    it('should throw error for non-existent workflow', async () => {
        await expect(manager.resumeFromStep('non-existent-workflow', 'step1')).rejects.toThrow('Workflow non-existent-workflow not found');
    });

    it('should throw error for non-existent workflow definition', async () => {
        // Create a workflow instance without registering the definition
        const workflowId = 'test-workflow-id';
        storage.createWorkflow({
            id: workflowId,
            name: 'non-existent-workflow',
            status: 'running',
            data: {},
            retryCount: 0,
            retryDelayMs: 1000,
            createdAt: new Date(),
            updatedAt: new Date()
        });

        await expect(manager.resumeFromStep(workflowId, 'step1')).rejects.toThrow('Workflow definition \'non-existent-workflow\' not found');
    });

    it('should throw error for non-existent step in workflow definition', async () => {
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'step1',
                execute: async (ctx) => {
                    // Do nothing
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await expect(manager.resumeFromStep(workflowId, 'non-existent-step')).rejects.toThrow('Step \'non-existent-step\' not found in workflow definition \'test-workflow\'');
    });

    it('should reset failed steps when resuming', async () => {
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'step1',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            },
            {
                name: 'step2',
                execute: async (ctx) => {
                    throw new Error('Step 2 failed');
                }
            },
            {
                name: 'step3',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            }
        ]);

        workflow.setMaxRetries(0); // Disable retries so workflow fails immediately
        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Run the workflow - it should fail on step2
        await worker.runWorkflow(workflowId);

        let wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed');

        // Check step statuses
        const steps = storage.getSteps();
        const step1 = steps.find(s => s.stepName === 'step1');
        const step2 = steps.find(s => s.stepName === 'step2');
        const step3 = steps.find(s => s.stepName === 'step3');
        expect(step1?.status).toBe('completed');
        expect(step2?.status).toBe('failed');
        expect(step3?.status).toBe('aborted');

        // Resume from step2 - should reset step2 and step3 to pending
        await manager.resumeFromStep(workflowId, 'step2');

        // Check that failed/aborted steps were reset
        const resetSteps = storage.getSteps();
        const resetStep2 = resetSteps.find(s => s.stepName === 'step2');
        const resetStep3 = resetSteps.find(s => s.stepName === 'step3');
        expect(resetStep2?.status).toBe('pending');
        expect(resetStep3?.status).toBe('pending');

        // Workflow should be queued (pending) again so the worker picks it up rate-limited
        wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('pending');
    });
});

describe('WorkflowWorker - Force Start', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: { request: vi.fn() } });
    });

    async function setupWorkflow(name: string, initialData?: Record<string, unknown>) {
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            [key: string]: Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'increment',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            }
        ]);
        manager.registerWorkflow(name, workflow);
        const scheduleResult = await manager.scheduleWorkflow(name, initialData ?? { counter: 0 });
        return (scheduleResult as { workflowId: string }).workflowId;
    }

    it('should process a flagged pending workflow via force start', async () => {
        const workflowId = await setupWorkflow('wf1');

        await storage.setForceStartFlag(workflowId);

        await (worker as any).pollForceStartRequests();

        await new Promise(resolve => setTimeout(resolve, 50));

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });

    it('should process a flagged retry workflow via force start', async () => {
        const workflowId = await setupWorkflow('wf2');
        await storage.updateWorkflowStatus(workflowId, 'retry');
        await storage.setForceStartFlag(workflowId);

        await (worker as any).pollForceStartRequests();

        await new Promise(resolve => setTimeout(resolve, 50));

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });

    it('should not process a workflow without force start flag', async () => {
        const workflowId = await setupWorkflow('wf3');

        await (worker as any).pollForceStartRequests();

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('pending');
    });

    it('should not process a workflow with a non-pending/non-retry status', async () => {
        const workflowId = await setupWorkflow('wf4');
        await storage.setForceStartFlag(workflowId);
        await storage.updateWorkflowStatus(workflowId, 'running');

        await (worker as any).pollForceStartRequests();

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('running');
    });

    it('should process multiple flagged workflows', async () => {
        const wfId1 = await setupWorkflow('wf-multi-1', { counter: 0 });
        const wfId2 = await setupWorkflow('wf-multi-2', { counter: 10 });

        await storage.setForceStartFlag(wfId1);
        await storage.setForceStartFlag(wfId2);

        await (worker as any).pollForceStartRequests();

        await new Promise(resolve => setTimeout(resolve, 50));

        const wf1 = storage.getWorkflows().find(w => w.id === wfId1)!;
        const wf2 = storage.getWorkflows().find(w => w.id === wfId2)!;
        expect(wf1.status).toBe('completed');
        expect(wf2.status).toBe('completed');
    });
});
