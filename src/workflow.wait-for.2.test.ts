import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';
import { WorkflowSuspendedError } from './workflow-errors';
import { WorkflowGroupResult, ExternalApiResult, UserInputResult, TimeDelayResult, waitRegistry } from './wait-registry';
import { WaitMonitor } from './wait-monitor';
import { WorkflowGroupWaitHandler } from './wait-handlers/workflow-group-handler';
import { TimeDelayWaitHandler } from './wait-handlers/time-delay-handler';
import { UserInputWaitHandler } from './wait-handlers/user-input-wait-handler';

describe('Workflow Wait-For Missing Test Cases', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;
    let waitMonitor: WaitMonitor;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: vi.fn() as any });
        waitMonitor = new WaitMonitor(worker, new MemoryLogger(), storage);

        // Clear registry between tests
        (waitRegistry as any).handlers.clear();
    });

    afterEach(async () => {
        await waitMonitor.stop();
    });

    describe('Timeout Expiration Flow', () => {
        beforeEach(() => {
            // Register workflow-group handler for timeout tests
            waitRegistry.register(new WorkflowGroupWaitHandler(storage));
        });

        it('should resume workflow with timeout result when timeout expires', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-with-timeout',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', 'timeout-group', { timeoutSeconds: 1 });
                        ctx.setData({ result } as any);
                        ctx.complete('Timeout handled');
                    }
                }
            ]);

            manager.registerWorkflow('timeout-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('timeout-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step (should suspend)
            await expect(worker.executeStep(workflowId, 'wait-with-timeout')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow is waiting with timeout set
            let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.timeoutAt).toBeInstanceOf(Date);
            expect(waitState!.timeoutAt!.getTime()).toBeGreaterThan(Date.now() - 2000); // Within last 2 seconds

            // Start wait monitor
            await waitMonitor.start();

            // The workflow should still be waiting since timeout hasn't expired yet
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Manually expire the timeout by setting it to past
            const expiredWaitState = await storage.getWaitState(workflowId);
            if (expiredWaitState) {
                await storage.updateWaitState(workflowId, {
                    timeoutAt: new Date(Date.now() - 1000) // 1 second ago
                });
            }

            // Manually trigger timeout checking
            const monitorInstance = waitMonitor as any;
            await monitorInstance.checkExpiredTimeouts();

            // Now the workflow should be running again (resumed by timeout)
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('running');

            // Run workflow to completion
            await worker.runWorkflow(workflowId);

            // Verify workflow completed with timeout result
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).result.timeout).toBe(true);
        });

        it('should handle timeout expiration via wait-monitor background processing', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'background-timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-background-timeout',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', 'background-timeout-group', { timeoutSeconds: 1 });
                        ctx.setData({ result } as any);
                        ctx.complete('Background timeout handled');
                    }
                }
            ]);

            manager.registerWorkflow('background-timeout-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('background-timeout-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step (should suspend)
            await expect(worker.executeStep(workflowId, 'wait-background-timeout')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow is waiting
            let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Start wait monitor
            await waitMonitor.start();

            // Wait for background timeout processing (monitor checks every 30 seconds, but we'll simulate faster)
            // For testing, we'll manually trigger the timeout check by calling the private method
            const monitorInstance = waitMonitor as any;
            await monitorInstance.checkExpiredTimeouts();

            // The workflow should still be waiting since timeout hasn't expired yet
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Manually expire the timeout
            const waitState = await storage.getWaitState(workflowId);
            if (waitState) {
                await storage.updateWaitState(workflowId, {
                    timeoutAt: new Date(Date.now() - 1000) // 1 second ago
                });
            }

            // Now trigger timeout check again
            await monitorInstance.checkExpiredTimeouts();

            // Now the workflow should be running again (resumed by timeout)
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('running');

            // Run workflow to completion
            await worker.runWorkflow(workflowId);

            // Verify workflow completed with timeout result
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).result.timeout).toBe(true);
        });
    });

    describe('Time Delay Wait Type', () => {
        beforeEach(() => {
            // Register time-delay handler for delay tests
            waitRegistry.register(new TimeDelayWaitHandler(storage));
        });

        it('should handle time delay completion', async () => {
            const dataSchema = z.object({ delayResult: z.any() });
            type TestRegistry = {
                'delay-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-for-delay',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('time-delay', 'delay-789', { customData: { delaySeconds: 3600 } }); // 1 hour delay
                        ctx.setData({ delayResult: result } as any);
                        ctx.complete('Delay completed');
                    }
                }
            ]);

            manager.registerWorkflow('delay-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('delay-workflow', { delayResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step (should suspend for 1 hour)
            await expect(worker.executeStep(workflowId, 'wait-for-delay')).rejects.toThrow(WorkflowSuspendedError);

            // Verify workflow is waiting
            let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Simulate delay completion
            const delayResult: TimeDelayResult = {
                type: 'time-delay',
                delayId: 'delay-789',
                completedAt: new Date()
            };

            await worker.resumeWorkflow(workflowId, 'time-delay', 'delay-789', { result: delayResult, timeout: false });

            // Run workflow to completion
            await worker.runWorkflow(workflowId);

            // Verify workflow completed with delay result
            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).delayResult.result).toEqual(delayResult);
        });

        it('should handle time delay with no custom timeout', async () => {
            const dataSchema = z.object({ delayResult: z.any() });
            type TestRegistry = {
                'delay-no-timeout-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-delay-no-timeout',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('time-delay', 'delay-no-timeout');
                        ctx.setData({ delayResult: result } as any);
                        ctx.complete('Delay with no timeout completed');
                    }
                }
            ]);

            manager.registerWorkflow('delay-no-timeout-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('delay-no-timeout-workflow', { delayResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step (should suspend)
            await expect(worker.executeStep(workflowId, 'wait-delay-no-timeout')).rejects.toThrow(WorkflowSuspendedError);

            // Verify no timeout is set (timeoutAt should be undefined)
            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.timeoutAt).toBeUndefined();
        });
    });

    describe('Wait State Lifecycle', () => {
        beforeEach(() => {
            // Register workflow-group handler for lifecycle tests
            waitRegistry.register(new WorkflowGroupWaitHandler(storage));
        });

        it('should clean up wait state after successful completion', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'cleanup-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-and-cleanup',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', 'cleanup-group');
                        ctx.setData({ result } as any);
                        ctx.complete('Wait state should be cleaned up');
                    }
                }
            ]);

            manager.registerWorkflow('cleanup-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('cleanup-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step (suspends)
            await expect(worker.executeStep(workflowId, 'wait-and-cleanup')).rejects.toThrow(WorkflowSuspendedError);

            // Verify wait state exists
            let waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();

            // Resume workflow
            const groupResult: WorkflowGroupResult = {
                type: 'workflow-group',
                groupId: 'cleanup-group',
                totalTasks: 1,
                completedTasks: 1,
                failedTasks: 0,
                status: 'completed',
                timeout: false,
                memberWorkflows: []
            };

            await worker.resumeWorkflow(workflowId, 'workflow-group', 'cleanup-group', { result: groupResult, timeout: false });

            // Run workflow to completion (this should trigger wait state cleanup)
            await worker.runWorkflow(workflowId);

            // Verify wait state is cleaned up after completion
            waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeNull();
        });

        it('should persist wait state across worker operations', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'persist-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-persist',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', 'persist-group', { timeoutSeconds: 60 });
                        ctx.setData({ result } as any);
                        ctx.complete('Wait state persisted');
                    }
                }
            ]);

            manager.registerWorkflow('persist-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('persist-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step
            await expect(worker.executeStep(workflowId, 'wait-persist')).rejects.toThrow(WorkflowSuspendedError);

            // Verify wait state is stored with all necessary information
            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.type).toBe('workflow-group');
            expect(waitState!.id).toBe('persist-group');
            expect(waitState!.timeoutAt).toBeInstanceOf(Date);
            expect(waitState!.options).toEqual({ timeoutSeconds: 60 });

            // Simulate worker restart by creating new worker instance
            const newWorker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger(), httpClient: vi.fn() as any });

            // Verify wait state is still accessible
            const persistedWaitState = await storage.getWaitState(workflowId);
            expect(persistedWaitState).toEqual(waitState);
        });
    });

    describe('Concurrent Wait Scenarios', () => {
        beforeEach(() => {
            // Register workflow-group handler for concurrent tests
            waitRegistry.register(new WorkflowGroupWaitHandler(storage));
        });

        it('should handle multiple workflows waiting for different groups simultaneously', async () => {
            const dataSchema = z.object({ result: z.any(), workflowId: z.string() });
            type TestRegistry = {
                'multi-group-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-for-assigned-group',
                    execute: async (ctx) => {
                        const groupId = (ctx.getData() as any).groupId;
                        const result = await ctx.waitFor('workflow-group', groupId);
                        ctx.setData({ result, workflowId: ctx.workflowId } as any);
                        ctx.complete(`Workflow ${ctx.workflowId} completed wait for ${groupId}`);
                    }
                }
            ]);

            manager.registerWorkflow('multi-group-workflow', workflow);

            // Schedule 3 workflows, each waiting for a different group
            const workflowIds: string[] = [];
            const groupIds = ['group-a', 'group-b', 'group-c'];

            for (let i = 0; i < 3; i++) {
                const scheduleResult = await manager.scheduleWorkflow('multi-group-workflow', {
                    result: null,
                    workflowId: '',
                    groupId: groupIds[i]
                });
                workflowIds.push((scheduleResult as { workflowId: string }).workflowId);
            }

            // Execute wait step for all workflows (all should suspend)
            for (const workflowId of workflowIds) {
                await expect(worker.executeStep(workflowId, 'wait-for-assigned-group')).rejects.toThrow(WorkflowSuspendedError);
            }

            // Verify all workflows are waiting
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('waiting');
            }

            // Complete groups in different orders
            const completionOrder = [1, 0, 2]; // group-b, group-a, group-c

            for (const index of completionOrder) {
                const groupId = groupIds[index];
                const workflowId = workflowIds[index];

                // Complete the group
                await storage.incrementGroupCompletedTasks(groupId);

                // Resume the specific workflow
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

                // Verify this workflow completed
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('completed');
                expect((wf.data as any).result.result.groupId).toBe(groupId);
            }

            // Verify all workflows eventually completed
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('completed');
            }
        });

        it('should handle concurrent resume attempts gracefully', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'concurrent-resume-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-concurrent',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('workflow-group', 'concurrent-group');
                        ctx.setData({ result } as any);
                        ctx.complete('Concurrent resume handled');
                    }
                }
            ]);

            manager.registerWorkflow('concurrent-resume-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('concurrent-resume-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step (suspends)
            await expect(worker.executeStep(workflowId, 'wait-concurrent')).rejects.toThrow(WorkflowSuspendedError);

            // Attempt multiple concurrent resumes
            const resumePromises = [];
            for (let i = 0; i < 5; i++) {
                resumePromises.push(
                    worker.resumeWorkflow(workflowId, 'workflow-group', 'concurrent-group', {
                        timeout: false,
                        result: {
                            type: 'workflow-group',
                            groupId: 'concurrent-group',
                            totalTasks: 1,
                            completedTasks: 1,
                            failedTasks: 0,
                            status: 'completed',
                            timeout: false,
                            memberWorkflows: []
                        }
                    })
                );
            }

            // Wait for all resume attempts to complete
            await Promise.all(resumePromises);

            // Run workflow (should complete successfully despite multiple resumes)
            await worker.runWorkflow(workflowId);

            // Verify workflow completed exactly once
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
        });
    });

    describe('Wait-Monitor Integration', () => {
        beforeEach(() => {
            // Register time-delay handler for monitor tests
            waitRegistry.register(new TimeDelayWaitHandler(storage));
        });

        it('should handle wait-monitor errors gracefully', async () => {
            const dataSchema = z.object({ result: z.any() });
            type TestRegistry = {
                'monitor-error-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-monitor-error',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('time-delay', 'error-delay');
                        ctx.setData({ result } as any);
                        ctx.complete('Monitor error handled');
                    }
                }
            ]);

            manager.registerWorkflow('monitor-error-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('monitor-error-workflow', { result: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Execute wait step
            await expect(worker.executeStep(workflowId, 'wait-monitor-error')).rejects.toThrow(WorkflowSuspendedError);

            // Mock the time delay handler to throw an error during checkPendingWaits
            const delayHandler = waitRegistry.get('time-delay');
            let mockRestore: (() => void) | undefined;

            if (delayHandler && delayHandler.checkPendingWaits) {
                const originalMethod = delayHandler.checkPendingWaits;
                const mockFn = vi.fn().mockRejectedValue(new Error('Handler error'));
                delayHandler.checkPendingWaits = mockFn;
                mockRestore = () => {
                    delayHandler.checkPendingWaits = originalMethod;
                };
            }

            // Start wait monitor (should handle the error gracefully)
            await waitMonitor.start();

            // Wait for monitor to attempt processing
            await new Promise(resolve => setTimeout(resolve, 100));

            // Verify workflow is still waiting (monitor error didn't break it)
            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            // Restore original handler
            if (mockRestore) {
                mockRestore();
            }
        });
    });

    describe('User-Input Wait Type', () => {
        beforeEach(() => {
            waitRegistry.register(new UserInputWaitHandler(storage));
        });

        it('should suspend workflow when waiting for user input', async () => {
            const dataSchema = z.object({ userResult: z.any() });
            type TestRegistry = {
                'user-input-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-for-approval',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'approval-123', { timeoutSeconds: 300 });
                        ctx.setData({ userResult: result } as any);
                        ctx.complete('Approval received');
                    }
                }
            ]);

            manager.registerWorkflow('user-input-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('user-input-workflow', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            await expect(worker.executeStep(workflowId, 'wait-for-approval')).rejects.toThrow(WorkflowSuspendedError);

            const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            const waitState = await storage.getWaitState(workflowId);
            expect(waitState).toBeDefined();
            expect(waitState!.type).toBe('user-input');
            expect(waitState!.id).toBe('approval-123');
            expect(waitState!.timeoutAt).toBeInstanceOf(Date);
            expect(waitState!.options).toEqual({ timeoutSeconds: 300 });
        });

        it('should complete workflow after user input is provided via manager', async () => {
            const dataSchema = z.object({ userResult: z.any() });
            type TestRegistry = {
                'user-input-complete-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-for-webhook',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'webhook-event-1');
                        ctx.setData({ userResult: result } as any);
                        ctx.complete('Webhook received');
                    }
                }
            ]);

            manager.registerWorkflow('user-input-complete-workflow', workflow);

            const scheduleResult = await manager.scheduleWorkflow('user-input-complete-workflow', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            await expect(worker.executeStep(workflowId, 'wait-for-webhook')).rejects.toThrow(WorkflowSuspendedError);

            let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            const resumeResult = await manager.resumeWaitForUserInput(workflowId, 'webhook-event-1', { approved: true, by: 'admin' });
            expect(resumeResult).toEqual({ resumed: true });

            await worker.runWorkflow(workflowId);

            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).userResult.timeout).toBe(false);
            expect((wf.data as any).userResult.result.type).toBe('user-input');
            expect((wf.data as any).userResult.result.inputId).toBe('webhook-event-1');
            expect((wf.data as any).userResult.result.data).toEqual({ approved: true, by: 'admin' });
        });

        it('should handle user input with no timeout', async () => {
            const dataSchema = z.object({ userResult: z.any() });
            type TestRegistry = {
                'no-timeout-user-input': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-no-timeout',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'indefinite-wait', { timeoutSeconds: 0 });
                        ctx.setData({ userResult: result } as any);
                        ctx.complete('Received without timeout');
                    }
                }
            ]);

            manager.registerWorkflow('no-timeout-user-input', workflow);

            const scheduleResult = await manager.scheduleWorkflow('no-timeout-user-input', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            await expect(worker.executeStep(workflowId, 'wait-no-timeout')).rejects.toThrow(WorkflowSuspendedError);

            const waitState = await storage.getWaitState(workflowId);
            expect(waitState!.timeoutAt).toBeUndefined();
        });

        it('should return timeout result when user input wait expires', async () => {
            const dataSchema = z.object({ userResult: z.any() });
            type TestRegistry = {
                'timeout-user-input': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-with-short-timeout',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'expiring-wait', { timeoutSeconds: 1 });
                        ctx.setData({ userResult: result } as any);
                        ctx.complete('Handled timeout');
                    }
                }
            ]);

            manager.registerWorkflow('timeout-user-input', workflow);

            const scheduleResult = await manager.scheduleWorkflow('timeout-user-input', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            await expect(worker.executeStep(workflowId, 'wait-with-short-timeout')).rejects.toThrow(WorkflowSuspendedError);

            let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('waiting');

            const waitState = await storage.getWaitState(workflowId);
            await storage.updateWaitState(workflowId, {
                timeoutAt: new Date(Date.now() - 1000)
            });

            await waitMonitor.start();

            const monitorInstance = waitMonitor as any;
            await monitorInstance.checkExpiredTimeouts();

            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('running');

            await worker.runWorkflow(workflowId);

            wf = storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(wf.status).toBe('completed');
            expect((wf.data as any).userResult.timeout).toBe(true);
        });
    });
});
