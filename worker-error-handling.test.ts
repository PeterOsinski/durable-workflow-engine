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
        const mockHttpClient = { request: vi.fn() };
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger(), httpClient: mockHttpClient });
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

        // Run workflow - step will fail and workflow will be suspended for retry
        await worker.runWorkflow(workflowId);

        // Check that workflow is suspended
        const wfAfterSuspension = storage.getWorkflows()[0];
        expect(wfAfterSuspension.status).toBe('retry');

        // Wait for retry delay, then run worker again to process the retry
        await new Promise(resolve => setTimeout(resolve, 50));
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
            updateWorkflowStatus = vi.fn().mockImplementation(async (workflowId: string, status: string) => {
                // Only throw for 'failed' status updates, allow 'running' status to be set
                if (status === 'failed') {
                    throw new Error('Storage error');
                }
                // Call the original implementation for other statuses
                return super.updateWorkflowStatus(workflowId, status as any);
            });
            updateWorkflowStatusMessage = vi.fn()
        }

        const mockStorage = new TestMockStorage();

        let manager = new WorkflowManager(mockStorage, { logger: new Logger() })
        const workerWithMock = new WorkflowWorker(mockStorage, manager, { concurrency: 1 }, { logger: new Logger(), httpClient: { request: vi.fn() } });

        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(0); // Fail immediately without retries
        workflow.setSteps([
            { name: 't', execute: () => { throw new Error('a') } }
        ]);

        manager.registerWorkflow('test-workflow', workflow);

        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});

        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // The exception should be caught and handled
        await expect(workerWithMock.runWorkflow(workflowId)).rejects.toThrow('Storage error');

        expect(mockStorage.updateWorkflowStatus).toHaveBeenCalledWith(workflowId, 'running');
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

        // Run workflow - step will fail and workflow will be suspended for retry
        await worker.runWorkflow(workflowId);

        // Check that workflow is suspended
        const wfAfterSuspension = storage.getWorkflows()[0];
        expect(wfAfterSuspension.status).toBe('retry');

        // Wait for retry delay, then run worker again - step will fail permanently
        await new Promise(resolve => setTimeout(resolve, 50));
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
        workflow.setMaxRetries(0); // Fail immediately without retries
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

        workflow.setMaxRetries(0); // Fail immediately without retries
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

    it('should suspend workflow immediately when step enters retry, preventing out-of-order execution', async () => {
        let stepAExecutionCount = 0;
        let stepBExecutionCount = 0;
        let stepCExecutionCount = 0;

        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(1);
        workflow.setRetryDelayMs(50); // Short delay for testing

        workflow.setSteps([
            {
                name: 'step-a',
                execute: async (ctx) => {
                    stepAExecutionCount++;
                    // This step always succeeds
                }
            },
            {
                name: 'step-b',
                execute: async (ctx) => {
                    stepBExecutionCount++;
                    if (stepBExecutionCount === 1) {
                        // Fail on first attempt
                        throw new Error('Step B failed - will retry');
                    }
                    // Succeed on retry
                }
            },
            {
                name: 'step-c',
                execute: async (ctx) => {
                    stepCExecutionCount++;
                    // This step should NOT execute until step B succeeds
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Run workflow - it should process step A, fail step B, suspend workflow, then resume and complete
        await worker.runWorkflow(workflowId);

        // Wait for retry to complete and workflow to be resumed
        await new Promise(resolve => setTimeout(resolve, 200));

        // Run worker again to process the resumed workflow
        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');

        const steps = storage.getSteps();
        expect(steps.length).toBe(3);

        const stepA = steps.find(s => s.stepName === 'step-a')!;
        const stepB = steps.find(s => s.stepName === 'step-b')!;
        const stepC = steps.find(s => s.stepName === 'step-c')!;

        // Verify execution counts
        expect(stepAExecutionCount).toBe(1);
        expect(stepBExecutionCount).toBe(2); // Failed once, succeeded on retry
        expect(stepCExecutionCount).toBe(1); // Executed only after step B succeeded

        // Verify step statuses
        expect(stepA.status).toBe('completed');
        expect(stepB.status).toBe('completed');
        expect(stepC.status).toBe('completed');

        // Verify step B was retried
        expect(stepB.retryCount).toBe(1);
    });

    it('should not execute subsequent steps while workflow is suspended for retry', async () => {
        let stepBExecutionCount = 0;
        let stepCExecutionCount = 0;

        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setMaxRetries(1);
        workflow.setRetryDelayMs(100); // Longer delay to ensure test timing

        workflow.setSteps([
            {
                name: 'step-b',
                execute: async (ctx) => {
                    stepBExecutionCount++;
                    if (stepBExecutionCount === 1) {
                        throw new Error('Step B failed - workflow should suspend');
                    }
                }
            },
            {
                name: 'step-c',
                execute: async (ctx) => {
                    stepCExecutionCount++;
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Start workflow processing - step B will fail and suspend workflow
        await worker.runWorkflow(workflowId);

        // At this point, step B should have failed and workflow should be suspended
        const wfAfterFailure = storage.getWorkflows()[0];
        expect(wfAfterFailure.status).toBe('retry'); // Workflow should be suspended
        expect(wfAfterFailure.executeAfter).toBeDefined(); // Should have retry time set

        // Step C should not have executed yet
        expect(stepCExecutionCount).toBe(0);

        // Manually check that step C is still pending (not pulled)
        const stepsAfterFailure = storage.getSteps();
        const stepC = stepsAfterFailure.find(s => s.stepName === 'step-c')!;
        expect(stepC.status).toBe('pending'); // Should still be pending

        // Wait for retry time to pass, then run worker again - step B will retry and succeed
        await new Promise(resolve => setTimeout(resolve, 150));
        await worker.runWorkflow(workflowId);

        const wfAfterCompletion = storage.getWorkflows()[0];
        expect(wfAfterCompletion.status).toBe('completed');

        // Now step C should have executed
        expect(stepCExecutionCount).toBe(1);

        const stepsAfterCompletion = storage.getSteps();
        const stepCAfterCompletion = stepsAfterCompletion.find(s => s.stepName === 'step-c')!;
        expect(stepCAfterCompletion.status).toBe('completed');
    });
});
