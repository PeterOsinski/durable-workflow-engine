import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - Lease Management (Hold & Expiration)', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, {
            concurrency: 1,
            leaseDurationMs: 100, // Short lease for testing
            heartbeatIntervalMs: 50
        }, { logger: new MemoryLogger() });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('Lease Hold Duration', () => {
        it('should prevent other workers from pulling leased workflows', async () => {
            // Setup workflow
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            // Schedule workflow
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Worker 1 pulls the workflow
            const worker1 = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
            const pulledWorkflows = await storage.pullPendingWorkflows(1);
            expect(pulledWorkflows).toHaveLength(1);

            // Verify lease is set
            const workflowInstance = await storage.getWorkflowInstance(workflowId);
            expect(workflowInstance?.leasedUntil).toBeDefined();

            // Worker 2 tries to pull - should get nothing due to lease
            const worker2 = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
            const worker2Pull = await storage.pullPendingWorkflows(1);
            expect(worker2Pull).toHaveLength(0);
        });

        it('should prevent other workers from pulling leased steps', async () => {
            // Setup workflow with steps
            const workflow = createTestWorkflowWithSteps();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Manually pull the first step to lease it
            const pulledSteps = await storage.pullPendingSteps(workflowId, 1);
            expect(pulledSteps).toHaveLength(1);

            // Verify step has lease
            const step = storage.getSteps().find(s => s.id === pulledSteps[0].id);
            expect(step?.leasedUntil).toBeDefined();

            // Other workers should not be able to pull this step again
            const otherWorkerSteps = await storage.pullPendingSteps(workflowId, 10);
            expect(otherWorkerSteps).toHaveLength(1); // Should get the second step, not the leased first step
            expect(otherWorkerSteps[0].id).not.toBe(pulledSteps[0].id);
        });

        it('should set lease when pulling workflows', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Initially no lease
            const initialWorkflow = await storage.getWorkflowInstance(workflowId);
            expect(initialWorkflow?.leasedUntil).toBeUndefined();

            // Pull workflow - should set lease
            const pulledWorkflows = await storage.pullPendingWorkflows(1);
            expect(pulledWorkflows).toHaveLength(1);

            // Check lease is now set
            const workflowInstance = await storage.getWorkflowInstance(workflowId);
            expect(workflowInstance?.leasedUntil).toBeDefined();
            expect(workflowInstance?.status).toBe('running');

            // Lease should be in the future (mock sets 5 minutes)
            const expectedMinExpiry = new Date(Date.now() + 4.5 * 60 * 1000); // 4.5 minutes
            const expectedMaxExpiry = new Date(Date.now() + 5.5 * 60 * 1000); // 5.5 minutes
            expect(workflowInstance?.leasedUntil?.getTime()).toBeGreaterThan(expectedMinExpiry.getTime());
            expect(workflowInstance?.leasedUntil?.getTime()).toBeLessThan(expectedMaxExpiry.getTime());
        });
    });

    describe('Lease Expiration', () => {
        it('should allow takeover of expired workflow leases', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Worker 1 pulls workflow
            const pulled1 = await storage.pullPendingWorkflows(1);
            expect(pulled1).toHaveLength(1);

            // Manually expire the lease (simulate crash/timeout)
            const expiredLease = new Date(Date.now() - 1000); // 1 second ago
            await storage.extendWorkflowLease(workflowId, expiredLease);

            // Worker 2 should now be able to pull the workflow
            const pulled2 = await storage.pullPendingWorkflows(1);
            expect(pulled2).toHaveLength(1);
            expect(pulled2[0].id).toBe(workflowId);
        });

        it('should allow takeover of expired step leases', async () => {
            const workflow = createTestWorkflowWithSteps();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Manually pull the first step to get it leased
            const pulledSteps = await storage.pullPendingSteps(workflowId, 1);
            expect(pulledSteps).toHaveLength(1);
            const stepId = pulledSteps[0].id;

            // Verify step has lease
            const step = storage.getSteps().find(s => s.id === stepId);
            expect(step?.leasedUntil).toBeDefined();

            // Expire the step lease
            const expiredLease = new Date(Date.now() - 1000);
            await storage.extendStepLease(stepId, expiredLease);

            // Now another worker should be able to pull this step (and step-2 which was never leased)
            const availableSteps = await storage.pullPendingSteps(workflowId, 10);
            expect(availableSteps).toHaveLength(2);
            expect(availableSteps.some(s => s.id === stepId)).toBe(true);

            // The pulled step should have a new lease
            const rePulledStep = storage.getSteps().find(s => s.id === stepId);
            expect(rePulledStep?.leasedUntil).toBeDefined();
            expect(rePulledStep?.leasedUntil?.getTime()).toBeGreaterThan(expiredLease.getTime());
        });

        it('should handle exact lease expiration boundary', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Set lease to expire at current time
            const exactExpiry = new Date(Date.now());
            await storage.extendWorkflowLease(workflowId, exactExpiry);

            // Should be able to pull (lease expired at exactly current time)
            const pulled = await storage.pullPendingWorkflows(1);
            expect(pulled).toHaveLength(1);
        });

        it('should handle null lease values (never leased)', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Manually set lease to null (simulate never leased)
            await storage.extendWorkflowLease(workflowId, null as any);

            // Should be able to pull
            const pulled = await storage.pullPendingWorkflows(1);
            expect(pulled).toHaveLength(1);
        });
    });

    describe('Lease Extension (Heartbeat)', () => {
        it('should extend workflow lease during processing', async () => {
            const workflow = createTestWorkflow();
            workflow.setSteps([{
                name: 'slow-step',
                execute: async (ctx) => {
                    await new Promise(resolve => setTimeout(resolve, 150)); // Longer than heartbeat
                    ctx.setData({ counter: 1 });
                }
            }]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const extendLeaseSpy = vi.fn();
            storage.extendWorkflowLease = extendLeaseSpy;

            await worker.runWorkflow(workflowId);

            // Should have extended lease multiple times during processing
            expect(extendLeaseSpy).toHaveBeenCalledWith(workflowId, expect.any(Date));
            expect(extendLeaseSpy.mock.calls.length).toBeGreaterThan(1);
        });

        it('should extend step lease during processing', async () => {
            const workflow = createTestWorkflow();
            workflow.setSteps([{
                name: 'slow-step',
                execute: async (ctx) => {
                    await new Promise(resolve => setTimeout(resolve, 150));
                    ctx.setData({ counter: 1 });
                }
            }]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const extendLeaseSpy = vi.fn();
            storage.extendStepLease = extendLeaseSpy;

            await worker.runWorkflow(workflowId);

            expect(extendLeaseSpy).toHaveBeenCalledWith(expect.any(String), expect.any(Date));
        });

        it('should handle lease extension failures gracefully', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Mock lease extension to fail
            storage.extendWorkflowLease = vi.fn().mockRejectedValue(new Error('DB error'));

            // Should still complete successfully
            await expect(worker.runWorkflow(workflowId)).resolves.toBeUndefined();

            const finalWorkflow = await storage.getWorkflowInstance(workflowId);
            expect(finalWorkflow?.status).toBe('completed');
        });
    });

    describe('Multi-Worker Lease Competition', () => {
        it('should handle multiple workers competing for same workflow', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            // Schedule multiple workflows
            const workflowIds = [];
            for (let i = 0; i < 3; i++) {
                const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
                workflowIds.push((scheduleResult as { workflowId: string }).workflowId);
            }

            // Create multiple workers
            const workers = [];
            for (let i = 0; i < 3; i++) {
                workers.push(new WorkflowWorker(storage, manager, {
                    concurrency: 1,
                    leaseDurationMs: 50 // Short lease
                }, { logger: new MemoryLogger() }));
            }

            // All workers try to pull workflows simultaneously
            const pullPromises = workers.map(() => storage.pullPendingWorkflows(1));
            const results = await Promise.all(pullPromises);

            // Should have distributed workflows among workers (no conflicts)
            const totalPulled = results.reduce((sum, pulled) => sum + pulled.length, 0);
            expect(totalPulled).toBe(3); // All workflows pulled

            // Each workflow should be leased
            for (const workflowId of workflowIds) {
                const wf = await storage.getWorkflowInstance(workflowId);
                expect(wf?.leasedUntil).toBeDefined();
            }
        });

        it('should allow lease takeover when worker crashes', async () => {
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Worker 1 pulls workflow
            const worker1 = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
            const pulled1 = await storage.pullPendingWorkflows(1);
            expect(pulled1).toHaveLength(1);

            // Simulate worker 1 crash by expiring lease
            const expiredLease = new Date(Date.now() - 1000);
            await storage.extendWorkflowLease(workflowId, expiredLease);

            // Worker 2 should be able to take over
            const worker2 = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
            const pulled2 = await storage.pullPendingWorkflows(1);
            expect(pulled2).toHaveLength(1);
            expect(pulled2[0].id).toBe(workflowId);

            // Should have new lease
            const workflowInstance = await storage.getWorkflowInstance(workflowId);
            expect(workflowInstance?.leasedUntil).toBeDefined();
            expect(workflowInstance?.leasedUntil?.getTime()).toBeGreaterThan(expiredLease.getTime());
        });
    });

    describe('Lease Edge Cases', () => {
        it('should handle workflows with executeAfter and lease expiration', async () => {
            const futureTime = new Date(Date.now() + 60000); // 1 minute from now
            const workflow = createTestWorkflow();
            manager.registerWorkflow('test-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 }, {
                executeAfter: futureTime
            });

            // Should not be able to pull due to executeAfter
            const earlyPull = await storage.pullPendingWorkflows(1);
            expect(earlyPull).toHaveLength(0);

            // Manually set executeAfter to past and expire any lease
            await storage.scheduleWorkflowWithSteps('test-workflow', { counter: 0 }, [], {
                executeAfter: new Date(Date.now() - 1000)
            });

            // Should now be able to pull
            const latePull = await storage.pullPendingWorkflows(1);
            expect(latePull).toHaveLength(1);
        });

        it('should handle lease extension with custom durations', async () => {
            const customLeaseMs = 500;
            const customWorker = new WorkflowWorker(storage, manager, {
                concurrency: 1,
                leaseDurationMs: customLeaseMs,
                heartbeatIntervalMs: 100
            }, { logger: new MemoryLogger() });

            const workflow = createTestWorkflow();
            workflow.setSteps([{
                name: 'step',
                execute: async (ctx) => {
                    await new Promise(resolve => setTimeout(resolve, 250)); // Long enough for heartbeat
                    ctx.setData({ counter: 1 });
                }
            }]);

            manager.registerWorkflow('test-workflow', workflow);
            const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            await customWorker.runWorkflow(workflowId);

            // Verify final lease duration
            const finalWorkflow = await storage.getWorkflowInstance(workflowId);
            const leaseDuration = finalWorkflow?.leasedUntil?.getTime()! - Date.now();
            expect(leaseDuration).toBeGreaterThan(customLeaseMs - 100); // Allow some tolerance
            expect(leaseDuration).toBeLessThan(customLeaseMs + 100);
        });
    });
});

