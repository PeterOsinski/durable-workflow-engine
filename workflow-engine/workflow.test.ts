import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { WorkflowInstance, StepInstance, WorkflowStatus, StepStatus, Workflow } from './workflow';
import { WorkflowStorage } from "./storage/storage";
import { BasicWorkflowData } from "./workflow-data";

// Mock WorkflowStorage
class MockWorkflowStorage implements WorkflowStorage {
    private workflows: WorkflowInstance[] = [];
    private steps: StepInstance[] = [];
    private workflowIdCounter = 1;
    private stepIdCounter = 1;

    async scheduleWorkflow(workflowName: string, initialData: string): Promise<{ workflowId: string }> {
        const id = `wf-${this.workflowIdCounter++}`;
        this.workflows.push({
            id,
            name: workflowName,
            status: 'pending',
            data: initialData,
            createdAt: new Date(),
            updatedAt: new Date()
        });
        return { workflowId: id };
    }

    async pullPendingWorkflows(limit: number): Promise<WorkflowInstance[]> {
        const pending = this.workflows.filter(w => w.status === 'pending').slice(0, limit);
        pending.forEach(w => w.status = 'running');
        return pending;
    }

    async updateWorkflowStatus(workflowId: string, status: WorkflowStatus): Promise<void> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.status = status;
            wf.updatedAt = new Date();
        }
    }

    async updateWorkflowData(workflowId: string, data: string): Promise<void> {
        const wf = this.workflows.find(w => w.id === workflowId);
        if (wf) {
            wf.data = data;
            wf.updatedAt = new Date();
        }
    }

    async pullPendingSteps(workflowId: string, limit: number): Promise<StepInstance[]> {
        const pending = this.steps.filter(s => s.workflowId === workflowId && s.status === 'pending').slice(0, limit);
        pending.forEach(s => s.status = 'running');
        return pending;
    }

    async updateStepStatus(stepId: string, status: StepStatus, data?: string): Promise<void> {
        const step = this.steps.find(s => s.id === stepId);
        if (step) {
            step.status = status;
            if (data !== undefined) {
                step.data = data;
            }
            step.updatedAt = new Date();
        }
    }

    async createStepInstances(workflowId: string, steps: { name: string; data: string }[]): Promise<void> {
        for (const step of steps) {
            this.steps.push({
                id: `step-${this.stepIdCounter++}`,
                workflowId,
                stepName: step.name,
                status: 'pending',
                data: step.data,
                createdAt: new Date(),
                updatedAt: new Date()
            });
        }
    }

    async getWorkflowInstance(workflowId: string): Promise<WorkflowInstance | null> {
        return this.workflows.find(w => w.id === workflowId) || null;
    }

    // Helper methods for testing
    getWorkflows(): WorkflowInstance[] {
        return this.workflows;
    }

    getSteps(): StepInstance[] {
        return this.steps;
    }
}

describe('WorkflowManager', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage);
    });

    it('should register a workflow successfully', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema, {}));
        workflow.setSteps([
            { name: 'step1', execute: async () => ({}) },
            { name: 'step2', execute: async () => ({}) }
        ]);

        expect(() => manager.registerWorkflow('test-workflow', workflow)).not.toThrow();
    });

    it('should throw error for duplicate workflow names', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema, {}));
        workflow.setSteps([{ name: 'step1', execute: async () => ({}) }]);

        manager.registerWorkflow('test-workflow', workflow);
        expect(() => manager.registerWorkflow('test-workflow', workflow)).toThrow();
    });

    it('should validate unique step names', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema, {}));
        workflow.setSteps([
            { name: 'step1', execute: async () => ({}) },
            { name: 'step1', execute: async () => ({}) }
        ]);

        expect(() => manager.registerWorkflow('test-workflow', workflow)).toThrow();
    });

    it('should validate timeout is not negative', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema, {}));
        workflow.setSteps([
            { name: 'step1', timeoutSeconds: -1, execute: async () => ({}) }
        ]);

        expect(() => manager.registerWorkflow('test-workflow', workflow)).toThrow();
    });

    it('should schedule a workflow successfully', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema, {}));
        workflow.setSteps([{ name: 'step1', execute: async () => ({}) }]);

        manager.registerWorkflow('test-workflow', workflow);
        const result = await manager.scheduleWorkflow('test-workflow');

        expect(result).toHaveProperty('workflowId');
        expect(storage.getWorkflows()).toHaveLength(1);
        expect(storage.getWorkflows()[0].name).toBe('test-workflow');
    });

    it('should return error for unknown workflow', async () => {
        const result = await manager.scheduleWorkflow('unknown-workflow');
        expect(result).toHaveProperty('error');
    });
});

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
