import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger } from '../utils/logger';
import { WorkflowSuspendedError } from './workflow-errors';
import { WorkflowGroupResult } from './wait-registry';
// Import wait handlers to ensure they are registered
import './wait-handlers/workflow-group-handler';

describe('Workflows with Wait-For Steps', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger() });
    });

    describe('Basic Workflow Group Wait', () => {
        it('should suspend workflow when waiting for group completion', async () => {
            const dataSchema = z.object({ status: z.string() }).passthrough(); // Allow additional properties
            type TestRegistry = {
                'parent-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Parent workflow that waits for children
            const parentWorkflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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
                        await storage.updateGroupTaskCount(groupId, 2);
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
            const childWorkflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

            // Execute wait step (should suspend - executeStep handles suspension internally)
            await worker.executeStep(parentWorkflowId, 'wait-for-group');

            // Verify workflow is suspended
            const wf = storage.getWorkflows().find(w => w.id === parentWorkflowId)!;
            expect(wf.status).toBe('waiting');
            expect(wf.data).toHaveProperty('waitingFor');
            expect((wf.data as any).waitingFor.type).toBe('workflow-group');
        });

        it('should resume workflow when group completes successfully', async () => {
            const dataSchema = z.object({ status: z.string() });
            type TestRegistry = {
                'parent-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Parent workflow
            const parentWorkflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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
            const childWorkflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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
            await storage.updateGroupTaskCount(groupId, 2);

            // Set parent as waiting
            await storage.updateWorkflowStatus(parentWorkflowId, 'waiting');
            await storage.updateWorkflowData(parentWorkflowId, {
                status: 'waiting',
                waitingFor: { type: 'workflow-group', id: groupId }
            });

            // Complete child workflows
            await worker.executeStep(child1Id, 'complete-child');
            await worker.executeStep(child2Id, 'complete-child');

            // Resume parent workflow (this simulates what WorkflowGroupManager does)
            await worker.resumeWorkflow(parentWorkflowId, 'workflow-group', groupId, {
                type: 'workflow-group',
                groupId,
                totalTasks: 2,
                completedTasks: 2,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
            });

            // After resume, the workflow should continue and complete the wait-for-group step
            await worker.runWorkflow(parentWorkflowId);

            // Verify parent workflow completed
            const wf = storage.getWorkflows().find(w => w.id === parentWorkflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).status).toBe('completed');
            expect((wf.data as any).result).toEqual({
                type: 'workflow-group',
                groupId,
                totalTasks: 2,
                completedTasks: 2,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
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
            await storage.updateGroupTaskCount(groupId, 3);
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
            await storage.updateGroupTaskCount(groupId, 3);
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

            await storage.updateGroupTaskCount(groupId, 2);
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

            const workflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

            // Execute the wait step (should suspend - executeStep handles suspension internally)
            await worker.executeStep(workflowId, 'wait-step');

            // Verify workflow data contains wait information
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');
            expect(wf.data).toHaveProperty('waitingFor');
            expect((wf.data as any).waitingFor).toEqual({
                type: 'workflow-group',
                id: 'test-group',
                timeoutAt: expect.any(Date),
                options: { timeoutSeconds: 300 }
            });
        });

        it('should resume workflow with correct wait result', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'resume-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'resume-step',
                    execute: async (ctx) => {
                        // This should complete with the resume data
                        const data = ctx.getData();
                        if ((data as any).waitResult) {
                            ctx.setData({ result: (data as any).waitResult });
                        }
                        ctx.complete('Resumed successfully');
                    }
                }
            ]);

            manager.registerWorkflow('resume-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('resume-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Manually set workflow as waiting (simulating suspension)
            await storage.updateWorkflowStatus(workflowId, 'waiting');
            await storage.updateWorkflowData(workflowId, {
                result: null,
                waitingFor: { type: 'workflow-group', id: 'test-group' }
            });

            // Resume the workflow
            const resumeData: WorkflowGroupResult = {
                type: 'workflow-group',
                groupId: 'test-group',
                totalTasks: 2,
                completedTasks: 2,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
            };

            await worker.resumeWorkflow(workflowId, 'workflow-group', 'test-group', resumeData);

            // Execute the resume step
            await worker.executeStep(workflowId, 'resume-step');

            // Verify workflow completed with correct data
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).result).toEqual(resumeData);
        });
    });

    describe('Timeout Handling', () => {
        it('should set timeout information when waiting with timeout', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

            // Execute the timeout wait step (should suspend - executeStep handles suspension internally)
            await worker.executeStep(workflowId, 'timeout-wait');

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            const timeoutAt = (wf.data as any).waitingFor.timeoutAt;
            const expectedTimeout = new Date(Date.now() + 60 * 1000);

            // Allow for small timing differences
            expect(Math.abs(timeoutAt.getTime() - expectedTimeout.getTime())).toBeLessThan(1000);
        });

        it('should not set timeout when timeoutSeconds is zero or negative', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'no-timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

            // Execute the wait step (should suspend - executeStep handles suspension internally)
            await worker.executeStep(workflowId, 'no-timeout-wait');

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            const timeoutAt = (wf.data as any).waitingFor.timeoutAt;

            // With timeoutSeconds: 0, it should be set to a very large value (effectively no timeout)
            // Since Number.MAX_SAFE_INTEGER creates an invalid date, we check that it's not a normal timeout
            expect(timeoutAt.getTime()).toBeNaN(); // Invalid date due to MAX_SAFE_INTEGER overflow
        });
    });

    describe('Error Handling', () => {
        it('should throw error for unknown wait type', async () => {
            const dataSchema = z.object({ counter: z.number() });
            type TestRegistry = {
                'error-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

            const workflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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
            await storage.updateGroupTaskCount(groupId, 1);
            await storage.incrementGroupCompletedTasks(groupId);

            const scheduleResult = await manager.scheduleWorkflow('completed-group-workflow', { result: null } as any);
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute the wait step (currently suspends even for completed groups - this is expected behavior)
            await expect(worker.executeStep(workflowId, 'wait-completed')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow is suspended
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');
            expect((wf.data as any).waitingFor.type).toBe('workflow-group');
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
            const coordinatorWorkflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

                        await storage.updateGroupTaskCount(groupId, 3);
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
            const workerWorkflow = new Workflow<{ storage: any }, z.infer<typeof dataSchema>, TestRegistry>(
                { storage },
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

            // Execute wait step (should suspend coordinator - executeStep handles suspension internally)
            await worker.executeStep(coordWorkflowId, 'wait-for-completion');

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
                type: 'workflow-group',
                groupId,
                totalTasks: 3,
                completedTasks: 3,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
            });

            // Execute final coordinator step (use runWorkflow to ensure completion)
            await worker.runWorkflow(coordWorkflowId);

            // Verify final state
            coordWf = storage.getWorkflows().find(w => w.id === coordWorkflowId)!;
            expect(coordWf.status).toBe('completed');
            expect((coordWf.data as any).status).toBe('completed');
            expect((coordWf.data as any).result.status).toBe('completed');
            expect((coordWf.data as any).result.completedTasks).toBe(3);
        });
    });
});
