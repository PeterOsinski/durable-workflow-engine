import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { noopLogger } from '../utils/logger';
import { waitRegistry } from './wait-registry';
import { UserInputWaitHandler } from './wait-handlers/user-input-wait-handler';

async function waitForStatus(
    storage: MockWorkflowStorage,
    workflowId: string,
    targetStatus: string,
    maxAttempts: number = 100
): Promise<void> {
    let attempts = 0;
    while (attempts < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 10));
        attempts++;
        const workflow = storage.getWorkflows().find(w => w.id === workflowId);
        if (workflow?.status === targetStatus) {
            return;
        }
    }
    throw new Error(`Workflow ${workflowId} did not reach status ${targetStatus} within ${maxAttempts * 10}ms`);
}

describe('Workflow Abort via Manager - E2E', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;

    beforeEach(() => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: noopLogger });
        const mockHttpClient = { request: vi.fn() };
        worker = new WorkflowWorker(storage, manager, { concurrency: 1, loopDelayMs: 10 }, { logger: noopLogger, httpClient: mockHttpClient });
        waitRegistry.register(new UserInputWaitHandler(storage));
    });

    afterEach(async () => {
        await worker.stop();
    });

    it('should abort a waiting workflow and abort all remaining steps', async () => {
        const dataSchema = z.object({
            step1Done: z.boolean().optional(),
            step3Done: z.boolean().optional()
        });

        type TestRegistry = {
            'e2e-waiting': Workflow<{}, z.infer<typeof dataSchema>>;
        };

        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'do-work',
                execute: async (ctx) => {
                    ctx.setData({ step1Done: true });
                }
            },
            {
                name: 'wait-for-approval',
                execute: async (ctx) => {
                    await ctx.waitFor('user-input', 'approval-1', { timeoutSeconds: 60 });
                }
            },
            {
                name: 'after-approval',
                execute: async (ctx) => {
                    ctx.setData({ step3Done: true });
                }
            }
        ]);

        manager.registerWorkflow('e2e-waiting', workflow);
        const scheduleResult = await manager.scheduleWorkflow('e2e-waiting', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Run the worker until the workflow reaches the waiting state
        const runLoopPromise = worker.runLoop();
        await waitForStatus(storage, workflowId, 'waiting');

        // Abort via the manager while the worker loop is still running
        await manager.abortWorkflow(workflowId);

        // Give the worker a chance to (incorrectly) pick the workflow back up
        await new Promise(resolve => setTimeout(resolve, 50));

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('aborted');
        expect(wf.statusMessages).toBe('Aborted by user');

        // Wait state must be cleared
        expect(await storage.getWaitState(workflowId)).toBeNull();

        // The already-completed step stays completed, the waiting and subsequent steps are aborted
        const steps = await storage.getWorkflowSteps(workflowId);
        const statusByName = new Map(steps.map(s => [s.stepName, s.status]));
        expect(statusByName.get('do-work')).toBe('completed');
        expect(statusByName.get('wait-for-approval')).toBe('aborted');
        expect(statusByName.get('after-approval')).toBe('aborted');

        await worker.stop();
        await runLoopPromise;
    });

    it('should reject aborting a workflow that is not waiting', async () => {
        const dataSchema = z.object({});

        type TestRegistry = {
            'e2e-completed': Workflow<{}, z.infer<typeof dataSchema>>;
        };

        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        workflow.setSteps([
            {
                name: 'finish',
                execute: async (ctx) => {
                    ctx.complete('done');
                }
            }
        ]);

        manager.registerWorkflow('e2e-completed', workflow);
        const scheduleResult = await manager.scheduleWorkflow('e2e-completed', {});
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const runLoopPromise = worker.runLoop();
        await waitForStatus(storage, workflowId, 'completed');

        await expect(manager.abortWorkflow(workflowId)).rejects.toThrow(
            `Workflow ${workflowId} is not in waiting status (current: completed)`
        );

        await worker.stop();
        await runLoopPromise;
    });
});
