import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { Workflow, StepStatus } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { ILogger, MemoryLogger } from './contracts';

describe('WorkflowManager', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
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

    it('stores initial data as the workflow data so a re-scheduled run sees its own counters', async () => {
        // A workflow that re-schedules itself (e.g. document-processing retry) passes the
        // attempt counter through scheduleWorkflow; the new instance must see it in
        // getData(), otherwise the retry can never recognise itself and loops.
        const schema = z.object({ ocrRetryCount: z.number().optional() });
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);
        await manager.scheduleWorkflow('test-workflow', { ocrRetryCount: 1 });

        const scheduled = storage.getWorkflows()[0];
        expect(scheduled.data).toEqual({ ocrRetryCount: 1 });
        expect(scheduled.initialData).toEqual({ ocrRetryCount: 1 });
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

    it('should pass numeric priority option to storage', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);

        const result = await manager.scheduleWorkflow('test-workflow', {}, { priority: 8 });

        expect(result).toHaveProperty('workflowId');
        const storedWorkflow = storage.getWorkflows().find(w => w.id === (result as { workflowId: string }).workflowId);
        expect(storedWorkflow?.priority).toBe(8);
    });

    it('should pass enum priority label option to storage as numeric value', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);

        const result = await manager.scheduleWorkflow('test-workflow', {}, { priority: 'high' });

        expect(result).toHaveProperty('workflowId');
        const storedWorkflow = storage.getWorkflows().find(w => w.id === (result as { workflowId: string }).workflowId);
        expect(storedWorkflow?.priority).toBe(10);
    });

    it('should reject priority out of range', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);

        const result = await manager.scheduleWorkflow('test-workflow', {}, { priority: 11 });
        expect(result).toHaveProperty('error');
    });

    it('should reject invalid priority label', async () => {
        const schema = z.object({});
        const workflow = new Workflow({}, new BasicWorkflowData(schema));
        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);

        manager.registerWorkflow('test-workflow', workflow);

        const result = await manager.scheduleWorkflow('test-workflow', {}, { priority: 'urgent' } as any);
        expect(result).toHaveProperty('error');
    });
});

describe('resumeWaitForUserInput', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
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

    it('should transition waiting step to running status on resume', async () => {
        const workflowId = await createWaitingWorkflow('step-reset-test');

        const stepsBefore = await storage.getWorkflowSteps(workflowId);
        for (const step of stepsBefore) {
            await storage.updateStepStatus(step.id, 'waiting');
        }

        await manager.resumeWaitForUserInput(workflowId, 'step-reset-test', { approved: true });

        const updatedSteps = await storage.getWorkflowSteps(workflowId);
        for (const step of updatedSteps) {
            expect(step.status).toBe('running');
        }
    });
});

describe('abortWorkflow', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
    });

    async function createWaitingWorkflow(waitId = 'test-wait', waitType = 'user-input' as string) {
        const result = await storage.scheduleWorkflowWithSteps(
            'test-workflow',
            { result: null },
            [
                { name: 'wait-step', data: { result: null } },
                { name: 'after-step', data: { result: null } }
            ]
        );
        const workflowId = result.workflowId;
        await storage.updateWorkflowStatus(workflowId, 'waiting');
        await storage.createWaitState(workflowId, {
            type: waitType,
            id: waitId,
            options: {}
        });
        const steps = await storage.getWorkflowSteps(workflowId);
        for (const step of steps) {
            if (step.stepName === 'wait-step') {
                await storage.updateStepStatus(step.id, 'waiting');
            }
        }
        return workflowId;
    }

    it('should throw when workflow not found', async () => {
        await expect(manager.abortWorkflow('nonexistent')).rejects.toThrow('Workflow nonexistent not found');
    });

    it('should throw when workflow is not in waiting status', async () => {
        const { workflowId } = await storage.scheduleWorkflowWithSteps(
            'test-workflow',
            {},
            [{ name: 'step1', data: {} }]
        );
        await expect(manager.abortWorkflow(workflowId)).rejects.toThrow(`Workflow ${workflowId} is not in waiting status (current: pending)`);
    });

    it('should mark workflow aborted, clear wait state and abort remaining steps', async () => {
        const workflowId = await createWaitingWorkflow();

        await manager.abortWorkflow(workflowId);

        const wf = await storage.getWorkflowInstance(workflowId);
        expect(wf!.status).toBe('aborted');
        expect(wf!.statusMessages).toBe('Aborted by user');

        expect(await storage.getWaitState(workflowId)).toBeNull();

        const steps = await storage.getWorkflowSteps(workflowId);
        expect(steps.find(s => s.stepName === 'wait-step')!.status).toBe('aborted');
        expect(steps.find(s => s.stepName === 'after-step')!.status).toBe('aborted');
    });
});

