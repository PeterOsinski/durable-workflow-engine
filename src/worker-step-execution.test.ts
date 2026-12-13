import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow, WorkflowInstance } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowWorker - Step Execution', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new MemoryLogger() });
    });

    it('should execute a single step successfully', async () => {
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
                name: 'increment',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            },
            {
                name: 'multiply',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter * 2 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Execute only the first step
        await worker.executeStep(workflowId, 'increment');

        const wf = storage.getWorkflows()[0];
        expect(wf.data).toEqual({ counter: 1 }); // Only increment step ran

        const steps = storage.getSteps();
        const incrementStep = steps.find(s => s.stepName === 'increment')!;
        const multiplyStep = steps.find(s => s.stepName === 'multiply')!;

        expect(incrementStep.status).toBe('completed');
        expect(multiplyStep.status).toBe('pending'); // Second step not executed
    });

    it('should read back data set within the same step via getData()', async () => {
        const dataSchema = z.object({ counter: z.number(), doubled: z.number() });
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'set-then-read',
                execute: async (ctx) => {
                    await ctx.setData({ counter: 21 });

                    const dataAfterSet = ctx.getData();
                    await ctx.setData({ doubled: dataAfterSet.counter * 2 });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0, doubled: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.executeStep(workflowId, 'set-then-read');

        const wf = storage.getWorkflows()[0];
        expect(wf.data).toEqual({ counter: 21, doubled: 42 });
    });

    it('should handle executeStep with non-existent workflow', async () => {
        await expect(worker.executeStep('non-existent-workflow', 'some-step')).rejects.toThrow('Workflow non-existent-workflow not found');
    });

    it('should handle executeStep with non-existent step', async () => {
        const dataSchema = z.object({});
        type TestRegistry = {
            'test-workflow': Workflow<{}, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>({}, new BasicWorkflowData(dataSchema));
        workflow.setSteps([{ name: 'existing-step', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await expect(worker.executeStep(workflowId, 'non-existent-step')).rejects.toThrow('Step \'non-existent-step\' not found for workflow');
    });

    it('should handle executeStep with non-existent workflow definition', async () => {
        // Create a workflow instance but don't register the definition
        const workflowId = 'test-workflow-id';
        const mockWorkflow: WorkflowInstance = {
            id: workflowId,
            name: 'non-existent-workflow-name',
            status: 'pending',
            data: {},
            retryCount: 0,
            retryDelayMs: 1000,
            createdAt: new Date(),
            updatedAt: new Date()
        };

        // Manually add to storage
        (storage as any).workflows.push(mockWorkflow);

        await expect(worker.executeStep(workflowId, 'some-step')).rejects.toThrow('Workflow definition \'non-existent-workflow-name\' not found');
    });
});
