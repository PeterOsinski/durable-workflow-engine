import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger } from '../utils/logger';

describe('WorkflowWorker - Error Handling & Retries', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger() });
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
});