// Helper functions
function createTestWorkflow() {
    const dataSchema = z.object({ counter: z.number() });
    type TestRegistry = {
        'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
    };

    const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
        {},
        new BasicWorkflowData(dataSchema)
    );

    workflow.setSteps([{
        name: 'increment',
        execute: async (ctx) => {
            const data = ctx.getData();
            ctx.setData({ counter: data.counter + 1 });
        }
    }]);

    return workflow;
}

function createTestWorkflowWithSteps() {
    const dataSchema = z.object({ counter: z.number() });
    type TestRegistry = {
        'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
    };

    const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
        {},
        new BasicWorkflowData(dataSchema)
    );

    workflow.setSteps([
        {
            name: 'step1',
            execute: async (ctx) => {
                await new Promise(resolve => setTimeout(resolve, 50)); // Simulate work
                const data = ctx.getData();
                ctx.setData({ counter: data.counter + 1 });
            }
        },
        {
            name: 'step2',
            execute: async (ctx) => {
                const data = ctx.getData();
                ctx.setData({ counter: data.counter * 2 });
            }
        }
    ]);

    return workflow;
}

function createTestWorkflowWithSlowSteps() {
    const dataSchema = z.object({ counter: z.number() });
    type TestRegistry = {
        'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
    };

    const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
        {},
        new BasicWorkflowData(dataSchema)
    );

    workflow.setSteps([
        {
            name: 'slow-step1',
            execute: async (ctx) => {
                await new Promise(resolve => setTimeout(resolve, 100)); // Slow step
                const data = ctx.getData();
                ctx.setData({ counter: data.counter + 1 });
            }
        },
        {
            name: 'slow-step2',
            execute: async (ctx) => {
                await new Promise(resolve => setTimeout(resolve, 100)); // Slow step
                const data = ctx.getData();
                ctx.setData({ counter: data.counter * 2 });
            }
        }
    ]);

    return workflow;
}
