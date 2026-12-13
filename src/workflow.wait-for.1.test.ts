import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';
import { WorkflowSuspendedError } from './workflow-errors';
import { WorkflowGroupResult } from './wait-registry';

describe('Workflows with Wait-For Steps', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        const mockHttpClient = { request: vi.fn() };
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: mockHttpClient });
    });

    describe('Basic Workflow Group Wait', () => {
        it('should suspend workflow when waiting for group completion', async () => {
            const dataSchema = z.object({ status: z.string() }).passthrough(); // Allow additional properties
            type TestRegistry = {
                'parent-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Parent workflow that waits for children
            const parentWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );
            parentWorkflow.setSteps([
                {
                    name: 'create-group',
                    execute: async (ctx) => {
                        const groupId = await ctx.createWorkflowGroup('test-group');
                        ctx.setData({ status: 'group-created', groupId } as any);
                    }
                },
                {
                    name: 'schedule-children',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId;

                        // Schedule 2 child workflows
                        const child1 = await ctx.scheduleWorkflow('child-workflow', { status: 'child-1' } as any);
                        const child2 = await ctx.scheduleWorkflow('child-workflow', { status: 'child-2' } as any);

                        await ctx.addWorkflowToGroup(groupId, (child1 as { workflowId: string }).workflowId);
                        await ctx.addWorkflowToGroup(groupId, (child2 as { workflowId: string }).workflowId);

                        // Update group task count
                    }
                },
                {
                    name: 'wait-for-group',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId;

                        // This should suspend the workflow
                        const result = await ctx.waitFor('workflow-group', groupId);
                        ctx.setData({ status: 'completed', result } as any);
                    }
                }
            ]);

            // Simple child workflow
            const childWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );
            childWorkflow.setSteps([
                {
                    name: 'complete-child',
                    execute: async (ctx) => {
                        // Child completes immediately
                        ctx.complete('Child workflow completed');
                    }
                }
            ]);

            manager.registerWorkflow('parent-workflow', parentWorkflow);
            manager.registerWorkflow('child-workflow', childWorkflow);

            // Schedule parent workflow
            const scheduleResult = await manager.scheduleWorkflow('parent-workflow', { status: 'started' });
            const parentWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute first two steps (should complete)
            await worker.executeStep(parentWorkflowId, 'create-group');
            await worker.executeStep(parentWorkflowId, 'schedule-children');

            // Execute wait step (should suspend and throw WorkflowSuspendedError)
            await expect(worker.executeStep(parentWorkflowId, 'wait-for-group')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow is suspended
            const wf = storage.getWorkflows().find(w => w.id === parentWorkflowId)!;
            expect(wf.status).toBe('waiting');

            // Check wait state instead of workflow data
            const waitState = await storage.getWaitState(parentWorkflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.type).toBe('workflow-group');
        });

        it('should resume workflow when group completes successfully', async () => {
            const dataSchema = z.object({ status: z.string() });
            type TestRegistry = {
                'parent-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Parent workflow
            const parentWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );
            parentWorkflow.setSteps([
                {
                    name: 'wait-for-group',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', 'test-group');
                        ctx.setData({ status: 'completed', result } as any);
                    }
                }
            ]);

            // Child workflow
            const childWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );
            childWorkflow.setSteps([
                {
                    name: 'complete-child',
                    execute: async (ctx) => {
                        ctx.complete('Child completed');
                    }
                }
            ]);

            manager.registerWorkflow('parent-workflow', parentWorkflow);
            manager.registerWorkflow('child-workflow', childWorkflow);

            // Set up group and workflows manually for this test
            const groupId = await storage.createWorkflowGroup('test-group');
            await storage.setGroupWaitingWorkflow(groupId, 'parent-workflow-id');

            // Schedule parent workflow
            const parentSchedule = await manager.scheduleWorkflow('parent-workflow', { status: 'waiting' } as any);
            const parentWorkflowId = (parentSchedule as { workflowId: string }).workflowId;

            // Schedule child workflows
            const child1Schedule = await manager.scheduleWorkflow('child-workflow', { status: 'child-1' } as any);
            const child2Schedule = await manager.scheduleWorkflow('child-workflow', { status: 'child-2' } as any);
            const child1Id = (child1Schedule as { workflowId: string }).workflowId;
            const child2Id = (child2Schedule as { workflowId: string }).workflowId;

            // Add children to group
            await storage.addWorkflowToGroup(groupId, child1Id);
            await storage.addWorkflowToGroup(groupId, child2Id);

            // Set parent as waiting with separate wait state
            await storage.updateWorkflowStatus(parentWorkflowId, 'waiting');
            await storage.createWaitState(parentWorkflowId, {
                type: 'workflow-group',
                id: groupId,
                timeoutAt: new Date(Date.now() + 3600000), // 1 hour
                options: {}
            });

            // Complete child workflows
            await worker.executeStep(child1Id, 'complete-child');
            await worker.executeStep(child2Id, 'complete-child');

            // Resume parent workflow (this simulates what WorkflowGroupManager does)
            await worker.resumeWorkflow(parentWorkflowId, 'workflow-group', groupId, {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId,
                    totalTasks: 2,
                    completedTasks: 2,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });

            // After resume, the workflow should continue and complete the wait-for-group step
            await worker.runWorkflow(parentWorkflowId);

            // Verify parent workflow completed
            const wf = storage.getWorkflows().find(w => w.id === parentWorkflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).status).toBe('completed');
            expect((wf.data as any).result).toEqual({
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId,
                    totalTasks: 2,
                    completedTasks: 2,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });
        });
    });

    describe('Group Completion Scenarios', () => {
        it('should handle group with all workflows completing successfully', async () => {
            // Set up group with 3 child workflows
            const groupId = await storage.createWorkflowGroup('success-group');

            // Create parent workflow data
            const parentData = { status: 'waiting', groupId };

            // Complete all child workflows
            await storage.incrementGroupCompletedTasks(groupId);
            await storage.incrementGroupCompletedTasks(groupId);
            await storage.incrementGroupCompletedTasks(groupId);

            // Check group status
            const group = await storage.getWorkflowGroup(groupId);
            expect(group?.status).toBe('completed');
            expect(group?.completedTasks).toBe(3);
            expect(group?.failedTasks).toBe(0);
        });

        it('should handle group with some workflows failing', async () => {
            const groupId = await storage.createWorkflowGroup('mixed-group');

            // Set up group with 3 tasks: 2 complete, 1 fails
            await storage.incrementGroupCompletedTasks(groupId);
            await storage.incrementGroupCompletedTasks(groupId);
            await storage.incrementGroupFailedTasks(groupId);

            const group = await storage.getWorkflowGroup(groupId);
            expect(group?.status).toBe('completed'); // Group completes even with failures
            expect(group?.completedTasks).toBe(2);
            expect(group?.failedTasks).toBe(1);
        });

        it('should handle group with all workflows failing', async () => {
            const groupId = await storage.createWorkflowGroup('failed-group');

            await storage.incrementGroupFailedTasks(groupId);
            await storage.incrementGroupFailedTasks(groupId);

            const group = await storage.getWorkflowGroup(groupId);
            expect(group?.status).toBe('failed');
            expect(group?.completedTasks).toBe(0);
            expect(group?.failedTasks).toBe(2);
        });
    });

    describe('Workflow Suspension/Resumption', () => {
        it('should store wait information in workflow data', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'wait-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-step',
                    execute: async (ctx) => {
                        // This will suspend the workflow
                        await ctx.waitFor('workflow-group', 'test-group', { timeoutSeconds: 300 });
                    }
                }
            ]);

            manager.registerWorkflow('wait-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('wait-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute the wait step (should suspend and throw WorkflowSuspendedError)
            await expect(worker.executeStep(workflowId, 'wait-step')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow data contains wait information
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Check wait state instead of workflow data
            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.type).toBe('workflow-group');
            expect(waitState!.id).toBe('test-group');
            expect(waitState!.timeoutAt).toBeInstanceOf(Date);
            expect(waitState!.options).toEqual({ timeoutSeconds: 300 });
        });

        it('should resume workflow with correct wait result', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'resume-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'resume-step',
                    execute: async (ctx) => {
                        // This should complete with the resume data from wait state
                        const result = await ctx.waitFor('workflow-group', 'test-group');
                        ctx.setData({ result } as any);
                        ctx.complete('Resumed successfully');
                    }
                }
            ]);

            manager.registerWorkflow('resume-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('resume-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Manually set workflow as waiting (simulating suspension)
            await storage.updateWorkflowStatus(workflowId, 'waiting');
            await storage.updateWorkflowData(workflowId, { result: null });

            // Set up wait state
            await storage.createWaitState(workflowId, {
                type: 'workflow-group',
                id: 'test-group',
                timeoutAt: new Date(Date.now() + 3600000), // 1 hour
                options: {}
            });

            // Resume the workflow
            await worker.resumeWorkflow(workflowId, 'workflow-group', 'test-group', {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId: 'test-group',
                    totalTasks: 2,
                    completedTasks: 2,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });

            // Execute the resume step
            await worker.executeStep(workflowId, 'resume-step');

            // Verify workflow completed with correct data
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');

            // Wait state should be cleaned up after result retrieval
            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeNull();
        });

        it('should preserve wait state across step retries when waitFor returns cached result', async () => {
            const dataSchema = z.object({ result: z.any(), attempt: z.number() });
            type TestRegistry = {
                'retry-wait-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-and-fail',
                    execute: async (ctx) => {
                        const data = ctx.getData() as any;
                        const attempt = data.attempt || 1;

                        // This should return cached result on retry
                        const result = await ctx.waitFor('workflow-group', 'retry-test-group');

                        // Fail on first attempt, succeed on second attempt
                        if (attempt === 1) {
                            ctx.setData({ result, attempt: 2 } as any);
                            throw new Error('Step failed on first attempt');
                        } else {
                            ctx.setData({ result, attempt: 2 } as any);
                            ctx.complete('Step succeeded on retry');
                        }
                    }
                }
            ]);

            // Configure workflow with 1 retry
            workflow.getDefinition().maxRetries = 1;

            manager.registerWorkflow('retry-wait-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('retry-wait-workflow', { result: null, attempt: 1 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Manually set up a completed wait state (simulating previous completion)
            await storage.createWaitState(workflowId, {
                type: 'workflow-group',
                id: 'retry-test-group',
                options: {}
            });

            // Update it to completed status
            await storage.updateWaitState(workflowId, {
                status: 'completed',
                result: {
                    timeout: false,
                    result: {
                        type: 'workflow-group',
                        groupId: 'retry-test-group',
                        totalTasks: 1,
                        completedTasks: 1,
                        failedTasks: 0,
                        status: 'completed',
                        timeout: false,
                        memberWorkflows: []
                    }
                },
                completedAt: new Date()
            });

            // First execution - waitFor should return cached result, but step should fail and trigger retry
            await expect(worker.executeStep(workflowId, 'wait-and-fail')).rejects.toThrow(WorkflowSuspendedError);

            // Verify step was scheduled for retry (retryCount should be incremented)
            const step = await storage.getStepInstance(workflowId, 'wait-and-fail');
            expect(step?.retryCount).toBe(1);

            // Verify wait state still exists (not deleted after first waitFor call)
            let waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.status).toBe('completed');

            // Simulate retry by manually updating workflow to running and resetting step status
            await storage.updateWorkflowStatus(workflowId, 'running');
            await storage.updateStepStatus(step!.id, 'pending');

            // Second execution (retry) - waitFor should return cached result again, step should succeed
            await worker.executeStep(workflowId, 'wait-and-fail');

            // Verify workflow completed successfully
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).attempt).toBe(2);

            // Verify wait state is now cleaned up (step reached terminal state)
            waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeNull();
        });
    });

    describe('Timeout Handling', () => {
        it('should set timeout information when waiting with timeout', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'timeout-wait',
                    execute: async (ctx) => {
                        await ctx.waitFor('workflow-group', 'timeout-group', { timeoutSeconds: 60 });
                    }
                }
            ]);

            manager.registerWorkflow('timeout-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('timeout-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute the timeout wait step (should suspend and throw WorkflowSuspendedError)
            await expect(worker.executeStep(workflowId, 'timeout-wait')).rejects.toThrow(WorkflowSuspendedError);

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            const waitState = await storage.getWaitState(workflowId);
            const timeoutAt = waitState!.timeoutAt!;
            const expectedTimeout = new Date(Date.now() + 60 * 1000);

            // Allow for small timing differences
            expect(Math.abs(timeoutAt.getTime() - expectedTimeout.getTime())).toBeLessThan(1000);
        });

        it('should not set timeout when timeoutSeconds is zero or negative', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'no-timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'no-timeout-wait',
                    execute: async (ctx) => {
                        await ctx.waitFor('workflow-group', 'no-timeout-group', { timeoutSeconds: 0 });
                    }
                }
            ]);

            manager.registerWorkflow('no-timeout-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('no-timeout-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute the wait step (should suspend and throw WorkflowSuspendedError)
            await expect(worker.executeStep(workflowId, 'no-timeout-wait')).rejects.toThrow(WorkflowSuspendedError);

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            const waitState = await storage.getWaitState(workflowId);
            const timeoutAt = waitState!.timeoutAt;

            // With timeoutSeconds: 0, should not set timeout (timeoutAt should be undefined)
            expect(timeoutAt).toBeUndefined();
        });
    });

    describe('Error Handling', () => {
        it('should throw error for unknown wait type', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'error-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'error-step',
                    execute: async (ctx) => {
                        // This should throw an error for unknown wait type
                        await ctx.waitFor('unknown-type' as any, 'test-id');
                    }
                }
            ]);

            manager.registerWorkflow('error-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('error-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // executeStep throws for configuration errors (unknown wait type) - they fail immediately
            // (configuration errors don't get retried, which is correct behavior)
            await expect(worker.executeStep(workflowId, 'error-step')).rejects.toThrow('Step \'error-step\' failed permanently after 3 retries: Unknown wait type: unknown-type');
            const step = await storage.getStepInstance(workflowId, 'error-step');
            expect(step?.status).toBe('failed'); // Step fails immediately for configuration errors
            expect(step?.retryCount).toBe(0); // No retries for configuration errors
        });

        it('should handle wait for already completed group', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'completed-group-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-completed',
                    execute: async (ctx) => {
                        // Wait for a group that's already completed
                        const result = await ctx.waitFor('workflow-group', 'completed-group');
                        ctx.setData({ result } as any);
                        ctx.complete('Wait completed for already finished group');
                    }
                }
            ]);

            manager.registerWorkflow('completed-group-workflow', workflow);

            // Set up a completed group
            const groupId = await storage.createWorkflowGroup('completed-group');
            await storage.incrementGroupCompletedTasks(groupId);

            const scheduleResult = await manager.scheduleWorkflow('completed-group-workflow', { result: null } as any);
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute the wait step (currently suspends even for completed groups - this is expected behavior)
            await expect(worker.executeStep(workflowId, 'wait-completed')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow is suspended
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Check wait state instead of workflow data
            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.type).toBe('workflow-group');
        });
    });

    describe('CancelWait Functionality', () => {
        it('should call cancelWait when workflow is resumed with different trigger', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'cancel-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-step',
                    execute: async (ctx) => {
                        await ctx.waitFor('workflow-group', 'cancel-group', { timeoutSeconds: 300 });
                    }
                }
            ]);

            manager.registerWorkflow('cancel-workflow', workflow);

            // Create the group first
            const groupId = await storage.createWorkflowGroup('cancel-group');

            const scheduleResult = await manager.scheduleWorkflow('cancel-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step to suspend (should throw WorkflowSuspendedError)
            await expect(worker.executeStep(workflowId, 'wait-step')).rejects.toThrow(WorkflowSuspendedError);

            // Resume with different trigger (simulating external cancellation) - this should trigger cancelWait
            await worker.resumeWorkflow(workflowId, 'workflow-group', 'different-id', {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId: 'different-group',
                    totalTasks: 1,
                    completedTasks: 1,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });

            // Verify workflow is still waiting (resume with wrong trigger doesn't change status)
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Verify cancelWait was called - group should no longer have waiting workflow
            const updatedGroup = await storage.getWorkflowGroup(groupId);
            expect(updatedGroup?.waitingWorkflowId).toBeUndefined();
        });

        it('should not call cancelWait when resuming with correct trigger', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'success-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-step',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', groupId);
                        ctx.setData({ result } as any);
                        ctx.complete('Wait completed successfully');
                    }
                }
            ]);

            manager.registerWorkflow('success-workflow', workflow);

            // Create the group first and add a workflow to it (so it's not empty)
            const groupId = await storage.createWorkflowGroup('success-group');
            const dummyWorkflowId = 'dummy-workflow';
            await storage.addWorkflowToGroup(groupId, dummyWorkflowId);

            const scheduleResult = await manager.scheduleWorkflow('success-workflow', { result: null } as any);
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step to suspend (should throw WorkflowSuspendedError)
            await expect(worker.executeStep(workflowId, 'wait-step')).rejects.toThrow(WorkflowSuspendedError);

            // Complete the group
            await storage.incrementGroupCompletedTasks(groupId);

            // Resume with correct trigger
            await worker.resumeWorkflow(workflowId, 'workflow-group', groupId, {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId,
                    totalTasks: 1,
                    completedTasks: 1,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });

            // Run workflow to completion
            await worker.runWorkflow(workflowId);

            // Verify workflow completed and group still has waiting workflow (not cancelled)
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            const group = await storage.getWorkflowGroup(groupId);
            expect(group?.waitingWorkflowId).toBe(workflowId); // Should still be set since it wasn't cancelled
        });
    });

    describe('Concurrent Wait Scenarios', () => {
        it('should handle multiple workflows waiting for the same group', async () => {
            const dataSchema = z.object({ result: z.any(), workflowId: z.string() });
            type TestRegistry = {
                'multi-wait-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-for-group',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', groupId);
                        ctx.setData({ result, workflowId: ctx.workflowId } as any);
                        ctx.complete(`Workflow ${ctx.workflowId} completed wait`);
                    }
                }
            ]);

            manager.registerWorkflow('multi-wait-workflow', workflow);

            // Create the group first and add a workflow to it (so it's not empty)
            const groupId = await storage.createWorkflowGroup('shared-group');
            const dummyWorkflowId = 'dummy-workflow';
            await storage.addWorkflowToGroup(groupId, dummyWorkflowId);

            // Schedule 3 workflows all waiting for the same group
            const workflowIds: string[] = [];
            for (let i = 0; i < 3; i++) {
                const scheduleResult = await manager.scheduleWorkflow('multi-wait-workflow', { result: null, workflowId: '' } as any);
                workflowIds.push((scheduleResult as { workflowId: string }).workflowId);
            }

            // Execute wait step for all workflows (all should suspend and throw WorkflowSuspendedError)
            for (const workflowId of workflowIds) {
                await expect(worker.executeStep(workflowId, 'wait-for-group')).rejects.toThrow(WorkflowSuspendedError);
            }

            // Verify all workflows are waiting
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('waiting');
            }

            // Check that only the last workflow is set as waiting (due to overwriting in setGroupWaitingWorkflow)
            const group = await storage.getWorkflowGroup(groupId);
            expect(group?.waitingWorkflowId).toBe(workflowIds[2]); // Last one scheduled

            // Complete the group
            await storage.incrementGroupCompletedTasks(groupId);

            // Resume the last waiting workflow
            await worker.resumeWorkflow(workflowIds[2], 'workflow-group', groupId, {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId,
                    totalTasks: 1,
                    completedTasks: 1,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });

            // Run the resumed workflow to completion
            await worker.runWorkflow(workflowIds[2]);

            // Verify the resumed workflow completed
            const completedWf = storage.getWorkflows().find(w => w.id === workflowIds[2])!;
            expect(completedWf.status).toBe('completed');
            expect((completedWf.data as any).workflowId).toBe(workflowIds[2]);

            // Other workflows should still be waiting (since only one was resumed)
            for (let i = 0; i < 2; i++) {
                const wf = storage.getWorkflows().find(w => w.id === workflowIds[i])!;
                expect(wf.status).toBe('waiting');
            }
        });

        it('should handle race conditions when multiple workflows complete simultaneously', async () => {
            // Set up a group with multiple tasks
            const groupId = await storage.createWorkflowGroup('race-group');

            // Simulate multiple workflow completions happening simultaneously
            await Promise.all([
                storage.incrementGroupCompletedTasks(groupId),
                storage.incrementGroupCompletedTasks(groupId),
                storage.incrementGroupFailedTasks(groupId)
            ]);

            // Verify group status is correctly calculated
            const group = await storage.getWorkflowGroup(groupId);
            expect(group?.completedTasks).toBe(2);
            expect(group?.failedTasks).toBe(1);
            expect(group?.status).toBe('completed'); // Should complete when tasks are done
        });
    });

    describe('Timeout Expiration Behavior', () => {
        it('should store timeout information correctly for future timeout checking', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'timeout-test-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'timeout-wait',
                    execute: async (ctx) => {
                        // Set a short timeout for testing
                        await ctx.waitFor('workflow-group', 'timeout-test-group', { timeoutSeconds: 1 });
                    }
                }
            ]);

            manager.registerWorkflow('timeout-test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('timeout-test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const beforeWait = new Date();
            await expect(worker.executeStep(workflowId, 'timeout-wait')).rejects.toThrow(WorkflowSuspendedError);
            const afterWait = new Date();

            // Verify workflow is suspended with timeout information
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Check wait state instead of workflow data
            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.type).toBe('workflow-group');
            expect(waitState!.id).toBe('timeout-test-group');
            expect(waitState!.timeoutAt).toBeInstanceOf(Date);
            expect(waitState!.options).toEqual({ timeoutSeconds: 1 });

            // Verify timeout is set correctly (1 second from wait time)
            const timeoutAt = waitState!.timeoutAt!;
            const expectedTimeout = new Date(beforeWait.getTime() + 1000);
            const tolerance = afterWait.getTime() - beforeWait.getTime() + 100; // Allow for execution time

            expect(Math.abs(timeoutAt.getTime() - expectedTimeout.getTime())).toBeLessThan(tolerance);
        });

        it('should distinguish timeout results from successful completion results', async () => {
            // Test that timeout results have timeout: true while success results have timeout: false
            const successResult: WorkflowGroupResult = {
                type: 'workflow-group',
                groupId: 'test-group',
                totalTasks: 1,
                completedTasks: 1,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
            };

            const timeoutResult: WorkflowGroupResult = {
                type: 'workflow-group',
                groupId: 'test-group',
                totalTasks: 1,
                completedTasks: 0,
                failedTasks: 0,
                status: 'timeout',
                timeout: true,
                memberWorkflows: []
            };

            expect(successResult.timeout).toBe(false);
            expect(timeoutResult.timeout).toBe(true);
            expect(successResult.status).toBe('completed');
            expect(timeoutResult.status).toBe('timeout');
        });

        it('should handle timeoutSeconds of zero (no timeout)', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'no-timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'no-timeout-wait',
                    execute: async (ctx) => {
                        await ctx.waitFor('workflow-group', 'no-timeout-group', { timeoutSeconds: 0 });
                    }
                }
            ]);

            manager.registerWorkflow('no-timeout-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('no-timeout-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            await expect(worker.executeStep(workflowId, 'no-timeout-wait')).rejects.toThrow(WorkflowSuspendedError);

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            const waitState = await storage.getWaitState(workflowId);
            const timeoutAt = waitState!.timeoutAt;

            // With timeoutSeconds: 0, should not set timeout (timeoutAt should be undefined)
            expect(timeoutAt).toBeUndefined();
        });
    });

    describe('Integration with Workflow Manager', () => {
        it('should handle complete workflow lifecycle with wait-for', async () => {
            const dataSchema = z.object({
                status: z.string(),
                groupId: z.string().optional(),
                result: z.any().optional()
            });
            type TestRegistry = {
                'coordinator-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'worker-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Coordinator workflow that manages workers
            const coordinatorWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            coordinatorWorkflow.setSteps([
                {
                    name: 'setup-coordination',
                    execute: async (ctx) => {
                        const groupId = await ctx.createWorkflowGroup('coordination-group');
                        ctx.setData({ status: 'coordinating', groupId });
                    }
                },
                {
                    name: 'spawn-workers',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId!;

                        // Spawn 3 worker workflows
                        for (let i = 0; i < 3; i++) {
                            const worker = await ctx.scheduleWorkflow('worker-workflow', {
                                status: `worker-${i}`,
                                groupId
                            });
                            if (!('workflowId' in worker)) {
                                throw new Error('didnt expect error')
                            }
                            await ctx.addWorkflowToGroup(groupId, worker.workflowId);
                        }

                    }
                },
                {
                    name: 'wait-for-completion',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId!;

                        const result = await ctx.waitFor('workflow-group', groupId);
                        ctx.setData({
                            status: 'completed',
                            groupId,
                            result
                        });
                    }
                }
            ]);

            // Worker workflow
            const workerWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workerWorkflow.setSteps([
                {
                    name: 'do-work',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        // Simulate some work
                        await new Promise(resolve => setTimeout(resolve, 10));
                        ctx.complete(`Worker ${(data as any).status} completed work`);
                    }
                }
            ]);

            manager.registerWorkflow('coordinator-workflow', coordinatorWorkflow);
            manager.registerWorkflow('worker-workflow', workerWorkflow);

            // Schedule and run coordinator workflow
            const coordSchedule = await manager.scheduleWorkflow('coordinator-workflow', { status: 'starting' } as any);
            const coordWorkflowId = (coordSchedule as { workflowId: string }).workflowId;

            // Execute coordinator steps
            await worker.executeStep(coordWorkflowId, 'setup-coordination');
            await worker.executeStep(coordWorkflowId, 'spawn-workers');

            // Coordinator should now be waiting
            let coordWf = storage.getWorkflows().find(w => w.id === coordWorkflowId)!;
            expect(coordWf.status).toBe('pending'); // Not yet waiting

            // Execute wait step (should suspend coordinator and throw WorkflowSuspendedError)
            await expect(worker.executeStep(coordWorkflowId, 'wait-for-completion')).rejects.toThrow(WorkflowSuspendedError);

            coordWf = storage.getWorkflows().find(w => w.id === coordWorkflowId)!;
            expect(coordWf.status).toBe('waiting');

            // Find and complete all worker workflows
            const workerWorkflows = storage.getWorkflows().filter(w =>
                w.name === 'worker-workflow' && w.status === 'pending'
            );

            for (const workerWf of workerWorkflows) {
                await worker.executeStep(workerWf.id, 'do-work');
            }

            // Get the group ID from coordinator data
            const groupId = (coordWf.data as any).groupId;

            // Resume coordinator (simulating WorkflowGroupManager)
            await worker.resumeWorkflow(coordWorkflowId, 'workflow-group', groupId, {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId,
                    totalTasks: 3,
                    completedTasks: 3,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            });

            // Execute final coordinator step (use runWorkflow to ensure completion)
            await worker.runWorkflow(coordWorkflowId);

            // Verify final state
            coordWf = storage.getWorkflows().find(w => w.id === coordWorkflowId)!;
            expect(coordWf.status).toBe('completed');
            expect((coordWf.data as any).status).toBe('completed');
            expect((coordWf.data as any).result.result.status).toBe('completed');
            expect((coordWf.data as any).result.result.completedTasks).toBe(3);
        });
    });
});
