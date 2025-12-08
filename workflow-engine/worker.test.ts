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
            new BasicWorkflowData(dataSchema, { counter: 0 })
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
        const scheduleResult = await manager.scheduleWorkflow('test-workflow');
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed');
        expect(JSON.parse(wf.data)).toEqual({ counter: 1 });
    });

    it('should handle step failure', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema, {}));
        workflow.setSteps([
            {
                name: 'failing-step',
                execute: async () => ({ error: true, errorMessage: 'Test failure' })
            }
        ]);

        manager.registerWorkflow('test-workflow', workflow);
        const scheduleResult = await manager.scheduleWorkflow('test-workflow');
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        await worker.runWorkflow(workflowId);

        const wf = storage.getWorkflows()[0];
        expect(wf.status).toBe('completed'); // Workflow completes even if steps fail, depending on logic

        const steps = storage.getSteps();
        expect(steps[0].status).toBe('failed');
    });
});
