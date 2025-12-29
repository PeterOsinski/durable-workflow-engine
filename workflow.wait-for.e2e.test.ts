import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger, noopLogger } from '../utils/logger';
import { WorkflowGroupManager } from './workflow-group-manager';

describe('Workflows with Wait-For Semantics - E2E', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;
    let groupManager: WorkflowGroupManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: noopLogger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 2, loopDelayMs: 10 }, { logger: noopLogger });
        groupManager = new WorkflowGroupManager(storage, worker, noopLogger);
        // Set group manager on worker for automatic notifications
        (worker as any).groupManager = groupManager;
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
});
