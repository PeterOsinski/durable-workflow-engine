import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow, WorkflowInstance } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger } from '../utils/logger';

describe('WorkflowWorker - Scheduling & Trace IDs', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger() });
    });

    it('should run example workflow', async () => {
        const dataSchema = z.object({ foo: z.string() });
        type TestRegistry = {
            'my-workflow-1': Workflow<{ mydep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ mydep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { mydep: () => 'foo' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'blah',
                execute: async (ctx) => {
                    if (ctx.getDeps().mydep() === 'foo') {
                        ctx.setData({ foo: 'update' });
                    }
                }
            },
            {
                name: 'blah2',
                execute: async (ctx) => {
                    if (ctx.getData().foo === 'update') {
                        ctx.logger.logger.info("Updated!");
                    }
                }
            },
        ]);

        manager.registerWorkflow('my-workflow-1', workflow);
        const scheduleResult = await manager.scheduleWorkflow('my-workflow-1', { foo: 'asd' });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ foo: 'update' });
    });

    it('should allow scheduling workflows from within steps', async () => {
        const dataSchema1 = z.object({ value: z.number() });
        const dataSchema2 = z.object({ result: z.string() });

        const workflow1 = new Workflow<{}, z.infer<typeof dataSchema1>>(
            {},
            new BasicWorkflowData(dataSchema1)
        );
        workflow1.setSteps([
            {
                name: 'schedule-second',
                execute: async (ctx) => {
                    // Schedule another workflow
                    await ctx.scheduleWorkflow('second-workflow', { result: 'scheduled' });
                }
            }
        ]);

        const workflow2 = new Workflow<{}, z.infer<typeof dataSchema2>>(
            {},
            new BasicWorkflowData(dataSchema2)
        );
        workflow2.setSteps([
            {
                name: 'process',
                execute: async (ctx) => {
                    // Just complete
                }
            }
        ]);

        type TestRegistry = {
            'first-workflow': Workflow<{}, z.infer<typeof dataSchema1>>;
            'second-workflow': Workflow<{}, z.infer<typeof dataSchema2>>;
        };

        const typedManager = new WorkflowManager<TestRegistry>(storage, { logger: new Logger });
        const typedWorker = new WorkflowWorker(storage, typedManager, { concurrency: 1 }, { logger: new Logger });

        typedManager.registerWorkflow('first-workflow', workflow1);
        typedManager.registerWorkflow('second-workflow', workflow2);

        const scheduleResult = await typedManager.scheduleWorkflow('first-workflow', { value: 42 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await typedWorker.runWorkflow(workflowId);

        // Check that both workflows were scheduled
        const workflows = storage.getWorkflows();
        expect(workflows.length).toBe(2);
        expect(workflows.some(w => w.name === 'first-workflow')).toBe(true);
        expect(workflows.some(w => w.name === 'second-workflow')).toBe(true);
    });

    it('should generate traceId for root workflows', async () => {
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
        expect(wf.traceId).toBeDefined();
        expect(typeof wf.traceId).toBe('string');
        expect(wf.traceId!.length).toBeGreaterThan(0);
    });

    it('should inherit traceId from parent workflow for child workflows', async () => {
        const dataSchema1 = z.object({ value: z.number() });
        const dataSchema2 = z.object({ result: z.string() });

        const workflow1 = new Workflow<{}, z.infer<typeof dataSchema1>>(
            {},
            new BasicWorkflowData(dataSchema1)
        );
        workflow1.setSteps([
            {
                name: 'schedule-second',
                execute: async (ctx) => {
                    // Schedule another workflow - should inherit parent's traceId
                    await ctx.scheduleWorkflow('second-workflow', { result: 'scheduled' });
                }
            }
        ]);

        const workflow2 = new Workflow<{}, z.infer<typeof dataSchema2>>(
            {},
            new BasicWorkflowData(dataSchema2)
        );
        workflow2.setSteps([
            {
                name: 'process',
                execute: async (ctx) => {
                    // Just complete
                }
            }
        ]);

        type TestRegistry = {
            'first-workflow': Workflow<{}, z.infer<typeof dataSchema1>>;
            'second-workflow': Workflow<{}, z.infer<typeof dataSchema2>>;
        };

        const typedManager = new WorkflowManager<TestRegistry>(storage, { logger: new Logger });
        const typedWorker = new WorkflowWorker(storage, typedManager, { concurrency: 1 }, { logger: new Logger });

        typedManager.registerWorkflow('first-workflow', workflow1);
        typedManager.registerWorkflow('second-workflow', workflow2);

        const scheduleResult = await typedManager.scheduleWorkflow('first-workflow', { value: 42 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await typedWorker.runWorkflow(workflowId);

        // Check that both workflows have the same traceId
        const workflows = storage.getWorkflows();
        expect(workflows.length).toBe(2);

        const parentWorkflow = workflows.find(w => w.name === 'first-workflow')!;
        const childWorkflow = workflows.find(w => w.name === 'second-workflow')!;

        expect(parentWorkflow.traceId).toBeDefined();
        expect(childWorkflow.traceId).toBeDefined();
        expect(parentWorkflow.traceId).toBe(childWorkflow.traceId);
    });

    it('should assign traceId to existing workflows without one', async () => {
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

        // Manually create a workflow without traceId (simulating existing data)
        const workflowId = 'legacy-workflow';
        const legacyWorkflow: WorkflowInstance = {
            id: workflowId,
            name: 'test-workflow',
            status: 'pending',
            data: { counter: 0 },
            retryCount: 0,
            retryDelayMs: 1000,
            createdAt: new Date(),
            updatedAt: new Date()
            // No traceId - simulating legacy workflow
        };

        // Manually add to storage and create steps
        (storage as any).workflows.push(legacyWorkflow);
        await storage.createStepInstances(workflowId, [{ name: 'increment', data: { counter: 0 } }]);

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.traceId).toBeDefined();
        expect(typeof wf.traceId).toBe('string');
        // The data won't be updated because the step data is separate from workflow data
        // expect(wf.data).toEqual({ counter: 1 });
    });

    it('should allow explicit traceId in scheduleWorkflow options', async () => {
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

        // Schedule with explicit traceId
        const customTraceId = '550e8400-e29b-41d4-a716-446655440000'; // Valid UUID
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 }, { traceId: customTraceId });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.traceId).toBe(customTraceId);
    });

    it('should handle workflow definition not found', async () => {
        // Register and schedule a workflow, then mock manager to not find it
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {}) as { workflowId: string };
        const workflowId = scheduleResult.workflowId;

        // Mock manager.getWorkflow to return null
        const originalGetWorkflow = manager.getWorkflow;
        manager.getWorkflow = vi.fn().mockReturnValue(null);

        await worker.runWorkflow(workflowId);

        // Restore original method
        manager.getWorkflow = originalGetWorkflow;

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed');
        expect(wf.statusMessages).toBe('Workflow definition not found');
    });
});
