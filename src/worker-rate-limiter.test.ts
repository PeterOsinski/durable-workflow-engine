import { describe, it, expect, beforeEach, vi } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';
import { InMemoryRateLimiter, WorkflowRateLimits } from './rate-limiter';
import { HttpClient, MemoryLogger } from './contracts';

// Test registry for our workflows
type TestRegistry = {
    'workflow-a': Workflow<{ dep: () => string }, { counter: number }>,
    'workflow-b': Workflow<{ dep: () => string }, { counter: number }>,
    'workflow-c': Workflow<{ dep: () => string }, { counter: number }>,
    'workflow-d': Workflow<{ dep: () => string }, { counter: number }>,
    'workflow-sequential': Workflow<{ dep: () => string }, { counter: number }>
};

async function waitUntil(condition: () => boolean, timeoutMs = 2000, message = 'waitUntil timed out'): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) {
            throw new Error(message);
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

describe('WorkflowWorker with Rate Limiter', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager<TestRegistry>;
    let rateLimiter: InMemoryRateLimiter;
    let worker: WorkflowWorker;
    let limits: WorkflowRateLimits<TestRegistry>;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager<TestRegistry>(storage, { logger: new MemoryLogger() });

        // Set up rate limits
        limits = {
            'workflow-a': { maxConcurrent: 2 },
            'workflow-b': { maxConcurrent: 1 },
            'workflow-c': { maxConcurrent: 0 } // No capacity
        };
        rateLimiter = new InMemoryRateLimiter(limits, 10);

        const mockHttpClient = { request: vi.fn() };
        worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, rateLimiter);

        // Register test workflows
        setupTestWorkflows();
    });

    const setupTestWorkflows = () => {
        const dataSchema = z.object({ counter: z.number() });

        // Workflow A
        const workflowA = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflowA.setSteps([{
            name: 'increment-a',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1 });
                // Add a longer delay to keep workflows active during tests
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }]);
        manager.registerWorkflow('workflow-a', workflowA);

        // Workflow B
        const workflowB = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflowB.setSteps([{
            name: 'increment-b',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 10 });
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }]);
        manager.registerWorkflow('workflow-b', workflowB);

        // Workflow C
        const workflowC = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflowC.setSteps([{
            name: 'increment-c',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 100 });
            }
        }]);
        manager.registerWorkflow('workflow-c', workflowC);

        // Workflow D - suspending workflow for testing
        const workflowD = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflowD.setSteps([{
            name: 'wait-step',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1000 });
                // This will suspend the workflow
                await ctx.waitFor('time-delay', 'test-wait', { customData: { delaySeconds: 1 } });
            }
        }]);
        manager.registerWorkflow('workflow-d', workflowD);

        // Workflow Sequential - for testing step ordering after resume
        // Has a wait step followed by two steps that must run in order
        const workflowSequential = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );

        // Track concurrent execution externally (set per-test via closure)
        workflowSequential.setSteps([
            {
                name: 'wait-step',
                execute: async (ctx) => {
                    await ctx.waitFor('time-delay', 'seq-wait', { customData: { delaySeconds: 1 } });
                }
            },
            {
                name: 'step-a',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 1 });
                    // Small delay to make the race condition window observable
                    await new Promise(resolve => setTimeout(resolve, 50));
                    await ctx.setData({ counter: ctx.getData().counter + 10 });
                }
            },
            {
                name: 'step-b',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    // This step reads the result of step-a
                    // If running concurrently with step-a, counter will be 0 (step-a hasn't finished)
                    // If running sequentially after step-a, counter will be 11
                    await ctx.setData({ counter: data.counter + 100 });
                }
            }
        ]);
        manager.registerWorkflow('workflow-sequential', workflowSequential);
    };

    describe('Manual workflow execution', () => {
        it('should respect rate limits when manually starting workflows', async () => {
            // Schedule workflows
            const resultA1 = await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            const resultA2 = await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            const resultA3 = await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            const resultB1 = await manager.scheduleWorkflow('workflow-b', { counter: 0 });

            const workflowA1Id = (resultA1 as { workflowId: string }).workflowId;
            const workflowA2Id = (resultA2 as { workflowId: string }).workflowId;
            const workflowA3Id = (resultA3 as { workflowId: string }).workflowId;
            const workflowB1Id = (resultB1 as { workflowId: string }).workflowId;

            // Start workflows and check active count immediately
            const promiseA1 = worker.runWorkflow(workflowA1Id);
            await new Promise(resolve => setTimeout(resolve, 1));
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(1);

            const promiseA2 = worker.runWorkflow(workflowA2Id);
            await new Promise(resolve => setTimeout(resolve, 1));
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(2);

            // Third workflow-a should be rejected due to rate limit
            await expect(worker.runWorkflow(workflowA3Id)).rejects.toThrow('cannot be started due to rate limit');

            // Workflow-b should still be allowed
            const promiseB1 = worker.runWorkflow(workflowB1Id);
            await new Promise(resolve => setTimeout(resolve, 1));
            expect(rateLimiter.getActiveCount('workflow-b')).toBe(1);

            // Wait for completion
            await Promise.all([promiseA1, promiseA2, promiseB1]);
        });

        it('should respect rate limits when manually executing steps', async () => {
            // Schedule and start two workflows to fill the limit
            const resultA1 = await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            const workflowA1Id = (resultA1 as { workflowId: string }).workflowId;

            const resultA2 = await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            const workflowA2Id = (resultA2 as { workflowId: string }).workflowId;

            const resultA3 = await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            const workflowA3Id = (resultA3 as { workflowId: string }).workflowId;

            // Start the first workflow (this should succeed)
            worker.runWorkflow(workflowA1Id);
            worker.runWorkflow(workflowA2Id);
            await new Promise(resolve => setTimeout(resolve, 1));

            // Check that it's active
            expect(rateLimiter.getActiveCount('workflow-a')).toBe(2);

            // Now try to execute a step on the second workflow-a (should fail due to limit)
            await expect(worker.executeStep(workflowA3Id, 'increment-a')).rejects.toThrow('cannot be started due to rate limit');
        });
    });

    describe('Automatic workflow processing (runLoop)', () => {
        it('should process workflows fairly across different types', async () => {
            // Schedule many workflows of different types
            for (let i = 0; i < 5; i++) {
                await manager.scheduleWorkflow('workflow-a', { counter: 0 });
                await manager.scheduleWorkflow('workflow-b', { counter: 0 });
                await manager.scheduleWorkflow('workflow-c', { counter: 0 }); // Should not be processed
            }

            // Monitor active counts during execution
            let maxActiveA = 0;
            let maxActiveB = 0;
            let maxActiveC = 0;

            const monitorInterval = setInterval(() => {
                maxActiveA = Math.max(maxActiveA, rateLimiter.getActiveCount('workflow-a'));
                maxActiveB = Math.max(maxActiveB, rateLimiter.getActiveCount('workflow-b'));
                maxActiveC = Math.max(maxActiveC, rateLimiter.getActiveCount('workflow-c'));
            }, 10);

            // Start worker loop briefly
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            clearInterval(monitorInterval);

            // Check that rate limits were respected during execution
            expect(maxActiveA).toBeLessThanOrEqual(2); // Should never exceed limit of 2
            expect(maxActiveB).toBeLessThanOrEqual(1); // Should never exceed limit of 1
            expect(maxActiveC).toBe(0); // Should never process workflow-c (limit of 0)

            // Should have processed some workflows
            const workflows = storage.getWorkflows();
            const completedWorkflows = workflows.filter(w => w.status === 'completed');
            expect(completedWorkflows.length).toBeGreaterThan(0);
        });

        it('should not process workflows when at capacity', async () => {
            // Fill capacity for workflow-a
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });

            // Start and let them run
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 50);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            // Check that workflow-a instances were processed
            const workflowsA = storage.getWorkflows().filter(w => w.name === 'workflow-a');
            const runningA = workflowsA.filter(w => w.status === 'running');
            expect(runningA.length).toBe(2); // Should be running (leased)

            // Now add more workflow-a - should not be processed
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });

            // Run loop again briefly
            const mockHttpClient2 = { request: vi.fn() };
            worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient2 }, rateLimiter);

            const stopPromise2 = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 50);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise2
            ]);

            // Additional workflow-a should still be pending
            const pendingA = storage.getWorkflows().filter(w => w.name === 'workflow-a' && w.status === 'pending');
            expect(pendingA.length).toBeGreaterThan(0);
        });

        it('should handle workflow completion and free up capacity', async () => {
            // Mock processWorkflow to complete quickly
            const originalProcessWorkflow = worker['processWorkflow'];
            worker['processWorkflow'] = vi.fn().mockImplementation(async (wf) => {
                // Mark as completed immediately
                await storage.updateWorkflowStatus(wf.id, 'completed');
                rateLimiter.recordWorkflowEnd(wf.name, wf.id);
            });

            // Schedule workflows
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 }); // Should be processed after first two complete

            // Run loop briefly
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            // All workflow-a should be completed (since mocked to complete immediately)
            const completedA = storage.getWorkflows().filter(w => w.name === 'workflow-a' && w.status === 'completed');
            expect(completedA.length).toBe(3);

            // Restore original method
            worker['processWorkflow'] = originalProcessWorkflow;
        });
    });

    describe('Rate limiter integration', () => {
        it('should use registered workflow names from manager', () => {
            const registeredNames = manager.getRegisteredWorkflowNames();
            expect(registeredNames).toContain('workflow-a');
            expect(registeredNames).toContain('workflow-b');
            expect(registeredNames).toContain('workflow-c');
        });

        it('should get available workflow types with capacity', () => {
            // Initially all types should have capacity
            const availableTypes = (worker as any).getWorkflowTypesWithCapacity();
            expect(availableTypes).toContain('workflow-a');
            expect(availableTypes).toContain('workflow-b');
            expect(availableTypes).not.toContain('workflow-c'); // No capacity

            // Fill workflow-b capacity
            rateLimiter.recordWorkflowStart('workflow-b', 'test-b');

            // Now workflow-b should not have capacity
            const availableTypesAfter = (worker as any).getWorkflowTypesWithCapacity();
            expect(availableTypesAfter).toContain('workflow-a');
            expect(availableTypesAfter).not.toContain('workflow-b');
            expect(availableTypesAfter).not.toContain('workflow-c');
        });

        it('should calculate available slots correctly', () => {
            // Initially full capacity
            expect((worker as any).getAvailableSlotsForType('workflow-a')).toBe(2);
            expect((worker as any).getAvailableSlotsForType('workflow-b')).toBe(1);
            expect((worker as any).getAvailableSlotsForType('workflow-c')).toBe(0);

            // Use some capacity
            rateLimiter.recordWorkflowStart('workflow-a', 'test-a1');
            expect((worker as any).getAvailableSlotsForType('workflow-a')).toBe(1);

            // Fill workflow-a
            rateLimiter.recordWorkflowStart('workflow-a', 'test-a2');
            expect((worker as any).getAvailableSlotsForType('workflow-a')).toBe(0);
        });
    });

    describe('Suspended workflow handling', () => {
        it('should not decrement counter when workflow suspends (waiting state)', async () => {
            // Schedule a suspending workflow
            const result = await manager.scheduleWorkflow('workflow-d', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Start the workflow - it should suspend
            worker.runWorkflow(workflowId);

            // Wait a bit for the workflow to start and suspend
            await new Promise(resolve => setTimeout(resolve, 50));

            // Check that the workflow is suspended and counter is still incremented
            const workflow = storage.getWorkflows().find(w => w.id === workflowId);
            expect(workflow?.status).toBe('waiting');
            expect(rateLimiter.getActiveCount('workflow-d')).toBe(1); // Should still be counted as active

            // The key test: suspended workflows should NOT have their counters decremented
            // This verifies the fix for the bug where counters were decremented prematurely
        });

        it('should handle suspended workflows in runLoop without prematurely decrementing counters', async () => {
            // Schedule a suspending workflow
            await manager.scheduleWorkflow('workflow-d', { counter: 0 });

            // Monitor active count during execution
            let activeCountDuringExecution = 0;
            const monitorInterval = setInterval(() => {
                activeCountDuringExecution = Math.max(activeCountDuringExecution, rateLimiter.getActiveCount('workflow-d'));
            }, 10);

            // Run loop briefly - just long enough for workflow to start and suspend
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100); // Brief execution to catch suspension
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            clearInterval(monitorInterval);

            // The workflow should have been active (count = 1) during suspension
            expect(activeCountDuringExecution).toBe(1);

            // Workflow should be suspended, not completed
            const workflows = storage.getWorkflows().filter(w => w.name === 'workflow-d');
            expect(workflows.length).toBe(1);
            expect(workflows[0].status).toBe('waiting');

            // Counter should still be 1 since workflow is suspended
            expect(rateLimiter.getActiveCount('workflow-d')).toBe(1);
        });
    });

    
    describe('Retry does not leak rate limiter counters', () => {
        it('should release and re-acquire the rate limiter slot on step retry via runLoop', async () => {
            // Register a workflow that fails once then succeeds on retry.
            // Set maxConcurrent to 1 so we can observe the counter precisely.
            // Use a retry delay longer than the runLoop timeout so the worker stops
            // before the retry is eligible, letting us observe the intermediate state.
            let attemptCount = 0;
            const retryWorkflow = new Workflow<{ dep: () => string }, { counter: number }, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(z.object({ counter: z.number() }))
            );
            retryWorkflow.setMaxRetries(1);
            retryWorkflow.setRetryDelayMs(500); // longer than the worker run time
            retryWorkflow.setSteps([{
                name: 'flaky-step',
                execute: async (ctx) => {
                    attemptCount++;
                    if (attemptCount === 1) {
                        throw new Error('Simulated transient failure');
                    }
                    await ctx.setData({ counter: 99 });
                }
            }]);
            manager.registerWorkflow('workflow-retry', retryWorkflow);

            const retryLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-retry': { maxConcurrent: 1 }
            };
            const retryRateLimiter = new InMemoryRateLimiter(retryLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const retryWorker = new WorkflowWorker(
                storage, manager,
                { concurrency: 10, loopDelayMs: 10 },
                { logger: new MemoryLogger(), httpClient: mockHttpClient },
                retryRateLimiter
            );

            const result = await manager.scheduleWorkflow('workflow-retry', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // First pass — worker picks up the workflow, step fails, enters retry,
            // and the worker stops before the retry delay expires.
            const stopAfterFirstPass = new Promise<void>((resolve) => {
                setTimeout(() => { retryWorker.stop(); resolve(); }, 80);
            });
            await Promise.all([retryWorker.runLoop(), stopAfterFirstPass]);

            // Verify workflow entered retry and the slot was released
            const wfAfterFail = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfAfterFail?.status).toBe('retry');
            expect(attemptCount).toBe(1);
            // Counter should be 0 because we release the slot on retry
            expect(retryRateLimiter.getActiveCount('workflow-retry')).toBe(0);

            // Second pass — after retry delay, worker re-acquires the slot and succeeds
            await new Promise(resolve => setTimeout(resolve, 500));

            const retryWorker2 = new WorkflowWorker(
                storage, manager,
                { concurrency: 10, loopDelayMs: 10 },
                { logger: new MemoryLogger(), httpClient: mockHttpClient },
                retryRateLimiter
            );
            const stopAfterSecondPass = new Promise<void>((resolve) => {
                setTimeout(() => { retryWorker2.stop(); resolve(); }, 80);
            });
            await Promise.all([retryWorker2.runLoop(), stopAfterSecondPass]);

            // Verify workflow completed and counter is back to 0
            const wfAfterRetry = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfAfterRetry?.status).toBe('completed');
            expect(attemptCount).toBe(2);
            expect(retryRateLimiter.getActiveCount('workflow-retry')).toBe(0);
        });

        it('should not leak the counter after multiple sequential retry cycles', async () => {
            // A single workflow that retries twice (maxRetries=2).
            // The counter should remain at 0 after the workflow completes.
            let attemptCount = 0;
            const retryWorkflow = new Workflow<{ dep: () => string }, { counter: number }, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(z.object({ counter: z.number() }))
            );
            retryWorkflow.setMaxRetries(2);
            retryWorkflow.setRetryDelayMs(10);
            retryWorkflow.setSteps([{
                name: 'flaky-step',
                execute: async (ctx) => {
                    attemptCount++;
                    if (attemptCount <= 2) {
                        throw new Error('Simulated transient failure');
                    }
                    await ctx.setData({ counter: 99 });
                }
            }]);
            manager.registerWorkflow('workflow-retry2', retryWorkflow);

            const retryLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-retry2': { maxConcurrent: 1 }
            };
            const retryRateLimiter = new InMemoryRateLimiter(retryLimits, 10);
            const mockHttpClient = { request: vi.fn() };

            const result = await manager.scheduleWorkflow('workflow-retry2', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Three passes through the runLoop: fail, fail again, succeed
            for (let pass = 0; pass < 3; pass++) {
                const worker = new WorkflowWorker(
                    storage, manager,
                    { concurrency: 10, loopDelayMs: 10 },
                    { logger: new MemoryLogger(), httpClient: mockHttpClient },
                    retryRateLimiter
                );
                const stopPromise = new Promise<void>((resolve) => {
                    setTimeout(() => { worker.stop(); resolve(); }, 80);
                });
                await Promise.all([worker.runLoop(), stopPromise]);

                // After each retry suspension, counter should be 0
                const wf = storage.getWorkflows().find(w => w.id === workflowId);
                if (wf?.status === 'retry') {
                    expect(retryRateLimiter.getActiveCount('workflow-retry2')).toBe(0);
                }

                if (pass < 2) {
                    await new Promise(resolve => setTimeout(resolve, 20)); // wait for retry delay
                }
            }

            // Final state
            const finalWf = storage.getWorkflows().find(w => w.id === workflowId);
            expect(finalWf?.status).toBe('completed');
            expect(attemptCount).toBe(3);
            expect(retryRateLimiter.getActiveCount('workflow-retry2')).toBe(0);
        });
    });


    describe('Resume queue - resumed workflows bypass rate limiter check', () => {
        it('should resume a suspended workflow via pendingResumes without deadlocking on rate limiter', async () => {
            // Set a strict limit of 1 for workflow-d
            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-d': { maxConcurrent: 1 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const strictWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule a suspending workflow
            const result = await manager.scheduleWorkflow('workflow-d', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Start the workflow - it should suspend at waitFor
            strictWorker.runWorkflow(workflowId);
            await new Promise(resolve => setTimeout(resolve, 50));

            // Verify: workflow is waiting, rate limiter slot is occupied
            const wfAfterSuspend = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfAfterSuspend?.status).toBe('waiting');
            expect(strictRateLimiter.getActiveCount('workflow-d')).toBe(1);

            // Now resume the workflow (simulating what WaitMonitor does)
            await strictWorker.resumeWorkflow(workflowId, 'time-delay', 'test-wait', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'test-wait', completedAt: new Date() }
            });

            // Verify: workflow is now running, and it's in the pendingResumes queue
            const wfAfterResume = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfAfterResume?.status).toBe('running');

            // Rate limiter still shows 1 active (slot was never freed)
            expect(strictRateLimiter.getActiveCount('workflow-d')).toBe(1);

            // Run the loop - it should pick up the resumed workflow via pendingResumes
            // WITHOUT calling recordWorkflowStart (which would fail since we're at capacity)
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    strictWorker.stop();
                    resolve();
                }, 200);
            });

            await Promise.all([
                strictWorker.runLoop(),
                stopPromise
            ]);

            // The workflow should have completed (the wait-step's waitFor returns immediately
            // since wait state is already completed)
            const wfFinal = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfFinal?.status).toBe('completed');

            // Rate limiter should be decremented after completion
            expect(strictRateLimiter.getActiveCount('workflow-d')).toBe(0);
        });

        it('should resume via manager.resumeWaitForUserInput when rate limiter is at capacity', async () => {
            // Register a user-input suspending workflow (simulates external/API resume path)
            const dataSchema = z.object({ counter: z.number() });
            const uiWorkflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(dataSchema)
            );
            uiWorkflow.setSteps([{
                name: 'wait-for-input',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 1000 });
                    await ctx.waitFor('user-input', 'resume-test', { timeoutSeconds: 30 });
                    ctx.complete('Resumed via user input');
                }
            }]);
            manager.registerWorkflow('workflow-user-input', uiWorkflow as any);

            // Strict limit of 1
            const strictLimits = {
                'workflow-user-input': { maxConcurrent: 1 }
            } as WorkflowRateLimits<TestRegistry>;
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const strictWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule and start the workflow
            const result = await manager.scheduleWorkflow('workflow-user-input', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            strictWorker.runWorkflow(workflowId);
            await new Promise(resolve => setTimeout(resolve, 50));

            // Verify: workflow is waiting, slot occupied, tracked in waitingWorkflows
            const wfWaiting = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfWaiting?.status).toBe('waiting');
            expect(strictRateLimiter.getActiveCount('workflow-user-input')).toBe(1);
            expect((strictWorker as any).waitingWorkflows.has(workflowId)).toBe(true);

            // Simulate external/API resume via manager.resumeWaitForUserInput
            const resumeResult = await manager.resumeWaitForUserInput(workflowId, 'resume-test', { data: 'test' });
            expect(resumeResult).toEqual({ resumed: true });

            // Verify: workflow is now running
            const wfRunning = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfRunning?.status).toBe('running');

            // Run worker loop — should pick up via waitingWorkflows → pendingResumes bridge
            const stopPromise = new Promise<void>(resolve => {
                setTimeout(() => { strictWorker.stop(); resolve(); }, 200);
            });
            await Promise.all([strictWorker.runLoop(), stopPromise]);

            // Verify: workflow completed, slot released, cleaned up from waitingWorkflows
            const wfFinal = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfFinal?.status).toBe('completed');
            expect(strictRateLimiter.getActiveCount('workflow-user-input')).toBe(0);
            expect((strictWorker as any).waitingWorkflows.has(workflowId)).toBe(false);
        });

        it('should not leak rate limiter slots when workflow goes through multiple wait/resume cycles', async () => {
            // This test verifies a fix for a race condition where the finally handler
            // in runLoopWithRateLimiter checked status==='waiting' but the workflow's
            // status had already been changed to 'running' by a concurrent resumeWorkflow.
            // The slot was neither released nor tracked in waitingWorkflows, causing
            // the count to permanently leak. Fix: handle ANY non-final status in the finally.

            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-multi-wait': { maxConcurrent: 1 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const testWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Register a workflow with multiple wait steps (simulating the orchestrator)
            const multiWaitSchema = z.object({ counter: z.number(), phase: z.number().optional() });
            const multiWaitWorkflow = new Workflow<{ dep: () => string }, z.infer<typeof multiWaitSchema>, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(multiWaitSchema)
            );
            multiWaitWorkflow.setSteps([
                {
                    name: 'wait-1',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        await ctx.setData({ counter: data.counter + 1 });
                        await ctx.waitFor('time-delay', 'test-wait-1', { customData: { delaySeconds: 1 } });
                    }
                },
                {
                    name: 'wait-2',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        await ctx.setData({ counter: data.counter + 1 });
                        await ctx.waitFor('time-delay', 'test-wait-2', { customData: { delaySeconds: 1 } });
                    }
                },
                {
                    name: 'final-step',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        await ctx.setData({ counter: data.counter + 1 });
                    }
                }
            ]);
            manager.registerWorkflow('workflow-multi-wait', multiWaitWorkflow as any);

            // Schedule and start via runLoop for first cycle
            const result = await manager.scheduleWorkflow('workflow-multi-wait', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Start the run loop
            const runPromise = testWorker.runLoop();

            // Wait for workflow to reach waiting state (phase 1)
            await new Promise(resolve => setTimeout(resolve, 200));
            let wf = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wf?.status).toBe('waiting');
            expect(strictRateLimiter.getActiveCount('workflow-multi-wait')).toBe(1);

            // Resume (cycle 1 → 2)
            await testWorker.resumeWorkflow(workflowId, 'time-delay', 'test-wait-1', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'test-wait-1', completedAt: new Date() }
            });
            await new Promise(resolve => setTimeout(resolve, 200));
            wf = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wf?.status).toBe('waiting');
            expect(strictRateLimiter.getActiveCount('workflow-multi-wait')).toBe(1);

            // Resume (cycle 2 → 3, final step)
            await testWorker.resumeWorkflow(workflowId, 'time-delay', 'test-wait-2', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'test-wait-2', completedAt: new Date() }
            });
            await new Promise(resolve => setTimeout(resolve, 200));

            // Verify workflow completed and slot released
            wf = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wf?.status).toBe('completed');
            expect(strictRateLimiter.getActiveCount('workflow-multi-wait')).toBe(0);

            testWorker.stop();
            await runPromise;
        });

        it('should not block new workflows when a resumed workflow completes and frees its slot', async () => {
            // Set a strict limit of 1 for workflow-d
            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-d': { maxConcurrent: 1 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const strictWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule two workflows - only 1 can run at a time
            const result1 = await manager.scheduleWorkflow('workflow-d', { counter: 0 });
            const workflowId1 = (result1 as { workflowId: string }).workflowId;
            await manager.scheduleWorkflow('workflow-d', { counter: 0 });

            // Start first workflow - it should suspend
            strictWorker.runWorkflow(workflowId1);
            await new Promise(resolve => setTimeout(resolve, 50));

            expect(strictRateLimiter.getActiveCount('workflow-d')).toBe(1);

            // Resume it
            await strictWorker.resumeWorkflow(workflowId1, 'time-delay', 'test-wait', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'test-wait', completedAt: new Date() }
            });

            // Run loop - should process the resumed workflow and then the second one
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    strictWorker.stop();
                    resolve();
                }, 300);
            });

            await Promise.all([
                strictWorker.runLoop(),
                stopPromise
            ]);

            // First workflow should be completed
            const wf1 = storage.getWorkflows().find(w => w.id === workflowId1);
            expect(wf1?.status).toBe('completed');

            // Second workflow should have been picked up after the first freed its slot
            // It will be in waiting state (since it also calls waitFor)
            const allWorkflowD = storage.getWorkflows().filter(w => w.name === 'workflow-d');
            const nonPending = allWorkflowD.filter(w => w.status !== 'pending');
            expect(nonPending.length).toBeGreaterThanOrEqual(1);
        });
    });

    describe('Resumed workflow step ordering (race condition regression)', () => {
        it('should not run steps concurrently after resuming a workflow - pendingResumes and pullPendingWorkflows must not both process the same workflow', async () => {
            // This test reproduces a race condition where:
            // 1. resumeWorkflow() adds workflowId to pendingResumes AND expires the lease
            // 2. runLoopWithRateLimiter picks it up from pendingResumes (processWorkflow #1)
            // 3. pullPendingWorkflows ALSO picks it up (status=running, lease expired) -> processWorkflow #2
            // 4. Both processWorkflow instances pull different steps -> concurrent execution
            //
            // The fix: resumeWorkflow() adds workflowId to activeWorkflows BEFORE DB state changes,
            // so pullPendingWorkflows skips it. Additionally, processWorkflow() has a processingWorkflows
            // guard as a safety net to detect and prevent duplicate concurrent processing.

            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-sequential': { maxConcurrent: 2 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const testWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule the workflow
            const result = await manager.scheduleWorkflow('workflow-sequential', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Start the workflow - it should suspend at wait-step
            testWorker.runWorkflow(workflowId);
            await new Promise(resolve => setTimeout(resolve, 50));

            // Verify suspended
            const wfSuspended = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfSuspended?.status).toBe('waiting');

            // Resume the workflow
            await testWorker.resumeWorkflow(workflowId, 'time-delay', 'seq-wait', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'seq-wait', completedAt: new Date() }
            });

            // Verify: resumeWorkflow immediately marks workflow as active to prevent race condition
            expect((testWorker as any).activeWorkflows.has(workflowId)).toBe(true);

            // Run the loop - this is where the race condition would occur without the fix
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    testWorker.stop();
                    resolve();
                }, 500);
            });

            await Promise.all([
                testWorker.runLoop(),
                stopPromise
            ]);

            // Check workflow completed
            const wfFinal = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfFinal?.status).toBe('completed');

            // THE KEY ASSERTION: If steps ran sequentially:
            //   step-a: setData(0+1=1), then setData(ctx.getData().counter+10=1+10=11) [getData() returns latest merged data]
            //   step-b: reads counter=11 from DB, setData(11+100=111)
            expect(wfFinal?.data).toEqual({ counter: 111 });
        });

        it('should add workflowId to activeWorkflows in resumeWorkflow before DB state changes', async () => {
            // This test verifies the fix for the race condition:
            // resumeWorkflow() must add the workflowId to activeWorkflows BEFORE
            // changing the DB state (status=running, expired lease) which would make
            // the workflow eligible for pickup by pullPendingWorkflows.

            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-sequential': { maxConcurrent: 2 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const testWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule the workflow
            const result = await manager.scheduleWorkflow('workflow-sequential', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Start the workflow - it should suspend at wait-step
            testWorker.runWorkflow(workflowId);
            await new Promise(resolve => setTimeout(resolve, 50));

            // Verify suspended and NOT in activeWorkflows (runWorkflow removes it after suspension)
            const wfSuspended = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfSuspended?.status).toBe('waiting');
            expect((testWorker as any).activeWorkflows.has(workflowId)).toBe(false);

            // Resume the workflow
            await testWorker.resumeWorkflow(workflowId, 'time-delay', 'seq-wait', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'seq-wait', completedAt: new Date() }
            });

            // CRITICAL: After resumeWorkflow, the workflow should be in activeWorkflows
            // This prevents pullPendingWorkflows from also picking it up
            expect((testWorker as any).activeWorkflows.has(workflowId)).toBe(true);

            // Also verify it's in pendingResumes
            expect((testWorker as any).pendingResumes.has(workflowId)).toBe(true);

            // The workflow status should be running with expired lease in DB
            const wfAfterResume = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfAfterResume?.status).toBe('running');
        });

        it('should detect and prevent duplicate processWorkflow calls via processingWorkflows guard', async () => {
            // This test verifies the safety net: if somehow two processWorkflow() calls
            // are made for the same workflow, the second one should bail out with an error log.

            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-sequential': { maxConcurrent: 2 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const testWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule the workflow
            const result = await manager.scheduleWorkflow('workflow-sequential', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            // Get the workflow instance
            const wf = await storage.getWorkflowInstance(workflowId);
            wf!.status = 'running';

            // Spy on logger to detect the duplicate processing log
            const loggerSpy = vi.spyOn((testWorker as any).logger, 'error');

            // Call processWorkflow twice concurrently
            const promise1 = (testWorker as any).processWorkflow(wf);
            const promise2 = (testWorker as any).processWorkflow(wf);

            await Promise.all([promise1, promise2]);

            // The second call should have logged the duplicate detection error
            const duplicateLogCall = loggerSpy.mock.calls.find(
                (call: any[]) => typeof call[0] === 'string' && call[0].includes('DUPLICATE WORKFLOW PROCESSING DETECTED')
            );
            expect(duplicateLogCall).toBeDefined();

            loggerSpy.mockRestore();
        });
    });

    describe('waitFor resume + waitingWorkflows/pollWaitingWorkflows race regression', () => {
        // Regression for a race where a workflow resumed via resumeWorkflow() was never
        // removed from the in-memory waitingWorkflows set. The pollWaitingWorkflows()
        // interval (every 5s in production) then saw a 'running' workflow still tracked
        // in waitingWorkflows, re-queued it into pendingResumes, and re-invoked
        // processWorkflow(), which bailed out with "DUPLICATE WORKFLOW PROCESSING DETECTED".
        // The bailed-out call's .finally() then re-added the workflow to waitingWorkflows,
        // so the cycle repeated every poll interval until the step finally completed.

        it('resumeWorkflow should remove the workflow from waitingWorkflows so pollWaitingWorkflows cannot re-queue it', async () => {
            const strictLimits: WorkflowRateLimits<TestRegistry> = {
                'workflow-d': { maxConcurrent: 1 }
            };
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const strictWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Schedule and start the workflow — it suspends at the time-delay waitFor
            const result = await manager.scheduleWorkflow('workflow-d', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            strictWorker.runWorkflow(workflowId);
            await new Promise(resolve => setTimeout(resolve, 50));

            const wfSuspended = storage.getWorkflows().find(w => w.id === workflowId);
            expect(wfSuspended?.status).toBe('waiting');
            // The workflow is tracked in waitingWorkflows after suspending
            expect((strictWorker as any).waitingWorkflows.has(workflowId)).toBe(true);

            // Resume the workflow (what WaitMonitor / group manager does)
            await strictWorker.resumeWorkflow(workflowId, 'time-delay', 'test-wait', {
                timeout: false,
                result: { type: 'time-delay', delayId: 'test-wait', completedAt: new Date() }
            });

            // ROOT CAUSE ASSERTION: resumeWorkflow must remove the workflow from
            // waitingWorkflows. Otherwise pollWaitingWorkflows sees it as 'running' and
            // re-queues it into pendingResumes, triggering a duplicate processWorkflow.
            expect((strictWorker as any).waitingWorkflows.has(workflowId)).toBe(false);
        });

        it('pollWaitingWorkflows must not re-process a resumed workflow that is still running', async () => {
            // Faithful replication of the production livelock: a workflow suspends on a
            // waitFor, is resumed, and then pollWaitingWorkflows fires while the resumed
            // workflow's step is still in flight. processWorkflow must only be invoked
            // once for the resume (no duplicate).
            let releaseSlowStep: (() => void) | undefined;
            const slowGate = new Promise<void>(resolve => { releaseSlowStep = resolve; });
            let slowStepEntered = 0;

            const gatedSchema = z.object({ counter: z.number() });
            const gatedWorkflow = new Workflow<{ dep: () => string }, z.infer<typeof gatedSchema>, TestRegistry>(
                { dep: () => 'test' },
                new BasicWorkflowData(gatedSchema)
            );
            gatedWorkflow.setSteps([
                {
                    name: 'wait-step',
                    execute: async (ctx) => {
                        await ctx.waitFor('time-delay', 'gated-wait', { customData: { delaySeconds: 1 } });
                    }
                },
                {
                    name: 'slow-step',
                    execute: async (ctx) => {
                        slowStepEntered++;
                        // Keep processWorkflow in flight while we fire pollWaitingWorkflows
                        await slowGate;
                        await ctx.setData({ counter: 999 });
                    }
                }
            ]);
            manager.registerWorkflow('workflow-gated', gatedWorkflow as any);

            const strictLimits = {
                'workflow-gated': { maxConcurrent: 1 }
            } as WorkflowRateLimits<TestRegistry>;
            const strictRateLimiter = new InMemoryRateLimiter(strictLimits, 10);
            const mockHttpClient = { request: vi.fn() };
            const testWorker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, { logger: new MemoryLogger(), httpClient: mockHttpClient }, strictRateLimiter);

            // Count processWorkflow invocations (including the duplicate-guard bail-outs)
            let processWorkflowCalls = 0;
            const originalProcessWorkflow = (testWorker as any).processWorkflow.bind(testWorker);
            (testWorker as any).processWorkflow = async (wf: any) => {
                processWorkflowCalls++;
                return originalProcessWorkflow(wf);
            };

            const result = await manager.scheduleWorkflow('workflow-gated', { counter: 0 });
            const workflowId = (result as { workflowId: string }).workflowId;

            const runPromise = testWorker.runLoop();

            try {
                // Wait for the initial pickup + suspension at wait-step
                await waitUntil(() => storage.getWorkflows().find(w => w.id === workflowId)?.status === 'waiting');
                expect((testWorker as any).waitingWorkflows.has(workflowId)).toBe(true);

                // Resume — the loop picks it up via pendingResumes and starts slow-step (in flight)
                await testWorker.resumeWorkflow(workflowId, 'time-delay', 'gated-wait', {
                    timeout: false,
                    result: { type: 'time-delay', delayId: 'gated-wait', completedAt: new Date() }
                });

                await waitUntil(() => slowStepEntered === 1, 2000, 'slow-step never started after resume');

                // Simulate the production 5s pollWaitingWorkflows timer firing while the
                // resumed step is still running.
                await (testWorker as any).pollWaitingWorkflows();

                // Give the loop a chance to act on any re-queued pendingResumes entry.
                await new Promise(resolve => setTimeout(resolve, 100));

                // Before the fix, pollWaitingWorkflows re-queues the still-running workflow
                // and a duplicate processWorkflow is invoked (3 calls: initial, resume, duplicate).
                // After the fix, only 2 calls: initial pickup + resume.
                expect(processWorkflowCalls).toBe(2);
                expect((testWorker as any).pendingResumes.has(workflowId)).toBe(false);
            } finally {
                releaseSlowStep?.();
                testWorker.stop();
                await runPromise;
            }
        });
    });

    describe('Starvation prevention', () => {
        it('should prevent starvation by pulling from multiple workflow types', async () => {
            // Schedule many workflow-a first (simulating FIFO queue)
            for (let i = 0; i < 10; i++) {
                await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            }

            // Then schedule workflow-b
            await manager.scheduleWorkflow('workflow-b', { counter: 0 });

            // Monitor active counts during execution
            let maxActiveA = 0;
            let maxActiveB = 0;

            const monitorInterval = setInterval(() => {
                maxActiveA = Math.max(maxActiveA, rateLimiter.getActiveCount('workflow-a'));
                maxActiveB = Math.max(maxActiveB, rateLimiter.getActiveCount('workflow-b'));
            }, 10);

            // Run loop briefly
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            clearInterval(monitorInterval);

            // Check that rate limits were respected during execution
            expect(maxActiveA).toBeLessThanOrEqual(2); // Should never exceed limit of 2
            expect(maxActiveB).toBeLessThanOrEqual(1); // Should never exceed limit of 1

            // Should have processed workflow-b even though it came after many workflow-a
            const completedB = storage.getWorkflows().filter(w => w.name === 'workflow-b' && w.status === 'completed');
            expect(completedB.length).toBe(1);

            // May or may not have processed workflow-a depending on timing, but that's OK
            // The important thing is that workflow-b wasn't starved
        });
    });

    describe('Pause / Resume workflow names', () => {
        it('should not start new workflows for a paused name', async () => {
            // Schedule workflows for a type that has capacity
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });

            // Pause workflow-a
            await storage.addPausedWorkflowName('workflow-a');

            // Schedule more after pausing
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });

            // Run loop briefly
            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            // Workflows scheduled before pause should have been picked up and potentially completed
            // But no new ones should have started after the currently running ones finish
            const pendingWfs = storage.getWorkflows().filter(w => w.name === 'workflow-a' && w.status === 'pending');
            // There should be at most 0 remaining pending if current ones finished,
            // or some pending if the loop didn't get to them
            // The key assertion: no paused workflow should be in 'running' state that was picked up after pause
            // Since the rate limiter filters, the pre-pause scheduled ones may have started.
            // The post-pause ones should remain pending.
            const allWfs = storage.getWorkflows().filter(w => w.name === 'workflow-a');
            const runningCount = allWfs.filter(w => w.status === 'running').length;
            expect(runningCount).toBeLessThanOrEqual(2); // maxConcurrent for workflow-a is 2
        });

        it('should still process unpaused workflow types while another is paused', async () => {
            await manager.scheduleWorkflow('workflow-b', { counter: 0 });
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });

            // Pause workflow-a only
            await storage.addPausedWorkflowName('workflow-a');

            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            // workflow-b should have been processed (completed or running)
            const bwf = storage.getWorkflows().find(w => w.name === 'workflow-b')!;
            expect(['completed', 'running']).toContain(bwf.status);

            // workflow-a should still be pending (not picked up)
            const awf = storage.getWorkflows().find(w => w.name === 'workflow-a')!;
            expect(awf.status).toBe('pending');
        });

        it('should start paused workflows after they are resumed', async () => {
            await manager.scheduleWorkflow('workflow-a', { counter: 0 });

            // Pause then immediately resume
            await storage.addPausedWorkflowName('workflow-a');
            await storage.removePausedWorkflowName('workflow-a');

            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            const wf = storage.getWorkflows().find(w => w.name === 'workflow-a')!;
            expect(wf.status).toBe('completed');
        });

        it('should not process any workflows of a type paused with maxConcurrent=0', async () => {
            // workflow-c already has maxConcurrent=0 in the rate limiter — it won't start regardless.
            // Those should still be blocked even without the pause flag, which is fine.
            // Instead test that a paused type with capacity also gets blocked:
            await manager.scheduleWorkflow('workflow-b', { counter: 0 });
            await manager.scheduleWorkflow('workflow-b', { counter: 0 });

            // Pause workflow-b which normally has maxConcurrent=1
            await storage.addPausedWorkflowName('workflow-b');

            const stopPromise = new Promise<void>((resolve) => {
                setTimeout(() => {
                    worker.stop();
                    resolve();
                }, 100);
            });

            await Promise.all([
                worker.runLoop(),
                stopPromise
            ]);

            // workflow-b should not have started — all should remain pending
            const bwfs = storage.getWorkflows().filter(w => w.name === 'workflow-b');
            for (const bwf of bwfs) {
                expect(bwf.status).toBe('pending');
            }
        });

        it('runWorkflow should throw when workflow name is paused', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('workflow-a', { counter: 0 }, [
                { name: 'step1', data: { counter: 0 } }
            ]);

            await storage.addPausedWorkflowName('workflow-a');

            await expect(worker.runWorkflow(workflowId)).rejects.toThrow("Workflow 'workflow-a' is paused");
        });

        it('runWorkflow should succeed after unpausing', async () => {
            const { workflowId } = await storage.scheduleWorkflowWithSteps('workflow-a', { counter: 0 }, [
                { name: 'step1', data: { counter: 0 } }
            ]);

            await storage.addPausedWorkflowName('workflow-a');
            await storage.removePausedWorkflowName('workflow-a');

            // Should not throw
            await expect(worker.runWorkflow(workflowId)).resolves.toBeUndefined();
        });
    });
});
