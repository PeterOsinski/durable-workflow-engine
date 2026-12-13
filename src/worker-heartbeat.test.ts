import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - Lease-based Heartbeat System', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
    });

    it('should accept lease configuration options', () => {
        const worker = new WorkflowWorker(storage, manager, {
            concurrency: 1,
            leaseDurationMs: 100, // 1 second for testing
            heartbeatIntervalMs: 20 // 200ms for testing
        }, { logger: new MemoryLogger() });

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
            leaseDurationMs: 100, // 1 second
            heartbeatIntervalMs: 20 // 200ms - should trigger multiple times during 500ms step
        }, { logger: new MemoryLogger() });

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
            leaseDurationMs: 100, // 1 second
            heartbeatIntervalMs: 50 // 200ms - should trigger multiple times during 500ms step
        }, { logger: new MemoryLogger() });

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
            leaseDurationMs: 100,
            heartbeatIntervalMs: 50
        }, { logger: new MemoryLogger() });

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
            leaseDurationMs: 100,
            heartbeatIntervalMs: 50
        }, { logger: new MemoryLogger() });

        // Mock extendWorkflowLease to throw an error
        storage.extendWorkflowLease = vi.fn().mockRejectedValue(new Error('Lease extension failed'));

        // Should still complete successfully despite lease extension failures
        await expect(worker.runWorkflow(workflowId)).resolves.toBeUndefined();

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });
});
