import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';

describe('WorkflowWorker', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage);
        worker = new WorkflowWorker(storage, manager, { concurrency: 1 });
    });

    it('should process a workflow successfully', async () => {
        const dataSchema = z.object({ counter: z.number() });
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'increment',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    ctx.setData({ counter: data.counter + 1 });
                    return {};
                }
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(JSON.parse(wf.data)).toEqual({ counter: 1 });
    });

    it('should handle step failure', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([
            {
                name: 'failing-step',
                execute: async () => ({ error: true, errorMessage: 'Test failure' })
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed'); // Workflow completes even if steps fail, depending on logic

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
    });

    it('should run example workflow', async () => {
        const dataSchema = z.object({ foo: z.string() });
        const workflow = new Workflow<{ mydep: () => string }, z.infer<typeof dataSchema>>(
            { mydep: () => 'foo' },
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'blah',
                execute: async (ctx) => {
                    if (ctx.getDeps().mydep() === 'foo') {
                        ctx.setData({ foo: 'update' });
                    }
                    return {};
                }
            },
            {
                name: 'blah2',
                execute: async (ctx) => {
                    if (ctx.getData().foo === 'update') {
                        ctx.logger.logger.info("Updated!");
                    }
                    return {};
                }
            },
        ]);

        manager.registerWorkflow('my-workflow-1', workflow);
        const scheduleResult = await manager.scheduleWorkflow('my-workflow-1', { foo: 'asd' });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(JSON.parse(wf.data)).toEqual({ foo: 'update' });
    });
});