describe('pauseWorkflowName / resumeWorkflowName', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });
    });

    describe('pauseWorkflowName', () => {
        it('should pause a workflow name', async () => {
            await manager.pauseWorkflowName('test-workflow');
            expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(true);
        });

        it('should be idempotent', async () => {
            await manager.pauseWorkflowName('test-workflow');
            await manager.pauseWorkflowName('test-workflow');
            expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(true);
        });

        it('should pause multiple different names', async () => {
            await manager.pauseWorkflowName('workflow-a');
            await manager.pauseWorkflowName('workflow-b');
            expect(await storage.isWorkflowNamePaused('workflow-a')).toBe(true);
            expect(await storage.isWorkflowNamePaused('workflow-b')).toBe(true);
            expect(await storage.isWorkflowNamePaused('workflow-c')).toBe(false);
        });
    });

    describe('resumeWorkflowName', () => {
        it('should resume a paused workflow name', async () => {
            await manager.pauseWorkflowName('test-workflow');
            expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(true);
            await manager.resumeWorkflowName('test-workflow');
            expect(await storage.isWorkflowNamePaused('test-workflow')).toBe(false);
        });

        it('should not throw when resuming a name that is not paused', async () => {
            await expect(manager.resumeWorkflowName('nonexistent')).resolves.toBeUndefined();
        });

        it('should resume one while keeping others paused', async () => {
            await manager.pauseWorkflowName('workflow-a');
            await manager.pauseWorkflowName('workflow-b');
            await manager.resumeWorkflowName('workflow-a');
            expect(await storage.isWorkflowNamePaused('workflow-a')).toBe(false);
            expect(await storage.isWorkflowNamePaused('workflow-b')).toBe(true);
        });
    });

    describe('isWorkflowNamePaused', () => {
        it('should return false for unknown name', async () => {
            expect(await manager.isWorkflowNamePaused('unknown')).toBe(false);
        });

        it('should return true for paused name', async () => {
            await manager.pauseWorkflowName('test-workflow');
            expect(await manager.isWorkflowNamePaused('test-workflow')).toBe(true);
        });

        it('should return false after resume', async () => {
            await manager.pauseWorkflowName('test-workflow');
            await manager.resumeWorkflowName('test-workflow');
            expect(await manager.isWorkflowNamePaused('test-workflow')).toBe(false);
        });
    });

    describe('getPausedWorkflowNames', () => {
        it('should return empty array when nothing is paused', async () => {
            expect(await manager.getPausedWorkflowNames()).toEqual([]);
        });

        it('should return all paused names', async () => {
            await manager.pauseWorkflowName('workflow-b');
            await manager.pauseWorkflowName('workflow-a');
            await manager.pauseWorkflowName('workflow-c');
            expect(await manager.getPausedWorkflowNames()).toEqual(['workflow-a', 'workflow-b', 'workflow-c']);
        });

        it('should reflect changes after resume', async () => {
            await manager.pauseWorkflowName('workflow-a');
            await manager.pauseWorkflowName('workflow-b');
            await manager.resumeWorkflowName('workflow-a');
            expect(await manager.getPausedWorkflowNames()).toEqual(['workflow-b']);
        });
    });
});

