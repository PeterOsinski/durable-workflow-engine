import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { Logger } from '../utils/logger';

describe('WorkflowManager', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger() });
    });

    it('should register a workflow successfully', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([
            { name: 'step1', execute: async () => { } },
            { name: 'step2', execute: async () => { } }
        ]);

        expect(() => manager.registerWorkflow('test-workflow', workflow)).not.toThrow();
    });

    it('should throw error for duplicate workflow names', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);
        expect(() => manager.registerWorkflow('test-workflow', workflow)).toThrow();
    });

    it('should validate unique step names', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([
            { name: 'step1', execute: async () => { } },
            { name: 'step1', execute: async () => { } }
        ]);

        expect(() => manager.registerWorkflow('test-workflow', workflow)).toThrow();
    });

    it('should validate timeout is not negative', () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([
            { name: 'step1', timeoutSeconds: -1, execute: async () => { } }
        ]);

        expect(() => manager.registerWorkflow('test-workflow', workflow)).toThrow();
    });

    it('should schedule a workflow successfully', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);
        const result = await manager.scheduleWorkflow('test-workflow', {});

        expect(result).toHaveProperty('workflowId');
        expect(storage.getWorkflows()).toHaveLength(1);
        expect(storage.getWorkflows()[0].name).toBe('test-workflow');
    });

    it('should return error for unknown workflow', async () => {
        //@ts-expect-error
        const result = manager.scheduleWorkflow('unknown-workflow');

        await expect(result).rejects.toThrow('workflow not found (unknown-workflow) - register workflow first')
    });

    it('should pass executeAfter option to storage', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);

        const executeAfter = new Date(Date.now() + 60000); // 1 minute from now
        const result = await manager.scheduleWorkflow('test-workflow', {}, { executeAfter });

        expect(result).toHaveProperty('workflowId');
        // Verify the workflow was stored with executeAfter
        const storedWorkflow = storage.getWorkflows().find(w => w.id === (result as { workflowId: string }).workflowId);
        expect(storedWorkflow?.executeAfter).toEqual(executeAfter);
    });
});

describe('resumeWaitForUserInput', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new Logger() });
    });

    async function createWaitingWorkflow(waitId: string, waitType = 'user-input' as string) {
        const result = await storage.scheduleWorkflowWithSteps(
            'test-workflow',
            { result: null },
            [{ name: 'wait-step', data: { result: null } }]
        );
        const workflowId = result.workflowId;
        await storage.updateWorkflowStatus(workflowId, 'waiting');
        await storage.createWaitState(workflowId, {
            type: waitType,
            id: waitId,
            options: {}
        });
        return workflowId;
    }

    it('should return error when workflow not found', async () => {
        const result = await manager.resumeWaitForUserInput('nonexistent', 'test-wait', { approved: true });
        expect(result).toEqual({ error: 'Workflow nonexistent not found' });
    });

    it('should return error when workflow is not in waiting status', async () => {
        const { workflowId } = await storage.scheduleWorkflowWithSteps(
            'test-workflow',
            {},
            [{ name: 'step1', data: {} }]
        );
        const result = await manager.resumeWaitForUserInput(workflowId, 'test-wait', { approved: true });
        expect(result).toEqual({ error: `Workflow ${workflowId} is not in waiting status (current: pending)` });
    });

    it('should return error when workflow has no wait state', async () => {
        const { workflowId } = await storage.scheduleWorkflowWithSteps(
            'test-workflow',
            {},
            [{ name: 'step1', data: {} }]
        );
        await storage.updateWorkflowStatus(workflowId, 'waiting');
        const result = await manager.resumeWaitForUserInput(workflowId, 'test-wait', { approved: true });
        expect(result).toEqual({ error: `Workflow ${workflowId} has no active wait state` });
    });

    it('should return error when waitId does not match', async () => {
        const workflowId = await createWaitingWorkflow('correct-wait');
        const result = await manager.resumeWaitForUserInput(workflowId, 'wrong-wait', { approved: true });
        expect(result).toEqual({ error: `Workflow ${workflowId} is not waiting for user-input 'wrong-wait' (waiting for: user-input/correct-wait)` });
    });

    it('should return error when wait type is not user-input', async () => {
        const workflowId = await createWaitingWorkflow('test-wait', 'external-api');
        const result = await manager.resumeWaitForUserInput(workflowId, 'test-wait', { approved: true });
        expect(result).toEqual({ error: `Workflow ${workflowId} is not waiting for user-input 'test-wait' (waiting for: external-api/test-wait)` });
    });

    it('should update wait state to completed with result data', async () => {
        const workflowId = await createWaitingWorkflow('submit-approval');

        const result = await manager.resumeWaitForUserInput(workflowId, 'submit-approval', { approved: true, by: 'user@example.com' });

        expect(result).toEqual({ resumed: true });

        const waitState = await storage.getWaitState(workflowId);
        expect(waitState).toBeDefined();
        expect(waitState!.status).toBe('completed');
        expect(waitState!.result).toEqual({
            timeout: false,
            result: {
                type: 'user-input',
                inputId: 'submit-approval',
                data: { approved: true, by: 'user@example.com' }
            }
        });
        expect(waitState!.completedAt).toBeInstanceOf(Date);
    });

    it('should transition workflow from waiting to running', async () => {
        const workflowId = await createWaitingWorkflow('event-x');

        const result = await manager.resumeWaitForUserInput(workflowId, 'event-x', { payload: 'hello' });

        expect(result).toEqual({ resumed: true });

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('running');
    });

    it('should expire workflow lease so worker picks it up', async () => {
        const workflowId = await createWaitingWorkflow('event-y');

        await manager.resumeWaitForUserInput(workflowId, 'event-y', { key: 'val' });

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.leasedUntil).toBeDefined();
        expect(wf.leasedUntil!.getTime()).toBeLessThan(Date.now());
    });

    it('should reset waiting steps to running with expired lease', async () => {
        const workflowId = await createWaitingWorkflow('step-reset-test');

        const steps = await storage.getWorkflowSteps(workflowId);
        for (const step of steps) {
            await storage.updateStepStatus(step.id, 'waiting');
        }

        await manager.resumeWaitForUserInput(workflowId, 'step-reset-test', { approved: true });

        const updatedSteps = await storage.getWorkflowSteps(workflowId);
        for (const step of updatedSteps) {
            expect(step.status).toBe('running');
            expect(step.leasedUntil).toBeDefined();
            expect(step.leasedUntil!.getTime()).toBeLessThan(Date.now());
        }
    });
});
