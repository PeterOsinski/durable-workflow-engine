import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger } from '../utils/logger';

describe('WorkflowWorker - Basic Workflow Processing', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger(), httpClient: { request: vi.fn() } });
    });

    it('should process a workflow successfully', async () => {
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
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });
});

describe('WorkflowManager - Resume From Step', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger });
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 }, { logger: new Logger(), httpClient: { request: vi.fn() } });
    });

    it('should resume workflow from a specific step and continue execution', async () => {
        const dataSchema = z.object({ counter: z.number(), steps: z.array(z.string()) });
        type TestRegistry = {
            'test-workflow': Workflow<{ dep: () => string }, z.infer<typeof dataSchema>>
        }
        const workflow = new Workflow<{ dep: () => string }, z.infer<typeof dataSchema>, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'step1',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({
                        counter: data.counter + 1,
                        steps: [...data.steps, 'step1']
                    });
                }
            },
            {
                name: 'step2',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({
                        counter: data.counter + 1,
                        steps: [...data.steps, 'step2']
                    });
                }
            },
            {
                name: 'step3',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({
                        counter: data.counter + 1,
                        steps: [...data.steps, 'step3']
                    });
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0, steps: [] });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Run the first step only
        await worker.executeStep(workflowId, 'step1');

        // Check that only step1 completed
        let wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('pending'); // Workflow remains pending after executeStep
        expect(wf.data).toEqual({ counter: 1, steps: ['step1'] });

        // Check step statuses
        const steps = storage.getSteps();
        const step1 = steps.find(s => s.stepName === 'step1');
        const step2 = steps.find(s => s.stepName === 'step2');
        const step3 = steps.find(s => s.stepName === 'step3');
        expect(step1?.status).toBe('completed');
        expect(step2?.status).toBe('pending');
        expect(step3?.status).toBe('pending');

        // Resume from step2
        await manager.resumeFromStep(workflowId, 'step2');

        // Run the workflow again to complete the remaining steps
        await worker.runWorkflow(workflowId);

        // Check that workflow completed with all steps
        wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 3, steps: ['step1', 'step2', 'step3'] });

        // Check all steps completed
        const finalSteps = storage.getSteps();
        const finalStep1 = finalSteps.find(s => s.stepName === 'step1');
        const finalStep2 = finalSteps.find(s => s.stepName === 'step2');
        const finalStep3 = finalSteps.find(s => s.stepName === 'step3');
        expect(finalStep1?.status).toBe('completed');
        expect(finalStep2?.status).toBe('completed');
        expect(finalStep3?.status).toBe('completed');
    });

    it('should throw error for non-existent workflow', async () => {
        await expect(manager.resumeFromStep('non-existent-workflow', 'step1')).rejects.toThrow('Workflow non-existent-workflow not found');
    });

    it('should throw error for non-existent workflow definition', async () => {
        // Create a workflow instance without registering the definition
        const workflowId = 'test-workflow-id';
        storage.createWorkflow({
            id: workflowId,
            name: 'non-existent-workflow',
            status: 'running',
            data: {},
            retryCount: 0,
            retryDelayMs: 1000,
            createdAt: new Date(),
            updatedAt: new Date()
        });

        await expect(manager.resumeFromStep(workflowId, 'step1')).rejects.toThrow('Workflow definition \'non-existent-workflow\' not found');
    });

    it('should throw error for non-existent step in workflow definition', async () => {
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
                name: 'step1',
                execute: async (ctx) => {
                    // Do nothing
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await expect(manager.resumeFromStep(workflowId, 'non-existent-step')).rejects.toThrow('Step \'non-existent-step\' not found in workflow definition \'test-workflow\'');
    });

    it('should reset failed steps when resuming', async () => {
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
                name: 'step1',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            },
            {
                name: 'step2',
                execute: async (ctx) => {
                    throw new Error('Step 2 failed');
                }
            },
            {
                name: 'step3',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                }
            }
        ]);

        workflow.setMaxRetries(0); // Disable retries so workflow fails immediately
        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Run the workflow - it should fail on step2
        await worker.runWorkflow(workflowId);

        let wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('failed');

        // Check step statuses
        const steps = storage.getSteps();
        const step1 = steps.find(s => s.stepName === 'step1');
        const step2 = steps.find(s => s.stepName === 'step2');
        const step3 = steps.find(s => s.stepName === 'step3');
        expect(step1?.status).toBe('completed');
        expect(step2?.status).toBe('failed');
        expect(step3?.status).toBe('aborted');

        // Resume from step2 - should reset step2 and step3 to pending
        await manager.resumeFromStep(workflowId, 'step2');

        // Check that failed/aborted steps were reset
        const resetSteps = storage.getSteps();
        const resetStep2 = resetSteps.find(s => s.stepName === 'step2');
        const resetStep3 = resetSteps.find(s => s.stepName === 'step3');
        expect(resetStep2?.status).toBe('pending');
        expect(resetStep3?.status).toBe('pending');

        // Workflow should be running again
        wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('running');
    });
});
