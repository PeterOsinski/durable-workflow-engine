import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - Helper Methods', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
    });

    it('should handle complete helper method', async () => {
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
                name: 'complete-step',
                execute: async (ctx) => {
                    await ctx.complete('Custom completion message', { extra: 'data' });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.statusMessages).toBe('Custom completion message');
        expect(wf.statusData).toEqual({ extra: 'data' });

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('completed');
        expect(steps[0].statusMessages).toBe('Custom completion message');
        expect(steps[0].statusData).toEqual({ extra: 'data' });
    });

    it('should handle abort helper method', async () => {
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
                name: 'abort-step',
                execute: async (ctx) => {
                    await ctx.abort('Workflow aborted', { reason: 'user request' });
                }
            },
            {
                name: 'should-not-run',
                execute: async (ctx) => {
                    // This should not execute
                    ctx.setData({ counter: 999 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('aborted');
        expect(wf.statusMessages).toBe('Workflow aborted');
        expect(wf.statusData).toEqual({ reason: 'user request' });

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('aborted');
        expect(steps[0].statusMessages).toBe('Workflow aborted');
        expect(steps[0].statusData).toEqual({ reason: 'user request' });

        // Check that remaining steps were aborted
        const abortedSteps = steps.filter(s => s.status === 'aborted');
        expect(abortedSteps.length).toBe(2)
    });

    it('should respect helper method precedence - same method calls', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'precedence-step',
                execute: async (ctx) => {
                    // Call error twice - only first should take effect
                    await ctx.error('First error', { attempt: 1 });
                    await ctx.error('Second error', { attempt: 2 });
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
        expect(steps[0].statusMessages).toBe('First error'); // Only first call should take effect
        expect(steps[0].statusData).toEqual({ attempt: 1 });
    });

    it('should respect helper method precedence - different method calls', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'precedence-step',
                execute: async (ctx) => {
                    // Call complete first, then error - complete should win
                    await ctx.complete('Completed successfully', { result: 'done' });
                    await ctx.error('This should be ignored', { ignored: true });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.statusMessages).toBe('Completed successfully');
        expect(wf.statusData).toEqual({ result: 'done' });

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('completed');
        expect(steps[0].statusMessages).toBe('Completed successfully');
        expect(steps[0].statusData).toEqual({ result: 'done' });
    });

    it('should handle helper method data parameter', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([
            {
                name: 'data-step',
                execute: async (ctx) => {
                    await ctx.error('Error with complex data', {
                        userId: 123,
                        timestamp: '2023-01-01T00:00:00Z',
                        metadata: { source: 'test', severity: 'high' },
                        nested: { deep: { value: 'test' } }
                    });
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
        expect(steps[0].statusMessages).toBe('Error with complex data');
        expect(steps[0].statusData).toEqual({
            userId: 123,
            timestamp: '2023-01-01T00:00:00Z',
            metadata: { source: 'test', severity: 'high' },
            nested: { deep: { value: 'test' } }
        });
    });

    it('should propagate workflow abortion to remaining steps', async () => {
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
                name: 'first-step',
                execute: async (ctx) => {
                    ctx.setData({ counter: 1 });
                }
            },
            {
                name: 'abort-step',
                execute: async (ctx) => {
                    await ctx.abort('Aborting workflow', { abortReason: 'test' });
                }
            },
            {
                name: 'should-be-aborted',
                execute: async (ctx) => {
                    // This should not run
                    ctx.setData({ counter: 999 });
                }
            },
            {
                name: 'also-should-be-aborted',
                execute: async (ctx) => {
                    // This should also not run
                    ctx.setData({ counter: 888 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('aborted');
        expect(wf.statusMessages).toBe('Aborting workflow');
        expect(wf.statusData).toEqual({ abortReason: 'test' });

        const steps = storage.getSteps();
        expect(steps.length).toBe(4);

        // First step should complete
        const firstStep = steps.find(s => s.stepName === 'first-step')!;
        expect(firstStep.status).toBe('completed');

        // Abort step should be aborted (since it called abort)
        const abortStep = steps.find(s => s.stepName === 'abort-step')!;
        expect(abortStep.status).toBe('aborted');
        expect(abortStep.statusMessages).toBe('Aborting workflow');

        // Remaining steps should be aborted
        const remainingSteps = steps.filter(s => ['should-be-aborted', 'also-should-be-aborted'].includes(s.stepName));
        expect(remainingSteps.length).toBe(2);
        remainingSteps.forEach(step => {
            expect(step.status).toBe('aborted');
            // Aborted steps don't get specific status messages, the abort reason is at workflow level
            expect(step.statusMessages).toBeUndefined();
            expect(step.statusData).toBeUndefined();
        });

        // Data should only reflect first step
        expect(wf.data).toEqual({ counter: 1 });
    });
});
