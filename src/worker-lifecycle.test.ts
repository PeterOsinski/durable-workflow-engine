import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - Lifecycle & Concurrency', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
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
        const concurrentWorker = new WorkflowWorker(storage, manager, { concurrency: 3, loopDelayMs: 100 }, { logger: new MemoryLogger() });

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
});
