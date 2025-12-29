import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger, noopLogger } from '../utils/logger';
import { WorkflowGroupManager } from './workflow-group-manager';
import { WorkflowSuspendedError } from './workflow-errors';
import { WaitMonitor } from './wait-monitor';
import { TimeDelayWaitHandler } from './wait-handlers/time-delay-handler';
import { waitRegistry } from './wait-registry';

describe('Workflows with Wait-For Semantics - E2E', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;
    let groupManager: WorkflowGroupManager;
    let waitMonitor: WaitMonitor;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: noopLogger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 2, loopDelayMs: 10 }, { logger: noopLogger });
        groupManager = new WorkflowGroupManager(storage, worker, noopLogger);
        waitMonitor = new WaitMonitor(worker, noopLogger, storage, 100); // 100ms for fast testing
        // Set group manager on worker for automatic notifications
        (worker as any).groupManager = groupManager;
    });

    afterEach(async () => {
        await waitMonitor.stop();
    });

    describe('Parent-Child Workflow Wait Scenario', () => {
        it('should complete parent workflow after child workflows finish via runLoop', async () => {
            // Define workflow registry types
            const dataSchema = z.object({
                status: z.string(),
                groupId: z.string().optional(),
                result: z.any().optional()
            });

            type TestRegistry = {
                'parent-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Parent workflow - creates group, schedules children, waits for completion
            const parentWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            parentWorkflow.setSteps([
                {
                    name: 'create-group',
                    execute: async (ctx) => {
                        const groupId = await ctx.createWorkflowGroup('e2e-test-group');
                        await ctx.setData({ status: 'group-created', groupId });
                    }
                },
                {
                    name: 'schedule-children',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId;

                        // Schedule 2 child workflows
                        const child1 = await ctx.scheduleWorkflow('child-workflow', { status: 'child-1' });
                        const child2 = await ctx.scheduleWorkflow('child-workflow', { status: 'child-2' });

                        await ctx.addWorkflowToGroup(groupId, (child1 as { workflowId: string }).workflowId);
                        await ctx.addWorkflowToGroup(groupId, (child2 as { workflowId: string }).workflowId);

                        // Update group task count
                        await storage.updateGroupTaskCount(groupId, 2);
                    }
                },
                {
                    name: 'wait-for-children',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId;

                        // Wait for all child workflows to complete
                        const result = await ctx.waitFor('workflow-group', groupId, {
                            timeoutSeconds: 30 // 30 second timeout for test
                        });

                        await ctx.setData({
                            status: 'completed',
                            groupId,
                            result
                        });
                    }
                }
            ]);

            // Child workflow - simple completion
            const childWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            childWorkflow.setSteps([
                {
                    name: 'complete-child',
                    execute: async (ctx) => {
                        // Simulate some work
                        await new Promise(resolve => setTimeout(resolve, 5));
                        ctx.complete(`Child workflow ${(ctx.getData() as any).status} completed`);
                    }
                }
            ]);

            // Register workflows
            manager.registerWorkflow('parent-workflow', parentWorkflow);
            manager.registerWorkflow('child-workflow', childWorkflow);

            // Schedule the parent workflow to start the process
            const scheduleResult = await manager.scheduleWorkflow('parent-workflow', { status: 'starting' });
            const parentWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Start worker runLoop in background
            const runLoopPromise = worker.runLoop();

            // Wait for children to complete and parent to be resumed
            let childrenCompleted = false;
            let attempts = 0;
            const maxAttempts = 50; // ~5 seconds max wait

            while (!childrenCompleted && attempts < maxAttempts) {
                await new Promise(resolve => setTimeout(resolve, 100));
                attempts++;

                const workflows = storage.getWorkflows();
                const completedChildren = workflows.filter(w =>
                    w.name === 'child-workflow' && w.status === 'completed'
                );

                if (completedChildren.length === 2) {
                    childrenCompleted = true;
                }
            }

            // Give a moment for the resume to happen
            await new Promise(resolve => setTimeout(resolve, 200));

            // Stop the worker
            await worker.stop();
            await runLoopPromise;

            // Verify final state
            const finalWorkflows = storage.getWorkflows();

            // Should have 3 workflows total: 1 parent + 2 children
            expect(finalWorkflows.length).toBe(3);

            // Parent workflow should be completed
            const parentWf = finalWorkflows.find(w => w.id === parentWorkflowId)!;
            expect(parentWf).toBeDefined();
            expect(parentWf.status).toBe('completed');
            expect((parentWf.data as any).status).toBe('completed');
            expect((parentWf.data as any).result).toBeDefined();
            expect((parentWf.data as any).result.timeout).toBe(false);
            expect((parentWf.data as any).result.result.totalTasks).toBe(2);
            expect((parentWf.data as any).result.result.completedTasks).toBe(2);
            expect((parentWf.data as any).result.result.failedTasks).toBe(0);

            // Both child workflows should be completed
            const childWorkflows = finalWorkflows.filter(w => w.name === 'child-workflow');
            expect(childWorkflows.length).toBe(2);
            childWorkflows.forEach(child => {
                expect(child.status).toBe('completed');
            });

            // Verify workflow group state
            const groupId = (parentWf.data as any).groupId;
            const group = await storage.getWorkflowGroup(groupId);
            expect(group).toBeDefined();
            expect(group!.status).toBe('completed');
            expect(group!.totalTasks).toBe(2);
            expect(group!.completedTasks).toBe(2);
            expect(group!.failedTasks).toBe(0);

            // Verify workflows in group
            const workflowsInGroup = await storage.getWorkflowsInGroup(groupId);
            expect(workflowsInGroup.length).toBe(2);
            workflowsInGroup.forEach(wf => {
                expect(childWorkflows.some(c => c.id === wf.id)).toBe(true);
            });

        }, 15000); // 15 second timeout for E2E test
    });

    describe('Wait-Monitor Processing Multiple Expired Waits', () => {
        beforeEach(() => {
            // Register time-delay handler for timeout tests
            waitRegistry.register(new TimeDelayWaitHandler(storage));
        });

        it('should handle wait-monitor processing multiple expired waits', async () => {
            // Create multiple workflows with expired timeouts
            const workflowIds: string[] = [];
            const dataSchema = z.object({ result: z.any() });

            type TestRegistry = {
                'monitor-multi-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-monitor-multi',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('time-delay', `delay-${ctx.workflowId}`, { timeoutSeconds: 1 });
                        await ctx.setData({ result } as any);
                        ctx.complete('Workflow completed with timeout result');
                    }
                }
            ]);

            manager.registerWorkflow('monitor-multi-workflow', workflow);

            // Create 3 workflows all waiting with expired timeouts
            for (let i = 0; i < 3; i++) {
                const scheduleResult = await manager.scheduleWorkflow('monitor-multi-workflow', { result: null });
                const workflowId = (scheduleResult as { workflowId: string }).workflowId;
                workflowIds.push(workflowId);

                // Execute wait step
                await expect(worker.executeStep(workflowId, 'wait-monitor-multi')).rejects.toThrow(WorkflowSuspendedError);

                await storage.updateWaitState(workflowId, {
                    timeoutAt: new Date(Date.now() - 1000) // 1 second ago
                });
            }

            // Verify all workflows are waiting
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('waiting');
            }

            // Start wait monitor
            await waitMonitor.start();

            // Start worker runLoop in background
            const runLoopPromise = worker.runLoop();

            // Wait for workflows to complete via runLoop (monitor checks every 100ms for timeouts, runLoop processes resumed workflows)
            let allCompleted = false;
            let attempts = 0;
            const maxAttempts = 100; // ~10 seconds max wait

            while (!allCompleted && attempts < maxAttempts) {
                await new Promise(resolve => setTimeout(resolve, 100));
                attempts++;

                const workflows = storage.getWorkflows();
                const completedWorkflows = workflows.filter(w =>
                    workflowIds.includes(w.id) && w.status === 'completed'
                );

                if (completedWorkflows.length === 3) {
                    allCompleted = true;
                }
            }

            expect(allCompleted).toBe(true); // Ensure workflows completed

            // Stop the worker
            await worker.stop();
            await runLoopPromise;

            // Verify all workflows completed
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('completed');
            }
        }, 10000); // 10 second timeout for E2E test
    });
});
