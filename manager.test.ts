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