describe('retryFailedWorkflows', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: new MemoryLogger() });

        const workflow = new Workflow({}, new BasicWorkflowData(z.object({})));
        workflow.setSteps([
            { name: 'step1', execute: async () => { } },
            { name: 'step2', execute: async () => { } },
            { name: 'step3', execute: async () => { } }
        ]);
        manager.registerWorkflow('test-workflow', workflow);
    });

    async function createFailedWorkflow(name = 'test-workflow', stepStatuses: Record<string, StepStatus> = {}) {
        const { workflowId } = await storage.scheduleWorkflowWithSteps(
            name,
            {},
            [
                { name: 'step1', data: {} },
                { name: 'step2', data: {} },
                { name: 'step3', data: {} }
            ]
        );
        await storage.updateWorkflowStatus(workflowId, 'failed');

        const steps = await storage.getWorkflowSteps(workflowId);
        for (const step of steps) {
            await storage.updateStepStatus(step.id, stepStatuses[step.stepName] ?? 'completed');
        }

        return workflowId;
    }

    async function createAbortedWorkflow(name = 'test-workflow', stepStatuses: Record<string, StepStatus> = {}) {
        const { workflowId } = await storage.scheduleWorkflowWithSteps(
            name,
            {},
            [
                { name: 'step1', data: {} },
                { name: 'step2', data: {} },
                { name: 'step3', data: {} }
            ]
        );
        await storage.updateWorkflowStatus(workflowId, 'aborted');

        const steps = await storage.getWorkflowSteps(workflowId);
        for (const step of steps) {
            await storage.updateStepStatus(step.id, stepStatuses[step.stepName] ?? 'completed');
        }

        return workflowId;
    }

    it('should throw when the workflow definition is not registered', async () => {
        await expect(manager.retryFailedWorkflows({ name: 'unknown', mode: 'failed-step' }))
            .rejects.toThrow("Workflow definition 'unknown' not found");
    });

    it('should return matched 0 when no failed workflows match', async () => {
        const result = await manager.retryFailedWorkflows({ name: 'test-workflow', mode: 'failed-step' });
        expect(result).toEqual({ matched: 0, resumed: 0, skipped: 0, failures: [] });
    });

    it('should resume from the first failed step in failed-step mode', async () => {
        const workflowId = await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'failed',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({ name: 'test-workflow', mode: 'failed-step' });

        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });

        const steps = await storage.getWorkflowSteps(workflowId);
        expect(steps.find(s => s.stepName === 'step1')!.status).toBe('completed');
        expect(steps.find(s => s.stepName === 'step2')!.status).toBe('pending');
        expect(steps.find(s => s.stepName === 'step3')!.status).toBe('pending');

        const wf = await storage.getWorkflowInstance(workflowId);
        expect(wf!.status).toBe('pending');
    });

    it('should resume from the first step in first-step mode', async () => {
        const workflowId = await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'failed',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({ name: 'test-workflow', mode: 'first-step' });

        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });

        const steps = await storage.getWorkflowSteps(workflowId);
        expect(steps.find(s => s.stepName === 'step1')!.status).toBe('pending');
        expect(steps.find(s => s.stepName === 'step2')!.status).toBe('pending');
        expect(steps.find(s => s.stepName === 'step3')!.status).toBe('pending');
    });

    it('should skip workflows with no failed step in failed-step mode', async () => {
        await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'completed',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({ name: 'test-workflow', mode: 'failed-step' });

        expect(result).toEqual({ matched: 1, resumed: 0, skipped: 1, failures: [] });
    });

    it('should not mutate workflows during a dry run', async () => {
        const workflowId = await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'failed',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step',
            dryRun: true
        });

        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });

        const wf = await storage.getWorkflowInstance(workflowId);
        expect(wf!.status).toBe('failed');

        const steps = await storage.getWorkflowSteps(workflowId);
        expect(steps.find(s => s.stepName === 'step2')!.status).toBe('failed');
    });

    it('should record failures and continue when resumeFromStep throws', async () => {
        await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'failed',
            step3: 'completed'
        });

        const spy = vi.spyOn(manager, 'resumeFromStep').mockRejectedValue(new Error('boom'));
        const result = await manager.retryFailedWorkflows({ name: 'test-workflow', mode: 'failed-step' });
        spy.mockRestore();

        expect(result.matched).toBe(1);
        expect(result.resumed).toBe(0);
        expect(result.skipped).toBe(1);
        expect(result.failures).toHaveLength(1);
        expect(result.failures[0].error).toBe('boom');
    });

    it('should filter by creation date range', async () => {
        await createFailedWorkflow('test-workflow', { step2: 'failed' });

        const past = new Date(Date.now() - 60_000);
        const future = new Date(Date.now() + 60_000);

        const excluded = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step',
            createdAfter: future
        });
        expect(excluded.matched).toBe(0);

        const included = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step',
            createdAfter: past,
            createdBefore: future
        });
        expect(included).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });
    });

    it('should paginate through more than one page of failed workflows', async () => {
        for (let i = 0; i < 101; i++) {
            await createFailedWorkflow('test-workflow', {
                step1: 'completed',
                step2: 'failed',
                step3: 'completed'
            });
        }

        const result = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step',
            dryRun: true
        });

        expect(result.matched).toBe(101);
        expect(result.resumed).toBe(101);
        expect(result.skipped).toBe(0);
        expect(result.failures).toHaveLength(0);
    });

    it('should retry only aborted workflows when status is aborted', async () => {
        await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'failed',
            step3: 'completed'
        });
        await createAbortedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'aborted',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step',
            status: 'aborted'
        });

        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });
    });

    it('should resume aborted workflows from the aborted step in failed-step mode', async () => {
        const workflowId = await createAbortedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'aborted',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step',
            status: 'aborted'
        });

        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });

        const steps = await storage.getWorkflowSteps(workflowId);
        expect(steps.find(s => s.stepName === 'step1')!.status).toBe('completed');
        expect(steps.find(s => s.stepName === 'step2')!.status).toBe('pending');
        expect(steps.find(s => s.stepName === 'step3')!.status).toBe('pending');

        const wf = await storage.getWorkflowInstance(workflowId);
        expect(wf!.status).toBe('pending');
    });

    it('should default to failed status when status is not provided', async () => {
        await createFailedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'failed',
            step3: 'completed'
        });
        await createAbortedWorkflow('test-workflow', {
            step1: 'completed',
            step2: 'aborted',
            step3: 'completed'
        });

        const result = await manager.retryFailedWorkflows({
            name: 'test-workflow',
            mode: 'failed-step'
        });

        expect(result).toEqual({ matched: 1, resumed: 1, skipped: 0, failures: [] });
    });
});

describe('purgePendingWorkflows', () => {
    it('delegates the filter to storage and returns the deleted count', async () => {
        const storage = new MockWorkflowStorage();
        const logger = new MemoryLogger();
        const manager = new WorkflowManager(storage, { logger });

        await storage.scheduleWorkflowWithSteps('purge:job', {}, []);
        await storage.scheduleWorkflowWithSteps('purge:job', {}, []);
        await storage.scheduleWorkflowWithSteps('purge:other', {}, []);

        const running = await storage.scheduleWorkflowWithSteps('purge:job', {}, []);
        await storage.updateWorkflowStatus(running.workflowId, 'running');

        expect(await manager.countPendingWorkflows()).toBe(3);
        expect(await manager.countPendingWorkflows({ name: 'purge:job' })).toBe(2);

        const result = await manager.purgePendingWorkflows({ name: 'purge:job' });

        expect(result).toEqual({ deletedCount: 2 });
        expect(await manager.countPendingWorkflows()).toBe(1);
        expect(await manager.countPendingWorkflows({ name: 'purge:other' })).toBe(1);
        expect(logger.entries.some(l => l.message === 'Pending workflows purged')).toBe(true);
    });
});
