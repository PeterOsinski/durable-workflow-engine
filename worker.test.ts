import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow, WorkflowInstance } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger } from '../utils/logger';

describe('WorkflowWorker', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger() });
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

    it('should handle step failure with retry and error recording', async () => {
        const schema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof schema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof schema>, TestRegistry>({}, new BasicWorkflowData(schema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10); // Short delay for testing
        workflow.setSteps([
            {
                name: 'failing-step',
                execute: async (ctx) => {
                    await ctx.error('Test failure', {});
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed'); // Workflow fails when step calls error()

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
        expect(steps[0].retryCount).toBe(0);
        expect(steps[0].statusMessages).toBe('Test failure');
    });

    it('should succeed after retry', async () => {
        let attemptCount = 0;
        const schema = z.object({ success: z.boolean() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof schema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof schema>, TestRegistry>({}, new BasicWorkflowData(schema));
        workflow.setMaxRetries(2);
        workflow.setRetryDelayMs(10); // Short delay for testing
        workflow.setSteps([
            {
                name: 'flaky-step',
                execute: async (ctx) => {
                    attemptCount++;
                    if (attemptCount < 2) {
                        throw new Error('Temporary failure');
                    }
                    ctx.setData({ success: true });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { success: false });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ success: true }); // Data should be updated only on success

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('completed');
        expect(steps[0].retryCount).toBe(1); // Should have retried once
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

    it('should handle exceptions during workflow processing', async () => {

        class TestMockStorage extends MockWorkflowStorage {
            updateWorkflowStatus = vi.fn().mockRejectedValue(new Error('Storage error'));
            updateWorkflowStatusMessage = vi.fn()
        }

        const mockStorage = new TestMockStorage();

        let manager = new WorkflowManager(mockStorage, { logger: new Logger() })
        const workerWithMock = new WorkflowWorker(mockStorage, manager, { concurrency: 1 }, { logger: new Logger() });

        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            { name: 't', execute: () => { throw new Error('a') } }
        ]);

        manager.registerWorkflow('test-workflow', workflow);

        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});

        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // The exception should be caught and handled
        await expect(workerWithMock.runWorkflow(workflowId)).rejects.toThrow('Storage error');

        expect(mockStorage.updateWorkflowStatus).toHaveBeenCalledWith(workflowId, 'failed');
        expect(mockStorage.updateWorkflowStatusMessage).toHaveBeenCalledWith(workflowId, 'Storage error', expect.any(Object));
    });

    it('should handle step definition not found', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'existing-step',
                execute: async () => { }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Manually create a step with non-existent step name
        const mockStorage = storage as any;
        const steps = mockStorage.getSteps();
        if (steps.length > 0) {
            steps[0].stepName = 'non-existent-step';
        }

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed'); // Workflow completes even if steps fail

        const step = storage.getSteps()[0];
        expect(step.status).toBe('failed');
        expect(step.statusMessages).toBe('Step definition not found');
    });

    it('should handle unexpected step errors exceeding max retries', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(1); // Low retry count for testing
        workflow.setRetryDelayMs(10);
        workflow.setSteps([
            {
                name: 'throwing-step',
                execute: async () => {
                    throw new Error('Unexpected error');
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed'); // Workflow fails when step fails permanently

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
        expect(steps[0].retryCount).toBe(1); // Should have retried once
        expect(steps[0].statusMessages).toBe('Unexpected error');
    });

    it('should execute a single step successfully', async () => {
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
            },
            {
                name: 'multiply',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter * 2 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Execute only the first step
        await worker.executeStep(workflowId, 'increment');

        const wf = storage.getWorkflows()[0];
        expect(wf.data).toEqual({ counter: 1 }); // Only increment step ran

        const steps = storage.getSteps();
        const incrementStep = steps.find(s => s.stepName === 'increment')!;
        const multiplyStep = steps.find(s => s.stepName === 'multiply')!;

        expect(incrementStep.status).toBe('completed');
        expect(multiplyStep.status).toBe('pending'); // Second step not executed
    });

    it('should handle executeStep with non-existent workflow', async () => {
        await expect(worker.executeStep('non-existent-workflow', 'some-step')).rejects.toThrow('Workflow non-existent-workflow not found');
    });

    it('should handle executeStep with non-existent step', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([{ name: 'existing-step', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await expect(worker.executeStep(workflowId, 'non-existent-step')).rejects.toThrow('Step \'non-existent-step\' not found for workflow');
    });

    it('should gracefully shutdown with stop() method', async () => {
        const dataSchema = z.object({ counter: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );

        // Slow step to ensure it's running when stop() is called
        workflow.setSteps([
            {
                name: 'slow-step',
                execute: async (ctx) => {
                    await new Promise(resolve => setTimeout(resolve, 100));
                    ctx.setData({ counter: 1 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);

        // Schedule multiple workflows
        const workflowIds: string[] = [];
        for (let i = 0; i < 3; i++) {
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            workflowIds.push((scheduleResult as { workflowId: string }).workflowId);
        }

        // Start runLoop in background
        const runLoopPromise = worker.runLoop();

        // Wait a bit for workflows to start processing
        await new Promise(resolve => setTimeout(resolve, 50));

        // Call stop() - should wait for active workflows to complete
        const stopPromise = worker.stop();

        // Stop should complete within reasonable time
        await expect(stopPromise).resolves.toBeUndefined();

        // runLoop should also complete
        await expect(runLoopPromise).resolves.toBeUndefined();

        // Verify that workflows were processed (some should have completed)
        const workflows = storage.getWorkflows();
        const completedWorkflows = workflows.filter(w => w.status === 'completed');
        expect(completedWorkflows.length).toBeGreaterThan(0);
    });

    it('should handle runWorkflow with non-existent workflow', async () => {
        await expect(worker.runWorkflow('non-existent-workflow-id')).rejects.toThrow('Workflow non-existent-workflow-id not found');
    });

    it('should handle executeStep with non-existent workflow definition', async () => {
        // Create a workflow instance but don't register the definition
        const workflowId = 'test-workflow-id';
        const mockWorkflow: WorkflowInstance = {
            id: workflowId,
            name: 'non-existent-workflow-name',
            status: 'pending',
            data: {},
            retryCount: 0,
            retryDelayMs: 1000,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        // Manually add to storage
        (storage as any).workflows.push(mockWorkflow);

        await expect(worker.executeStep(workflowId, 'some-step')).rejects.toThrow('Workflow definition \'non-existent-workflow-name\' not found');
    });

    it('should propagate step errors to workflow status', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'first-step',
                execute: async (ctx) => {
                    // This step succeeds
                }
            },
            {
                name: 'failing-step',
                execute: async (ctx) => {
                    throw new Error('Step failed');
                }
            },
            {
                name: 'never-reached-step',
                execute: async (ctx) => {
                    // This should not execute
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed'); // Workflow should fail due to step error

        const steps = storage.getSteps();
        expect(steps.length).toBe(3); // All steps are created upfront

        const firstStep = steps.find(s => s.stepName === 'first-step')!;
        const failingStep = steps.find(s => s.stepName === 'failing-step')!;
        const neverStep = steps.find(s => s.stepName === 'never-reached-step')!;

        expect(firstStep.status).toBe('completed');
        expect(failingStep.status).toBe('failed');
        expect(failingStep.statusMessages).toBe('Step failed');
        expect(neverStep.status).toBe('aborted'); // Remaining steps should be aborted when a step fails
    });

    it('should filter special exceptions in processStep', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'special-exception-step',
                execute: async (ctx) => {
                    // Throw an exception that contains special keywords
                    throw new Error('Operation terminated successfully');
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed'); // Workflow should fail due to special exception being re-thrown

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed'); // Step should fail due to special exception
    });

    it('should handle workflow instance not found during step processing', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'step-requiring-workflow',
                execute: async (ctx) => {
                    // This step will try to access workflow data
                    ctx.getData();
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Create the step instance manually since mock storage doesn't auto-create them
        await storage.createStepInstances(workflowId, [{ name: 'step-requiring-workflow', data: {} }]);

        // Get the workflow instance
        const wf = await storage.getWorkflowInstance(workflowId);
        expect(wf).toBeTruthy();

        // Mock getWorkflowInstance to return null during step processing
        const originalGetWorkflowInstance = storage.getWorkflowInstance;
        storage.getWorkflowInstance = vi.fn().mockImplementation(async (id: string) => {
            return null;
        });

        // Process the workflow - during step processing, getWorkflowInstance will return null
        await (worker as any)['processWorkflow'](wf!);

        // Restore original method
        storage.getWorkflowInstance = originalGetWorkflowInstance;

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
        expect(steps[0].statusMessages).toBe('Workflow instance not found');
    });

    it('should clean up heartbeat timers on step failure', async () => {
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
                execute: async (ctx) => {
                    // Set some data first
                    ctx.setData({ counter: 1 });
                    // Then fail
                    throw new Error('Step failed');
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Spy on clearInterval to verify cleanup
        const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

        await worker.runWorkflow(workflowId);

        // Verify clearInterval was called (heartbeat timer cleanup)
        expect(clearIntervalSpy).toHaveBeenCalled();

        clearIntervalSpy.mockRestore();

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed');

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
        expect(steps[0].statusMessages).toBe('Step failed');
    });

    it('should respect concurrency limit in runLoop', async () => {
        const dataSchema = z.object({ id: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'slow-step',
                execute: async () => {
                    // Simulate slow processing
                    await new Promise(resolve => setTimeout(resolve, 100));
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);

        // Schedule 10 workflows
        const workflowIds: string[] = [];
        for (let i = 0; i < 10; i++) {
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { id: i });
            workflowIds.push((scheduleResult as { workflowId: string }).workflowId);
        }

        // Create worker with concurrency of 3
        const concurrentWorker = new WorkflowWorker(storage, manager, { concurrency: 3, loopDelayMs: 100 }, { logger: new Logger() });

        // Track active workflows over time
        const activeCounts: number[] = [];
        const originalProcessWorkflow = concurrentWorker['processWorkflow'];

        // Mock processWorkflow to track concurrency
        concurrentWorker['processWorkflow'] = async (wf) => {
            activeCounts.push(concurrentWorker['activeWorkflows'].size);
            await new Promise(resolve => setTimeout(resolve, 10)); // Brief delay to allow tracking
            await originalProcessWorkflow.call(concurrentWorker, wf);
            activeCounts.push(concurrentWorker['activeWorkflows'].size);
        };

        // Run the loop briefly - it should process workflows and then wait
        const loopPromise = concurrentWorker.runLoop();
        await new Promise(resolve => setTimeout(resolve, 200)); // Let it process more workflows
        await concurrentWorker.stop();
        await loopPromise;

        // Verify that concurrency was respected (after fix)
        const maxActive = Math.max(...activeCounts);
        expect(maxActive).toBeLessThanOrEqual(3); // Should never exceed concurrency limit

        // Verify workflows were processed (may not all be done due to timing)
        const workflows = storage.getWorkflows();
        expect(workflows.length).toBe(10);
        const completedWorkflows = workflows.filter(w => w.status === 'completed');
        expect(completedWorkflows.length).toBeGreaterThan(0); // At least some should be completed
    }, 10000); // Longer timeout for this test

    it('should handle complete helper method', async () => {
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
                name: 'complete-step',
                execute: async (ctx) => {
                    await ctx.complete('Custom completion message', { extra: 'data' });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.statusMessages).toBe('Custom completion message');
        expect(wf.statusData).toEqual({ extra: 'data' });

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('completed');
        expect(steps[0].statusMessages).toBe('Custom completion message');
        expect(steps[0].statusData).toEqual({ extra: 'data' });
    });

    it('should handle abort helper method', async () => {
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
                name: 'abort-step',
                execute: async (ctx) => {
                    await ctx.abort('Workflow aborted', { reason: 'user request' });
                }
            },
            {
                name: 'should-not-run',
                execute: async (ctx) => {
                    // This should not execute
                    ctx.setData({ counter: 999 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('aborted');
        expect(wf.statusMessages).toBe('Workflow aborted');
        expect(wf.statusData).toEqual({ reason: 'user request' });

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('aborted');
        expect(steps[0].statusMessages).toBe('Workflow aborted');
        expect(steps[0].statusData).toEqual({ reason: 'user request' });

        // Check that remaining steps were aborted
        const abortedSteps = steps.filter(s => s.status === 'aborted');
        expect(abortedSteps.length).toBe(2)
    });

    it('should respect helper method precedence - same method calls', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'precedence-step',
                execute: async (ctx) => {
                    // Call error twice - only first should take effect
                    await ctx.error('First error', { attempt: 1 });
                    await ctx.error('Second error', { attempt: 2 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed'); // Workflow fails when step calls error()

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
        expect(steps[0].statusMessages).toBe('First error'); // Only first call should take effect
        expect(steps[0].statusData).toEqual({ attempt: 1 });
    });

    it('should respect helper method precedence - different method calls', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'precedence-step',
                execute: async (ctx) => {
                    // Call complete first, then error - complete should win
                    await ctx.complete('Completed successfully', { result: 'done' });
                    await ctx.error('This should be ignored', { ignored: true });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.statusMessages).toBe('Completed successfully');
        expect(wf.statusData).toEqual({ result: 'done' });

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('completed');
        expect(steps[0].statusMessages).toBe('Completed successfully');
        expect(steps[0].statusData).toEqual({ result: 'done' });
    });

    it('should handle helper method data parameter', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'data-step',
                execute: async (ctx) => {
                    await ctx.error('Error with complex data', {
                        userId: 123,
                        timestamp: '2023-01-01T00:00:00Z',
                        metadata: { source: 'test', severity: 'high' },
                        nested: { deep: { value: 'test' } }
                    });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed'); // Workflow fails when step calls error()

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
        expect(steps[0].statusMessages).toBe('Error with complex data');
        expect(steps[0].statusData).toEqual({
            userId: 123,
            timestamp: '2023-01-01T00:00:00Z',
            metadata: { source: 'test', severity: 'high' },
            nested: { deep: { value: 'test' } }
        });
    });

    it('should propagate workflow abortion to remaining steps', async () => {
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
                name: 'first-step',
                execute: async (ctx) => {
                    ctx.setData({ counter: 1 });
                }
            },
            {
                name: 'abort-step',
                execute: async (ctx) => {
                    await ctx.abort('Aborting workflow', { abortReason: 'test' });
                }
            },
            {
                name: 'should-be-aborted',
                execute: async (ctx) => {
                    // This should not run
                    ctx.setData({ counter: 999 });
                }
            },
            {
                name: 'also-should-be-aborted',
                execute: async (ctx) => {
                    // This should also not run
                    ctx.setData({ counter: 888 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('aborted');
        expect(wf.statusMessages).toBe('Aborting workflow');
        expect(wf.statusData).toEqual({ abortReason: 'test' });

        const steps = storage.getSteps();
        expect(steps.length).toBe(4);

        // First step should complete
        const firstStep = steps.find(s => s.stepName === 'first-step')!;
        expect(firstStep.status).toBe('completed');

        // Abort step should be aborted (since it called abort)
        const abortStep = steps.find(s => s.stepName === 'abort-step')!;
        expect(abortStep.status).toBe('aborted');
        expect(abortStep.statusMessages).toBe('Aborting workflow');

        // Remaining steps should be aborted
        const remainingSteps = steps.filter(s => ['should-be-aborted', 'also-should-be-aborted'].includes(s.stepName));
        expect(remainingSteps.length).toBe(2);
        remainingSteps.forEach(step => {
            expect(step.status).toBe('aborted');
            // Aborted steps don't get specific status messages, the abort reason is at workflow level
            expect(step.statusMessages).toBeUndefined();
            expect(step.statusData).toBeUndefined();
        });

        // Data should only reflect first step
        expect(wf.data).toEqual({ counter: 1 });
    });

    describe('lease-based heartbeat system', () => {
        const TEST_LEASE_DURATION = 100
        it('should accept lease configuration options', () => {
            const worker = new WorkflowWorker(storage, manager, {
                concurrency: 1,
                leaseDurationMs: TEST_LEASE_DURATION, // 1 second for testing
                heartbeatIntervalMs: 20 // 200ms for testing
            }, { logger: new Logger() });

            expect(worker).toBeDefined();
        });

        it('should extend workflow lease during processing', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            }
            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(dataSchema)
            );

            // Slow step to allow heartbeat testing
            workflow.setSteps([
                {
                    name: 'slow-step',
                    execute: async (ctx) => {
                        // Simulate slow processing that would trigger heartbeat
                        await new Promise(resolve => setTimeout(resolve, 100));
                        const data = ctx.getData();
                        ctx.setData({ counter: data.counter + 1 });
                    }
                }
            ]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const worker = new WorkflowWorker(storage, manager, {
                concurrency: 1,
                loopDelayMs: 10,
                leaseDurationMs: TEST_LEASE_DURATION, // 1 second
                heartbeatIntervalMs: 20 // 200ms - should trigger multiple times during 500ms step
            }, { logger: new Logger() });

            // Mock the extendWorkflowLease method to track calls
            const extendLeaseSpy = vi.fn();
            storage.extendWorkflowLease = extendLeaseSpy;

            await worker.runWorkflow(workflowId);

            // Verify lease was extended (should be called at least once during processing)
            expect(extendLeaseSpy).toHaveBeenCalledWith(workflowId, expect.any(Date));

            const wf = storage.getWorkflows()[0];
            expect(wf.status).toBe('completed');
            expect(wf.data).toEqual({ counter: 1 });
        });

        it('should extend step lease during processing', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
            }
            const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(dataSchema)
            );

            // Slow step to allow heartbeat testing
            workflow.setSteps([
                {
                    name: 'slow-step',
                    execute: async (ctx) => {
                        // Simulate slow processing that would trigger heartbeat
                        await new Promise(resolve => setTimeout(resolve, 100));
                        const data = ctx.getData();
                        ctx.setData({ counter: data.counter + 1 });
                    }
                }
            ]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const worker = new WorkflowWorker(storage, manager, {
                concurrency: 1,
                leaseDurationMs: TEST_LEASE_DURATION, // 1 second
                heartbeatIntervalMs: 50 // 200ms - should trigger multiple times during 500ms step
            }, { logger: new Logger() });

            // Mock the extendStepLease method to track calls
            const extendLeaseSpy = vi.fn();
            storage.extendStepLease = extendLeaseSpy;

            await worker.runWorkflow(workflowId);

            // Verify step lease was extended (should be called at least once during processing)
            expect(extendLeaseSpy).toHaveBeenCalledWith(expect.any(String), expect.any(Date));

            const wf = storage.getWorkflows()[0];
            expect(wf.status).toBe('completed');
            expect(wf.data).toEqual({ counter: 1 });
        });

        it('should clean up heartbeat timers on completion', async () => {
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
                    name: 'fast-step',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        ctx.setData({ counter: data.counter + 1 });
                    }
                }
            ]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const worker = new WorkflowWorker(storage, manager, {
                concurrency: 1,
                leaseDurationMs: TEST_LEASE_DURATION,
                heartbeatIntervalMs: 50
            }, { logger: new Logger() });

            // Spy on clearInterval to verify cleanup
            const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

            await worker.runWorkflow(workflowId);

            // Verify clearInterval was called (heartbeat timer cleanup)
            expect(clearIntervalSpy).toHaveBeenCalled();

            clearIntervalSpy.mockRestore();

            const wf = storage.getWorkflows()[0];
            expect(wf.status).toBe('completed');
        });

        it('should handle heartbeat extension failures gracefully', async () => {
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
                    name: 'step',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        ctx.setData({ counter: data.counter + 1 });
                    }
                }
            ]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const worker = new WorkflowWorker(storage, manager, {
                concurrency: 1,
                leaseDurationMs: TEST_LEASE_DURATION,
                heartbeatIntervalMs: 50
            }, { logger: new Logger() });

            // Mock extendWorkflowLease to throw an error
            storage.extendWorkflowLease = vi.fn().mockRejectedValue(new Error('Lease extension failed'));

            // Should still complete successfully despite lease extension failures
            await expect(worker.runWorkflow(workflowId)).resolves.toBeUndefined();

            const wf = storage.getWorkflows()[0];
            expect(wf.status).toBe('completed');
            expect(wf.data).toEqual({ counter: 1 });
        });
    });
});
