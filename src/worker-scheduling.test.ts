import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow, WorkflowInstance } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - Scheduling & Trace IDs', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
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

        const typedManager = new WorkflowManager<TestRegistry>(storage, { logger: new MemoryLogger() });
        const typedWorker = new WorkflowWorker(storage, typedManager, { concurrency: 1 }, { logger: new MemoryLogger() });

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

        const typedManager = new WorkflowManager<TestRegistry>(storage, { logger: new MemoryLogger() });
        const typedWorker = new WorkflowWorker(storage, typedManager, { concurrency: 1 }, { logger: new MemoryLogger() });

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

    it('should inherit priority from parent workflow for child workflows', async () => {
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
                execute: async (ctx) => { }
            }
        ]);

        type TestRegistry = {
            'first-workflow': Workflow<{}, z.infer<typeof dataSchema1>>;
            'second-workflow': Workflow<{}, z.infer<typeof dataSchema2>>;
        };

        const typedManager = new WorkflowManager<TestRegistry>(storage, { logger: new MemoryLogger() });
        const typedWorker = new WorkflowWorker(storage, typedManager, { concurrency: 1 }, { logger: new MemoryLogger() });

        typedManager.registerWorkflow('first-workflow', workflow1);
        typedManager.registerWorkflow('second-workflow', workflow2);

        const scheduleResult = await typedManager.scheduleWorkflow('first-workflow', { value: 42 }, { priority: 9 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await typedWorker.runWorkflow(workflowId);

        const workflows = storage.getWorkflows();
        const parentWorkflow = workflows.find(w => w.name === 'first-workflow')!;
        const childWorkflow = workflows.find(w => w.name === 'second-workflow')!;

        expect(parentWorkflow.priority).toBe(9);
        expect(childWorkflow.priority).toBe(9);
    });

    it('should let child workflow override inherited priority', async () => {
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
                    await ctx.scheduleWorkflow('second-workflow', { result: 'scheduled' }, { priority: 2 });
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
                execute: async (ctx) => { }
            }
        ]);

        type TestRegistry = {
            'first-workflow': Workflow<{}, z.infer<typeof dataSchema1>>;
            'second-workflow': Workflow<{}, z.infer<typeof dataSchema2>>;
        };

        const typedManager = new WorkflowManager<TestRegistry>(storage, { logger: new MemoryLogger() });
        const typedWorker = new WorkflowWorker(storage, typedManager, { concurrency: 1 }, { logger: new MemoryLogger() });

        typedManager.registerWorkflow('first-workflow', workflow1);
        typedManager.registerWorkflow('second-workflow', workflow2);

        const scheduleResult = await typedManager.scheduleWorkflow('first-workflow', { value: 42 }, { priority: 9 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await typedWorker.runWorkflow(workflowId);

        const workflows = storage.getWorkflows();
        const parentWorkflow = workflows.find(w => w.name === 'first-workflow')!;
        const childWorkflow = workflows.find(w => w.name === 'second-workflow')!;

        expect(parentWorkflow.priority).toBe(9);
        expect(childWorkflow.priority).toBe(2);
    });

    it('should assign traceId when scheduling workflow through manager', async () => {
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

        // Schedule workflow through manager without providing traceId
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Verify workflow was created in storage WITH traceId assigned by manager
        const scheduledWorkflow = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(scheduledWorkflow).toBeDefined();
        expect(scheduledWorkflow.traceId).toBeDefined(); // Manager assigns traceId
        expect(typeof scheduledWorkflow.traceId).toBe('string');
        expect(scheduledWorkflow.traceId!.length).toBeGreaterThan(0);

        const managerAssignedTraceId = scheduledWorkflow.traceId;

        // Run workflow through worker (should not reassign traceId since it already exists)
        await worker.runWorkflow(workflowId);

        // Verify traceId was preserved and workflow completed
        const completedWorkflow = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(completedWorkflow.status).toBe('completed');
        expect(completedWorkflow.traceId).toBe(managerAssignedTraceId); // Same traceId as assigned by manager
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
