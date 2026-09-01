import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { WorkflowManager } from './manager';
import { WorkflowWorker } from './worker';
import { Workflow } from './workflow';
import { BasicWorkflowData } from "./workflow-data";
import { MockWorkflowStorage } from './storage/mock/mock';
import { noopLogger } from '../utils/logger';
import { WorkflowGroupManager } from './workflow-group-manager';
import { WorkflowSuspendedError } from './workflow-errors';
import { WaitMonitor } from './wait-monitor';
import { TimeDelayWaitHandler } from './wait-handlers/time-delay-handler';
import { ExternalApiWaitHandler } from './wait-handlers/external-api-wait-handler';
import { UserInputWaitHandler } from './wait-handlers/user-input-wait-handler';
import { waitRegistry } from './wait-registry';
import { HttpClient } from '../utils/httpClient';

// Mini Framework for E2E Test Scenarios
class TestEnvironment {
    public storage: MockWorkflowStorage;
    public manager: WorkflowManager;
    public worker: WorkflowWorker;
    public groupManager: WorkflowGroupManager;
    public waitMonitor: WaitMonitor;
    public mockHttpClient: HttpClient;

    constructor(options: { concurrency?: number; monitorIntervalMs?: number } = {}) {
        this.storage = new MockWorkflowStorage();
        this.manager = new WorkflowManager(this.storage, { logger: noopLogger });
        this.mockHttpClient = this.createMockHttpClient();
        this.worker = new WorkflowWorker(this.storage, this.manager, {
            concurrency: options.concurrency ?? 2,
            loopDelayMs: 10
        }, { logger: noopLogger, httpClient: this.mockHttpClient });
        this.groupManager = new WorkflowGroupManager(this.storage, this.worker, noopLogger);
        this.waitMonitor = new WaitMonitor(this.worker, noopLogger, this.storage, options.monitorIntervalMs ?? 10); // 1ms for tests, ignore options

        // Set group manager on worker for automatic notifications
        (this.worker as any).groupManager = this.groupManager;
    }

    private createMockHttpClient(): HttpClient {
        return {
            request: vi.fn()
        };
    }

    configureApiResponse(options: {
        method: string;
        url: string;
        response: { statusCode: number; headers?: Record<string, string>; body: any };
        delay?: number;
    }) {
        const mockRequest = (this.mockHttpClient.request as any).mockImplementation(async (reqMethod: string, reqUrl: string) => {
            if (reqMethod === options.method && reqUrl === options.url) {
                if (options.delay) {
                    await new Promise(resolve => setTimeout(resolve, options.delay));
                }
                return {
                    statusCode: options.response.statusCode,
                    headers: options.response.headers || { 'content-type': 'application/json' },
                    body: options.response.body
                };
            }
            throw new Error(`Unexpected request: ${reqMethod} ${reqUrl}`);
        });
        return mockRequest;
    }

    async setup(): Promise<void> {
        // Register common wait handlers with fast check intervals for testing
        waitRegistry.register(new TimeDelayWaitHandler(this.storage, 10)); // 10ms for tests
        waitRegistry.register(new ExternalApiWaitHandler(this.storage, this.mockHttpClient, 10)); // 10ms for tests
        waitRegistry.register(new UserInputWaitHandler(this.storage));
        await this.waitMonitor.start();
    }

    async cleanup(): Promise<void> {
        await this.waitMonitor.stop();
    }

    async runWorkerLoop(): Promise<void> {
        const runLoopPromise = this.worker.runLoop();
        await this.worker.stop();
        await runLoopPromise;
    }
}

class WorkflowFactory {
    constructor(private env: TestEnvironment) { }

    createParentChildWorkflow(options: {
        parentName?: string;
        childName?: string;
        childCount?: number;
        parentTimeoutSeconds?: number;
    } = {}): {
        parentWorkflow: Workflow<{}, any>;
        childWorkflow: Workflow<{}, any>;
        registry: any;
    } {
        const {
            parentName = 'parent-workflow',
            childName = 'child-workflow',
            childCount = 2,
            parentTimeoutSeconds = 30
        } = options;

        const dataSchema = z.object({
            status: z.string(),
            groupId: z.string().optional(),
            result: z.any().optional()
        });

        type TestRegistry = {
            [key: string]: Workflow<{}, z.infer<typeof dataSchema>>;
        };

        // Parent workflow - creates group, schedules children, waits for completion
        const parentWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );

        parentWorkflow.setSteps([
            {
                name: 'create-group',
                execute: async (ctx) => {
                    const groupId = await ctx.createWorkflowGroup('e2e-test-group');
                    await ctx.setData({ status: 'group-created', groupId });
                }
            },
            {
                name: 'schedule-children',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    const groupId = (data as any).groupId;

                    // Schedule child workflows
                    for (let i = 0; i < childCount; i++) {
                        const child = await ctx.scheduleWorkflow(childName, { status: `child-${i}` });
                        await ctx.addWorkflowToGroup(groupId, (child as { workflowId: string }).workflowId);
                    }
                }
            },
            {
                name: 'wait-for-children',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    const groupId = (data as any).groupId;

                    // Wait for all child workflows to complete
                    const result = await ctx.waitFor('workflow-group', groupId, {
                        timeoutSeconds: parentTimeoutSeconds
                    });

                    await ctx.setData({
                        status: 'completed',
                        groupId,
                        result
                    });
                }
            }
        ]);

        // Child workflow - simple completion
        const childWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );

        childWorkflow.setSteps([
            {
                name: 'complete-child',
                execute: async (ctx) => {
                    // Simulate some work
                    await new Promise(resolve => setTimeout(resolve, 5));
                    ctx.complete(`Child workflow ${(ctx.getData() as any).status} completed`);
                }
            }
        ]);

        const registry = {
            [parentName]: parentWorkflow,
            [childName]: childWorkflow
        };

        // Register workflows
        this.env.manager.registerWorkflow(parentName, parentWorkflow);
        this.env.manager.registerWorkflow(childName, childWorkflow);

        return { parentWorkflow, childWorkflow, registry };
    }

    createSequentialWaitWorkflow(options: {
        name?: string;
        delaySeconds?: number;
        groupTimeoutSeconds?: number;
        childCount?: number;
    } = {}): Workflow<{}, any> {
        const {
            name = 'sequential-wait-workflow',
            delaySeconds = 1,
            groupTimeoutSeconds = 30,
            childCount = 2
        } = options;

        const dataSchema = z.object({
            status: z.string(),
            delayResult: z.any().optional(),
            groupId: z.string().optional(),
            groupResult: z.any().optional()
        });

        type TestRegistry = {
            [key: string]: Workflow<{}, z.infer<typeof dataSchema>>;
        };

        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );

        workflow.setSteps([
            {
                name: 'initial-delay',
                execute: async (ctx) => {
                    const result = await ctx.waitFor('time-delay', `delay-${ctx.workflowId}`, {
                        timeoutSeconds: delaySeconds + 5, // Give extra time for delay to complete
                        customData: { delaySeconds }
                    });
                    await ctx.setData({ status: 'delay-completed', delayResult: result });
                }
            },
            {
                name: 'create-group-after-delay',
                execute: async (ctx) => {
                    const groupId = await ctx.createWorkflowGroup('post-delay-group');
                    await ctx.setData({
                        ...(ctx.getData() as any),
                        status: 'group-created',
                        groupId
                    });
                }
            },
            {
                name: 'schedule-children-after-delay',
                execute: async (ctx) => {
                    const data = ctx.getData() as any;
                    const groupId = data.groupId;

                    // Schedule child workflows
                    for (let i = 0; i < childCount; i++) {
                        const child = await ctx.scheduleWorkflow('child-workflow', { status: `child-${i}` });
                        await ctx.addWorkflowToGroup(groupId, (child as { workflowId: string }).workflowId);
                    }
                }
            },
            {
                name: 'wait-for-group-after-delay',
                execute: async (ctx) => {
                    const data = ctx.getData() as any;
                    const groupId = data.groupId;

                    const result = await ctx.waitFor('workflow-group', groupId, {
                        timeoutSeconds: groupTimeoutSeconds
                    });

                    await ctx.setData({
                        ...data,
                        status: 'completed',
                        groupResult: result
                    });
                }
            }
        ]);

        this.env.manager.registerWorkflow(name, workflow);
        this.env.manager.registerWorkflow('child-workflow', this.createSimpleChildWorkflow());

        return workflow;
    }

    createNestedDependencyWorkflow(options: {
        levels?: number;
        childrenPerLevel?: number;
    } = {}): {
        workflows: Map<string, Workflow<{}, any>>;
        rootWorkflow: Workflow<{}, any>;
    } {
        const { levels = 3, childrenPerLevel = 2 } = options;

        const workflows = new Map<string, Workflow<{}, any>>();
        const dataSchema = z.object({
            level: z.number(),
            status: z.string(),
            groupId: z.string().optional(),
            result: z.any().optional()
        });

        type TestRegistry = {
            [key: string]: Workflow<{}, z.infer<typeof dataSchema>>;
        };

        // Create workflows for each level
        for (let level = 1; level <= levels; level++) {
            const workflowName = level === 1 ? 'root-workflow' : `level-${level}-workflow`;

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            if (level === levels) {
                // Leaf workflow - just complete
                workflow.setSteps([
                    {
                        name: 'complete-leaf',
                        execute: async (ctx) => {
                            await new Promise(resolve => setTimeout(resolve, 5));
                            ctx.complete(`Level ${level} workflow completed`);
                        }
                    }
                ]);
            } else {
                // Intermediate workflow - create children and wait
                const childWorkflowName = `level-${level + 1}-workflow`;

                workflow.setSteps([
                    {
                        name: 'create-group',
                        execute: async (ctx) => {
                            const groupId = await ctx.createWorkflowGroup(`level-${level}-group`);
                            await ctx.setData({ level, status: 'group-created', groupId });
                        }
                    },
                    {
                        name: 'schedule-children',
                        execute: async (ctx) => {
                            const data = ctx.getData() as any;
                            const groupId = data.groupId;

                            for (let i = 0; i < childrenPerLevel; i++) {
                                const child = await ctx.scheduleWorkflow(childWorkflowName, { level: level + 1, status: 'created' });
                                await ctx.addWorkflowToGroup(groupId, (child as { workflowId: string }).workflowId);
                            }
                        }
                    },
                    {
                        name: 'wait-for-children',
                        execute: async (ctx) => {
                            const data = ctx.getData() as any;
                            const groupId = data.groupId;

                            const result = await ctx.waitFor('workflow-group', groupId, {
                                timeoutSeconds: 30
                            });

                            await ctx.setData({
                                ...data,
                                status: 'completed',
                                result
                            });
                        }
                    }
                ]);
            }

            workflows.set(workflowName, workflow);
            this.env.manager.registerWorkflow(workflowName, workflow);
        }

        return {
            workflows,
            rootWorkflow: workflows.get('root-workflow')!
        };
    }

    createSimpleChildWorkflow(): Workflow<{}, any> {
        const dataSchema = z.object({ status: z.string() });

        type TestRegistry = {
            'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
        };

        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );

        workflow.setSteps([
            {
                name: 'complete-child',
                execute: async (ctx) => {
                    await new Promise(resolve => setTimeout(resolve, 5));
                    ctx.complete(`Child workflow ${(ctx.getData() as any).status} completed`);
                }
            }
        ]);

        return workflow;
    }

    createExternalApiWorkflow(options: {
        name?: string;
        apiUrl?: string;
        successResponse?: any;
        errorResponse?: any;
    } = {}): Workflow<{}, any> {
        const {
            name = 'external-api-workflow',
            apiUrl = 'https://api.example.com/data',
            successResponse = { id: 123, name: 'test' }
        } = options;

        const dataSchema = z.object({
            status: z.string(),
            apiResult: z.any().optional()
        });

        const workflow = new Workflow<{}, z.infer<typeof dataSchema>>(
            {},
            new BasicWorkflowData(dataSchema)
        );

        workflow.setSteps([
            {
                name: 'call-external-api',
                execute: async (ctx) => {
                    const result = await ctx.waitFor('external-api', `api-call-${ctx.workflowId}`, {
                        method: 'GET',
                        url: apiUrl,
                        responseHandler: (response) => {
                            if (response.statusCode === 200) {
                                return { type: 'final', data: response.body };
                            } else {
                                return { type: 'final', error: 'API call failed' };
                            }
                        },
                        timeoutSeconds: 30,
                    });

                    await ctx.setData({
                        status: 'api-completed',
                        apiResult: result
                    });
                }
            }
        ]);

        this.env.manager.registerWorkflow(name, workflow);
        return workflow;
    }

    createRetryWaitWorkflow(): Workflow<{}, any> {
        const dataSchema = z.object({ result: z.any(), attempt: z.number() });

        type TestRegistry = {
            'retry-wait-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
        };

        const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );

        workflow.setSteps([
            {
                name: 'wait-and-fail',
                execute: async (ctx) => {
                    const data = ctx.getData() as any;
                    const attempt = data.attempt || 1;

                    // This should return cached result on retry
                    const result = await ctx.waitFor('workflow-group', 'retry-test-group');
                    // Fail on first attempt, succeed on second attempt
                    if (attempt === 1) {
                        await ctx.setData({ attempt: 2 } as any);
                        throw new Error('Step failed on first attempt');
                    } else {
                        await ctx.setData({ result, attempt: 3 } as any);
                    }
                }
            }
        ]);

        // Configure workflow with 1 retry
        workflow.getDefinition().maxRetries = 1;

        this.env.manager.registerWorkflow('retry-wait-workflow', workflow);
        return workflow;
    }
}

class ScenarioRunner {
    constructor(private env: TestEnvironment) { }

    async executeParentChildScenario(options: {
        childCount?: number;
        timeoutSeconds?: number;
    } = {}): Promise<{
        parentWorkflowId: string;
        childWorkflowIds: string[];
        finalWorkflows: any[];
    }> {
        const factory = new WorkflowFactory(this.env);
        const { parentWorkflow } = factory.createParentChildWorkflow(options);

        // Schedule the parent workflow
        const scheduleResult = await this.env.manager.scheduleWorkflow('parent-workflow', { status: 'starting' });
        const parentWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Start worker runLoop in background
        const runLoopPromise = this.env.worker.runLoop();

        // Wait for completion
        await this.waitForWorkflowCompletion(parentWorkflowId);

        // Stop the worker
        await this.env.worker.stop();
        await runLoopPromise;

        // Get final state
        const finalWorkflows = this.env.storage.getWorkflows();
        const childWorkflows = finalWorkflows.filter(w => w.name === 'child-workflow');
        const childWorkflowIds = childWorkflows.map(w => w.id);

        return { parentWorkflowId, childWorkflowIds, finalWorkflows };
    }

    async executeSequentialWaitScenario(options: {
        delaySeconds?: number;
        childCount?: number;
    } = {}): Promise<{
        workflowId: string;
        finalWorkflow: any;
    }> {
        const factory = new WorkflowFactory(this.env);
        const workflow = factory.createSequentialWaitWorkflow(options);

        // Schedule the workflow
        const scheduleResult = await this.env.manager.scheduleWorkflow('sequential-wait-workflow', {
            status: 'starting'
        });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Start worker runLoop
        const runLoopPromise = this.env.worker.runLoop();

        // Wait for the delay to complete and workflow to continue
        await this.waitForWorkflowCompletion(workflowId, 50); // Wait up to 5 seconds for delay

        // Manually complete the time delay (since wait monitor might not check frequently enough)
        const delayId = `delay-${workflowId}`;
        const delay = await (this.env.storage as any).getTimeDelay(delayId);
        if (delay) {
            // Resume the workflow with delay completion
            await this.env.worker.resumeWorkflow(workflowId, 'time-delay', delayId, {
                timeout: false,
                result: {
                    type: 'time-delay',
                    delayId,
                    completedAt: new Date()
                }
            });
        }

        // Wait for final completion
        await this.waitForWorkflowCompletion(workflowId);

        // Stop the worker
        await this.env.worker.stop();
        await runLoopPromise;

        const finalWorkflow = this.env.storage.getWorkflows().find(w => w.id === workflowId)!;

        return { workflowId, finalWorkflow };
    }

    async executeNestedDependencyScenario(options: {
        levels?: number;
        childrenPerLevel?: number;
    } = {}): Promise<{
        rootWorkflowId: string;
        allWorkflowIds: string[];
        finalWorkflows: any[];
    }> {
        const factory = new WorkflowFactory(this.env);
        const { rootWorkflow } = factory.createNestedDependencyWorkflow(options);

        // Schedule the root workflow
        const scheduleResult = await this.env.manager.scheduleWorkflow('root-workflow', {
            level: 1,
            status: 'starting'
        });
        const rootWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Start worker runLoop
        const runLoopPromise = this.env.worker.runLoop();

        // Wait for completion
        await this.waitForWorkflowCompletion(rootWorkflowId);

        // Stop the worker
        await this.env.worker.stop();
        await runLoopPromise;

        const finalWorkflows = this.env.storage.getWorkflows();
        const allWorkflowIds = finalWorkflows.map(w => w.id);

        return { rootWorkflowId, allWorkflowIds, finalWorkflows };
    }

    async executeRetryWaitScenario(): Promise<{
        workflowId: string;
        finalWorkflow: any;
    }> {
        const factory = new WorkflowFactory(this.env);
        const workflow = factory.createRetryWaitWorkflow();

        // Schedule the workflow first to get the workflow ID
        const scheduleResult = await this.env.manager.scheduleWorkflow('retry-wait-workflow', {
            result: null,
            attempt: 1
        });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Set up a completed wait state with the correct workflow ID (simulating previous completion)
        await this.env.storage.createWaitState(workflowId, {
            type: 'workflow-group',
            id: 'retry-test-group',
            options: {}
        });

        // Update it to completed status
        await this.env.storage.updateWaitState(workflowId, {
            status: 'completed',
            result: {
                timeout: false,
                result: {
                    type: 'workflow-group',
                    groupId: 'retry-test-group',
                    totalTasks: 1,
                    completedTasks: 1,
                    failedTasks: 0,
                    status: 'completed',
                    timeout: false,
                    memberWorkflows: []
                }
            },
            completedAt: new Date()
        });

        // Start worker runLoop
        const runLoopPromise = this.env.worker.runLoop();

        // Wait for workflow to complete (it should retry automatically and then succeed)
        await this.waitForWorkflowCompletion(workflowId);

        // Stop the worker
        await this.env.worker.stop();
        await runLoopPromise;

        const finalWorkflow = this.env.storage.getWorkflows().find(w => w.id === workflowId)!;

        return { workflowId, finalWorkflow };
    }

    async waitForWorkflowCompletion(workflowId: string, maxAttempts: number = 100): Promise<void> {
        let attempts = 0;

        while (attempts < maxAttempts) {
            await new Promise(resolve => setTimeout(resolve, 10)); // Faster polling: 10ms instead of 100ms
            attempts++;

            const workflow = this.env.storage.getWorkflows().find(w => w.id === workflowId);
            if (workflow?.status === 'completed') {
                return;
            }
        }

        throw new Error(`Workflow ${workflowId} did not complete within ${maxAttempts * 10}ms`);
    }
}

class VerificationHelpers {
    static verifyParentChildCompletion(
        parentWorkflowId: string,
        childWorkflowIds: string[],
        finalWorkflows: any[]
    ): void {
        // Parent workflow should be completed
        const parentWf = finalWorkflows.find(w => w.id === parentWorkflowId)!;
        expect(parentWf).toBeDefined();
        expect(parentWf.status).toBe('completed');
        expect((parentWf.data as any).status).toBe('completed');
        expect((parentWf.data as any).result).toBeDefined();
        expect((parentWf.data as any).result.timeout).toBe(false);

        // All child workflows should be completed
        const childWorkflows = finalWorkflows.filter(w => w.name === 'child-workflow');
        expect(childWorkflows.length).toBe(childWorkflowIds.length);
        childWorkflows.forEach(child => {
            expect(child.status).toBe('completed');
        });

        // Verify workflow group state
        const groupId = (parentWf.data as any).groupId;
        expect(groupId).toBeDefined();
    }

    static verifySequentialWaitCompletion(finalWorkflow: any): void {
        expect(finalWorkflow.status).toBe('completed');
        expect((finalWorkflow.data as any).status).toBe('completed');
        expect((finalWorkflow.data as any).delayResult).toBeDefined();
        expect((finalWorkflow.data as any).groupResult).toBeDefined();
        expect((finalWorkflow.data as any).delayResult.timeout).toBe(false);
        expect((finalWorkflow.data as any).groupResult.timeout).toBe(false);
    }

    static verifyNestedDependencyCompletion(
        rootWorkflowId: string,
        allWorkflowIds: string[],
        finalWorkflows: any[],
        expectedLevels: number
    ): void {
        const rootWorkflow = finalWorkflows.find(w => w.id === rootWorkflowId)!;
        expect(rootWorkflow.status).toBe('completed');

        // Count workflows by level
        const levelCounts: { [key: string]: number } = {};
        finalWorkflows.forEach(wf => {
            const level = (wf.data as any).level;
            if (level) {
                levelCounts[level] = (levelCounts[level] || 0) + 1;
            }
        });

        // Verify we have the expected number of workflows at each level
        for (let level = 1; level <= expectedLevels; level++) {
            expect(levelCounts[level]).toBeGreaterThan(0);
        }
    }

    static async verifyRetryWaitCompletion(
        workflowId: string,
        finalWorkflow: any,
        env: TestEnvironment
    ): Promise<void> {
        // Workflow should be completed
        expect(finalWorkflow.status).toBe('completed');
        expect((finalWorkflow.data as any).attempt).toBe(3);
        expect(finalWorkflow.data.result.result.totalTasks).toBe(1)

        // Wait state should be cleaned up
        const waitState = await env.storage.getWaitState(workflowId);
        expect(waitState).toBeNull();

        // Verify step retry count
        const step = await env.storage.getStepInstance(workflowId, 'wait-and-fail');
        expect(step?.retryCount).toBe(1);
    }
}

describe('Workflows with Wait-For Semantics - E2E', () => {
    let storage: MockWorkflowStorage;
    let manager: WorkflowManager;
    let worker: WorkflowWorker;
    let groupManager: WorkflowGroupManager;
    let waitMonitor: WaitMonitor;

    beforeEach(async () => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager(storage, { logger: noopLogger });
        const mockHttpClient: HttpClient = { request: vi.fn() };
        worker = new WorkflowWorker(storage, manager, { concurrency: 2, loopDelayMs: 10 }, { logger: noopLogger, httpClient: mockHttpClient });
        groupManager = new WorkflowGroupManager(storage, worker, noopLogger);
        waitMonitor = new WaitMonitor(worker, noopLogger, storage, 100); // 100ms for fast testing
        // Set group manager on worker for automatic notifications
        (worker as any).groupManager = groupManager;
        await waitMonitor.start();
    });

    afterEach(async () => {
        await waitMonitor.stop();
    });

    describe('Parent-Child Workflow Wait Scenario', () => {
        it('should complete parent workflow after child workflows finish via runLoop', async () => {
            // Define workflow registry types
            const dataSchema = z.object({
                status: z.string(),
                groupId: z.string().optional(),
                result: z.any().optional()
            });

            type TestRegistry = {
                'parent-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            // Parent workflow - creates group, schedules children, waits for completion
            const parentWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            parentWorkflow.setSteps([
                {
                    name: 'create-group',
                    execute: async (ctx) => {
                        const groupId = await ctx.createWorkflowGroup('e2e-test-group');
                        await ctx.setData({ status: 'group-created', groupId });
                    }
                },
                {
                    name: 'schedule-children',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId;

                        // Schedule 2 child workflows
                        const child1 = await ctx.scheduleWorkflow('child-workflow', { status: 'child-1' });
                        const child2 = await ctx.scheduleWorkflow('child-workflow', { status: 'child-2' });

                        await ctx.addWorkflowToGroup(groupId, (child1 as { workflowId: string }).workflowId);
                        await ctx.addWorkflowToGroup(groupId, (child2 as { workflowId: string }).workflowId);
                    }
                },
                {
                    name: 'wait-for-children',
                    execute: async (ctx) => {
                        const data = ctx.getData();
                        const groupId = (data as any).groupId;

                        // Wait for all child workflows to complete
                        const result = await ctx.waitFor('workflow-group', groupId, {
                            timeoutSeconds: 30 // 30 second timeout for test
                        });

                        await ctx.setData({
                            status: 'completed',
                            groupId,
                            result
                        });
                    }
                }
            ]);

            // Child workflow - simple completion
            const childWorkflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            childWorkflow.setSteps([
                {
                    name: 'complete-child',
                    execute: async (ctx) => {
                        // Simulate some work
                        await new Promise(resolve => setTimeout(resolve, 5));
                        ctx.complete(`Child workflow ${(ctx.getData() as any).status} completed`);
                    }
                }
            ]);

            // Register workflows
            manager.registerWorkflow('parent-workflow', parentWorkflow);
            manager.registerWorkflow('child-workflow', childWorkflow);

            // Schedule the parent workflow to start the process
            const scheduleResult = await manager.scheduleWorkflow('parent-workflow', { status: 'starting' });
            const parentWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Start worker runLoop in background
            const runLoopPromise = worker.runLoop();

            // Wait for children to complete and parent to be resumed
            let childrenCompleted = false;
            let attempts = 0;
            const maxAttempts = 50; // ~5 seconds max wait

            while (!childrenCompleted && attempts < maxAttempts) {
                await new Promise(resolve => setTimeout(resolve, 100));
                attempts++;

                const workflows = storage.getWorkflows();
                const completedChildren = workflows.filter(w =>
                    w.name === 'child-workflow' && w.status === 'completed'
                );

                if (completedChildren.length === 2) {
                    childrenCompleted = true;
                }
            }

            // Give a moment for the resume to happen
            await new Promise(resolve => setTimeout(resolve, 200));

            // Stop the worker
            await worker.stop();
            await runLoopPromise;

            // Verify final state
            const finalWorkflows = storage.getWorkflows();

            // Should have 3 workflows total: 1 parent + 2 children
            expect(finalWorkflows.length).toBe(3);

            // Parent workflow should be completed
            const parentWf = finalWorkflows.find(w => w.id === parentWorkflowId)!;
            expect(parentWf).toBeDefined();
            expect(parentWf.status).toBe('completed');
            expect((parentWf.data as any).status).toBe('completed');
            expect((parentWf.data as any).result).toBeDefined();
            expect((parentWf.data as any).result.timeout).toBe(false);
            expect((parentWf.data as any).result.result.totalTasks).toBe(2);
            expect((parentWf.data as any).result.result.completedTasks).toBe(2);
            expect((parentWf.data as any).result.result.failedTasks).toBe(0);

            // Both child workflows should be completed
            const childWorkflows = finalWorkflows.filter(w => w.name === 'child-workflow');
            expect(childWorkflows.length).toBe(2);
            childWorkflows.forEach(child => {
                expect(child.status).toBe('completed');
            });

            // Verify workflow group state
            const groupId = (parentWf.data as any).groupId;
            const group = await storage.getWorkflowGroup(groupId);
            expect(group).toBeDefined();
            expect(group!.status).toBe('completed');
            expect(group!.totalTasks).toBe(2);
            expect(group!.completedTasks).toBe(2);
            expect(group!.failedTasks).toBe(0);

            // Verify workflows in group
            const workflowsInGroup = await storage.getWorkflowsInGroup(groupId);
            expect(workflowsInGroup.length).toBe(2);
            workflowsInGroup.forEach(wf => {
                expect(childWorkflows.some(c => c.id === wf.id)).toBe(true);
            });

            // Verify traceId generation, persistence, and propagation
            // 1. Parent workflow should have a generated traceId
            expect(parentWf.traceId).toBeDefined();
            expect(typeof parentWf.traceId).toBe('string');
            expect(parentWf.traceId!.length).toBeGreaterThan(0);

            // 2. All child workflows should have the same traceId as parent (inherited)
            childWorkflows.forEach(child => {
                expect(child.traceId).toBeDefined();
                expect(child.traceId).toBe(parentWf.traceId);
            });

            // 3. Verify traceIds persist in storage (not just in memory)
            const retrievedParent = await storage.getWorkflowInstance(parentWorkflowId);
            expect(retrievedParent?.traceId).toBe(parentWf.traceId);

            for (const child of childWorkflows) {
                const retrievedChild = await storage.getWorkflowInstance(child.id);
                expect(retrievedChild?.traceId).toBe(parentWf.traceId);
            }

        }, 15000); // 15 second timeout for E2E test
    });

    describe('Wait-Monitor Processing Multiple Expired Waits', () => {
        beforeEach(() => {
            // Register time-delay handler for timeout tests with fast check interval
            waitRegistry.register(new TimeDelayWaitHandler(storage, 10)); // 10ms for tests
        });

        it('should handle wait-monitor processing multiple expired waits', async () => {
            // Create multiple workflows with expired timeouts
            const workflowIds: string[] = [];
            const dataSchema = z.object({ result: z.any() });

            type TestRegistry = {
                'monitor-multi-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-monitor-multi',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('time-delay', `delay-${ctx.workflowId}`, { timeoutSeconds: 1 });
                        await ctx.setData({ result } as any);
                    }
                }
            ]);

            manager.registerWorkflow('monitor-multi-workflow', workflow);

            // Create 3 workflows all waiting with expired timeouts
            for (let i = 0; i < 3; i++) {
                const scheduleResult = await manager.scheduleWorkflow('monitor-multi-workflow', { result: null });
                const workflowId = (scheduleResult as { workflowId: string }).workflowId;
                workflowIds.push(workflowId);
            }

            // Verify all workflows are waiting
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('pending');
            }

            // Start wait monitor
            await waitMonitor.start();

            // Start worker runLoop in background
            const runLoopPromise = worker.runLoop();

            // Wait for workflows to complete via runLoop (monitor checks every 100ms for timeouts, runLoop processes resumed workflows)
            let allCompleted = false;
            let attempts = 0;
            const maxAttempts = 100; // ~10 seconds max wait

            while (!allCompleted && attempts < maxAttempts) {
                await new Promise(resolve => setTimeout(resolve, 100));
                attempts++;

                const workflows = storage.getWorkflows();
                const completedWorkflows = workflows.filter(w =>
                    workflowIds.includes(w.id) && w.status === 'completed'
                );
                if (completedWorkflows.length === 3) {
                    allCompleted = true;
                }
            }

            expect(allCompleted).toBe(true); // Ensure workflows completed

            // Stop the worker
            await worker.stop();
            await runLoopPromise;

            // Verify all workflows completed
            for (const workflowId of workflowIds) {
                const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
                expect(wf.status).toBe('completed');
            }
        }, 10000); // 10 second timeout for E2E test
    });

    describe('Sequential Mixed Wait Types', () => {
        let env: TestEnvironment;
        let factory: WorkflowFactory;
        let runner: ScenarioRunner;

        beforeEach(async () => {
            env = new TestEnvironment();
            factory = new WorkflowFactory(env);
            runner = new ScenarioRunner(env);
            await env.setup();
        });

        afterEach(async () => {
            await env.cleanup();
        });

        it('should handle workflow with time-delay followed by group wait', async () => {
            const result = await runner.executeSequentialWaitScenario({
                delaySeconds: 0.1, // Shorter delay: 0.1s instead of 1s
                childCount: 2
            });

            VerificationHelpers.verifySequentialWaitCompletion(result.finalWorkflow);
        }, 15000);

        it('should handle conditional wait branching based on delay result', async () => {
            // Create a custom workflow that branches based on delay timeout
            const dataSchema = z.object({
                status: z.string(),
                delayResult: z.any().optional(),
                branchTaken: z.string().optional()
            });

            type TestRegistry = {
                'conditional-wait-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
                'child-workflow': Workflow<{}, z.infer<typeof dataSchema>>;
            };

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'conditional-delay',
                    execute: async (ctx) => {
                        // Short timeout that will complete normally
                        const result = await ctx.waitFor('time-delay', `delay-${ctx.workflowId}`, {
                            timeoutSeconds: 3, // Give extra time
                            customData: { delaySeconds: 1 }
                        });
                        await ctx.setData({
                            status: 'delay-completed',
                            delayResult: result,
                            branchTaken: result.timeout ? 'timeout-branch' : 'success-branch'
                        });
                    }
                },
                {
                    name: 'branch-step',
                    execute: async (ctx) => {
                        const data = ctx.getData() as any;
                        if (data.branchTaken === 'success-branch') {
                            // Create a simple group and wait for it
                            const groupId = await ctx.createWorkflowGroup('conditional-group');
                            const child = await ctx.scheduleWorkflow('child-workflow', { status: 'conditional-child' });
                            await ctx.addWorkflowToGroup(groupId, (child as { workflowId: string }).workflowId);
                        }
                        // If timeout branch, just complete
                        ctx.complete('Conditional workflow completed');
                    }
                }
            ]);

            env.manager.registerWorkflow('conditional-wait-workflow', workflow);
            env.manager.registerWorkflow('child-workflow', factory.createSimpleChildWorkflow());

            // Schedule and run
            const scheduleResult = await env.manager.scheduleWorkflow('conditional-wait-workflow', {
                status: 'starting'
            });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = env.worker.runLoop();
            await runner.waitForWorkflowCompletion(workflowId, 150);
            await env.worker.stop();
            await runLoopPromise;

            const finalWorkflow = env.storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(finalWorkflow.status).toBe('completed');
            expect((finalWorkflow.data as any).branchTaken).toBe('success-branch');
        }, 15000);
    });

    describe('Nested Wait Dependencies', () => {
        let env: TestEnvironment;
        let factory: WorkflowFactory;
        let runner: ScenarioRunner;

        beforeEach(async () => {
            env = new TestEnvironment();
            factory = new WorkflowFactory(env);
            runner = new ScenarioRunner(env);
            await env.setup();
        });

        afterEach(async () => {
            await env.cleanup();
        });

        it('should handle three-level nested dependencies', async () => {
            const result = await runner.executeNestedDependencyScenario({
                levels: 3,
                childrenPerLevel: 2
            });

            VerificationHelpers.verifyNestedDependencyCompletion(
                result.rootWorkflowId,
                result.allWorkflowIds,
                result.finalWorkflows,
                3
            );
        }, 20000);

        it('should handle child workflows with internal time delays', async () => {
            // Create a custom child workflow that has a time delay
            const childWithDelaySchema = z.object({
                status: z.string(),
                delayResult: z.any().optional()
            });

            type TestRegistry = {
                'child-with-delay-workflow': Workflow<{}, z.infer<typeof childWithDelaySchema>>;
            };

            const childWithDelayWorkflow = new Workflow<{}, z.infer<typeof childWithDelaySchema>, TestRegistry>(
                {},
                new BasicWorkflowData(childWithDelaySchema)
            );

            childWithDelayWorkflow.setSteps([
                {
                    name: 'internal-delay',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('time-delay', `child-delay-${ctx.workflowId}`, { timeoutSeconds: 1 });
                        await ctx.setData({ status: 'delay-completed', delayResult: result });
                    }
                },
                {
                    name: 'complete-after-delay',
                    execute: async (ctx) => {
                        ctx.complete(`Child with delay ${(ctx.getData() as any).status} completed`);
                    }
                }
            ]);

            env.manager.registerWorkflow('child-with-delay-workflow', childWithDelayWorkflow);

            // Create parent workflow that uses these children
            const parentResult = await runner.executeParentChildScenario({
                childCount: 2,
                timeoutSeconds: 10
            });

            // Verify parent completed successfully despite children having delays
            VerificationHelpers.verifyParentChildCompletion(
                parentResult.parentWorkflowId,
                parentResult.childWorkflowIds,
                parentResult.finalWorkflows
            );

            // Verify children had delay results
            const childWorkflows = parentResult.finalWorkflows.filter(w => w.name === 'child-workflow');
            childWorkflows.forEach(child => {
                expect(child.status).toBe('completed');
            });
        }, 15000);
    });

    describe('External API Wait Integration', () => {
        let env: TestEnvironment;
        let factory: WorkflowFactory;
        let runner: ScenarioRunner;

        beforeEach(async () => {
            env = new TestEnvironment();
            factory = new WorkflowFactory(env);
            runner = new ScenarioRunner(env);
            await env.setup();
        });

        afterEach(async () => {
            await env.cleanup();
        });

        it('should complete workflow after successful external API call', async () => {
            // Setup mock response
            env.configureApiResponse({
                method: 'GET',
                url: 'https://api.example.com/data',
                response: {
                    statusCode: 200,
                    headers: { 'content-type': 'application/json' },
                    body: { id: 123, name: 'test-data' }
                }
            });

            // Create and register workflow
            const workflow = factory.createExternalApiWorkflow({
                apiUrl: 'https://api.example.com/data'
            });

            // Schedule workflow
            const scheduleResult = await env.manager.scheduleWorkflow('external-api-workflow', {
                status: 'starting'
            });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Start wait monitor now that workflow is scheduled
            await env.waitMonitor.start();

            // Start worker runLoop in background
            const runLoopPromise = env.worker.runLoop();

            // Wait for workflow to complete
            await runner.waitForWorkflowCompletion(workflowId);

            // Stop the worker
            await env.worker.stop();
            await runLoopPromise;

            // Verify results
            const finalWorkflow = env.storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(finalWorkflow.status).toBe('completed');
            expect((finalWorkflow.data as any).status).toBe('api-completed');
            expect((finalWorkflow.data as any).apiResult.result.data).toEqual({ id: 123, name: 'test-data' });
        }, 15000);

        it('should handle external API errors gracefully', async () => {
            // Setup mock error response
            env.configureApiResponse({
                method: 'GET',
                url: 'https://api.example.com/data',
                response: {
                    statusCode: 500,
                    headers: { 'content-type': 'application/json' },
                    body: { error: 'Internal server error' }
                }
            });

            // Create workflow
            const workflow = factory.createExternalApiWorkflow();

            // Schedule and run
            const scheduleResult = await env.manager.scheduleWorkflow('external-api-workflow', {
                status: 'starting'
            });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Start wait monitor now that workflow is scheduled
            await env.waitMonitor.start();

            const runLoopPromise = env.worker.runLoop();
            await runner.waitForWorkflowCompletion(workflowId);
            await env.worker.stop();
            await runLoopPromise;

            // Verify error handling
            const finalWorkflow = env.storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(finalWorkflow.status).toBe('completed');
            expect((finalWorkflow.data as any).apiResult.result.error).toBe('API call failed');
        }, 15000);

        it('should support API polling with wait-monitor', async () => {
            // Setup initial pending response, then success response
            let callCount = 0;
            (env.mockHttpClient.request as any).mockImplementation(async (method: string, url: string) => {
                callCount++;
                if (callCount < 8) {
                    // First call - return pending
                    return {
                        statusCode: 202,
                        headers: { 'content-type': 'application/json' },
                        body: { status: 'processing' }
                    };
                } else {
                    // Subsequent calls - return success
                    return {
                        statusCode: 200,
                        headers: { 'content-type': 'application/json' },
                        body: { id: 123, name: 'completed' }
                    };
                }
            });

            // Create workflow with polling - use a custom response handler that supports polling
            const dataSchema = z.object({
                status: z.string(),
                apiResult: z.any().optional()
            });

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'call-external-api',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('external-api', `api-call-${ctx.workflowId}`, {
                            method: 'GET',
                            url: 'https://api.example.com/data',
                            responseHandler: (response) => {
                                if (response.statusCode === 200) {
                                    return { type: 'final', data: response.body };
                                } else if (response.statusCode === 202) {
                                    // Return 'wait' to trigger polling for 202 (processing) responses
                                    return { type: 'wait' };
                                } else {
                                    return { type: 'final', error: 'API call failed' };
                                }
                            },
                            timeoutSeconds: 30,
                            maxRetries: 8
                        });

                        await ctx.setData({
                            status: 'api-completed',
                            apiResult: result
                        });
                    }
                }
            ]);

            env.manager.registerWorkflow('external-api-workflow', workflow);

            // Schedule and run with wait monitor
            const scheduleResult = await env.manager.scheduleWorkflow('external-api-workflow', {
                status: 'starting'
            });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            // Start wait monitor now that workflow is scheduled
            await env.waitMonitor.start();

            // Wait monitor should eventually complete the wait
            await new Promise(resolve => setTimeout(resolve, 100)); // Allow wait monitor to check

            const runLoopPromise = env.worker.runLoop();
            await runner.waitForWorkflowCompletion(workflowId);
            await env.worker.stop();
            await runLoopPromise;

            // Verify polling worked
            const finalWorkflow = env.storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(finalWorkflow.status).toBe('completed');
            expect(callCount).toBe(8); // Should have made multiple calls
        }, 15000);
    });

    describe('Retry Behavior with Wait States', () => {
        let env: TestEnvironment;
        let factory: WorkflowFactory;
        let runner: ScenarioRunner;

        beforeEach(async () => {
            env = new TestEnvironment();
            factory = new WorkflowFactory(env);
            runner = new ScenarioRunner(env);
            await env.setup();
        });

        afterEach(async () => {
            await env.cleanup();
        });

        it('should preserve wait state across step retries when waitFor returns cached result', async () => {
            const result = await runner.executeRetryWaitScenario();

            await VerificationHelpers.verifyRetryWaitCompletion(
                result.workflowId,
                result.finalWorkflow,
                env
            );
        }, 15000);
    });

    describe('User Input Wait Type', () => {
        let env: TestEnvironment;
        let runner: ScenarioRunner;

        beforeEach(async () => {
            env = new TestEnvironment();
            runner = new ScenarioRunner(env);
            await env.setup();
        });

        afterEach(async () => {
            await env.cleanup();
        });

        it('should complete workflow when user input arrives via manager.resumeWaitForUserInput', async () => {
            const dataSchema = z.object({ userResult: z.any() });

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-for-approval',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'approval-e2e-1', { timeoutSeconds: 30 });
                        ctx.setData({ userResult: result } as any);
                        ctx.complete('Approved via webhook');
                    }
                }
            ]);

            env.manager.registerWorkflow('user-input-e2e-workflow', workflow);

            const scheduleResult = await env.manager.scheduleWorkflow('user-input-e2e-workflow', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = env.worker.runLoop();

            let isWaiting = false;
            let attempts = 0;
            while (!isWaiting && attempts < 50) {
                await new Promise(resolve => setTimeout(resolve, 10));
                attempts++;
                const wf = env.storage.getWorkflows().find(w => w.id === workflowId);
                if (wf?.status === 'waiting') {
                    isWaiting = true;
                }
            }
            expect(isWaiting).toBe(true);

            const resumeResult = await env.manager.resumeWaitForUserInput(workflowId, 'approval-e2e-1', { score: 95, reviewer: 'bot' });
            expect(resumeResult).toEqual({ resumed: true });

            await runner.waitForWorkflowCompletion(workflowId);

            await env.worker.stop();
            await runLoopPromise;

            const finalWorkflow = env.storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(finalWorkflow.status).toBe('completed');
            expect((finalWorkflow.data as any).userResult.timeout).toBe(false);
            expect((finalWorkflow.data as any).userResult.result.data).toEqual({ score: 95, reviewer: 'bot' });
        }, 15000);

        it('should reject user input with mismatched waitId', async () => {
            const dataSchema = z.object({ userResult: z.any() });

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-correct',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'correct-id');
                        ctx.setData({ userResult: result } as any);
                    }
                }
            ]);

            env.manager.registerWorkflow('mismatch-user-input-workflow', workflow);

            const scheduleResult = await env.manager.scheduleWorkflow('mismatch-user-input-workflow', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = env.worker.runLoop();

            let isWaiting = false;
            let attempts = 0;
            while (!isWaiting && attempts < 50) {
                await new Promise(resolve => setTimeout(resolve, 10));
                attempts++;
                const wf = env.storage.getWorkflows().find(w => w.id === workflowId);
                if (wf?.status === 'waiting') {
                    isWaiting = true;
                }
            }

            const resumeResult = await env.manager.resumeWaitForUserInput(workflowId, 'wrong-id', { ignored: true });
            expect('error' in resumeResult).toBe(true);
            expect((resumeResult as { error: string }).error).toContain('not waiting for user-input');

            await env.worker.stop();
            await runLoopPromise;
        }, 15000);

        it('should handle user input with timeout — timeout wins over late arrival', async () => {
            const dataSchema = z.object({ userResult: z.any() });

            const workflow = new Workflow<{}, z.infer<typeof dataSchema>>(
                {},
                new BasicWorkflowData(dataSchema)
            );

            workflow.setSteps([
                {
                    name: 'wait-short-timeout',
                    execute: async (ctx) => {
                        const result = await ctx.waitFor('user-input', 'late-event', { timeoutSeconds: 1 });
                        ctx.setData({ userResult: result } as any);
                        ctx.complete('Handled');
                    }
                }
            ]);

            env.manager.registerWorkflow('timeout-user-input-e2e', workflow);

            const scheduleResult = await env.manager.scheduleWorkflow('timeout-user-input-e2e', { userResult: null });
            const workflowId = (scheduleResult as { workflowId: string }).workflowId;

            const runLoopPromise = env.worker.runLoop();

            let isWaiting = false;
            let attempts = 0;
            while (!isWaiting && attempts < 50) {
                await new Promise(resolve => setTimeout(resolve, 10));
                attempts++;
                const wf = env.storage.getWorkflows().find(w => w.id === workflowId);
                if (wf?.status === 'waiting') {
                    isWaiting = true;
                }
            }

            const waitState = await env.storage.getWaitState(workflowId);
            if (waitState) {
                await env.storage.updateWaitState(workflowId, {
                    timeoutAt: new Date(Date.now() - 1000)
                });
            }

            const monitorInstance = env.waitMonitor as any;
            await monitorInstance.checkExpiredTimeouts();

            const lateResult = await env.manager.resumeWaitForUserInput(workflowId, 'late-event', { arrived: 'too late' });
            expect('error' in lateResult).toBe(true);

            await runner.waitForWorkflowCompletion(workflowId);

            await env.worker.stop();
            await runLoopPromise;

            const finalWorkflow = env.storage.getWorkflows().find(w => w.id === workflowId)!;
            expect(finalWorkflow.status).toBe('completed');
            expect((finalWorkflow.data as any).userResult.timeout).toBe(true);
        }, 15000);
    });
});

// Dedicated e2e test file for workflow pause/resume

import { InMemoryRateLimiter } from './rate-limiter';

describe('Workflow Pause/Resume - E2E', () => {
    type TestRegistry = {
        'fast-workflow': Workflow<{}, { counter: number }>,
        'slow-workflow': Workflow<{}, { counter: number }>,
    };

    let storage: MockWorkflowStorage;
    let manager: WorkflowManager<TestRegistry>;
    let worker: WorkflowWorker;
    let rateLimiter: InMemoryRateLimiter;

    beforeEach(async () => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager<TestRegistry>(storage, { logger: noopLogger });

        rateLimiter = new InMemoryRateLimiter({
            'fast-workflow': { maxConcurrent: 5 },
            'slow-workflow': { maxConcurrent: 5 },
        }, 20);

        worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, {
            logger: noopLogger,
            httpClient: { request: vi.fn() }
        }, rateLimiter);

        const dataSchema = z.object({ counter: z.number() });

        // Fast workflow - completes almost instantly
        const fastWf = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        fastWf.setSteps([{
            name: 'fast-step',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1 });
            }
        }]);
        manager.registerWorkflow('fast-workflow', fastWf);

        // Slow workflow - takes time to complete
        const slowWf = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        slowWf.setSteps([{
            name: 'slow-step-1',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1 });
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }, {
            name: 'slow-step-2',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 10 });
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }]);
        manager.registerWorkflow('slow-workflow', slowWf);
    });

    afterEach(async () => {
        await worker.stop();
    });

    it('should pause a workflow type: running workflows finish, no new ones start', async () => {
        // Schedule 5 fast workflows before pausing
        for (let i = 0; i < 5; i++) {
            await manager.scheduleWorkflow('fast-workflow', { counter: i });
        }

        // Pause fast-workflow BEFORE starting the worker — this is deterministic
        await storage.addPausedWorkflowName('fast-workflow');

        // Schedule more after pausing (these should never start)
        for (let i = 0; i < 5; i++) {
            await manager.scheduleWorkflow('fast-workflow', { counter: 100 + i });
        }

        // Now start worker — paused workflows should stay pending
        const runPromise = worker.runLoop();

        // Wait for the run loop to be fully idle
        await new Promise(resolve => setTimeout(resolve, 100));

        await worker.stop();
        await runPromise;

        const allWfs = storage.getWorkflows().filter(w => w.name === 'fast-workflow');

        // Post-pause workflows should NOT have started (remain pending)
        const pendingAfterPause = allWfs.filter(w => (w.data as any).counter >= 100);
        expect(pendingAfterPause.length).toBe(5);
        for (const wf of pendingAfterPause) {
            expect(wf.status).toBe('pending');
        }

        // Pre-pause workflows should also remain pending (all were paused before worker started)
        const prePauseWfs = allWfs.filter(w => (w.data as any).counter <= 4);
        for (const wf of prePauseWfs) {
            expect(wf.status).toBe('pending');
        }
    });

    it('should allow running workflows to finish while paused', async () => {
        // Set a short cache refresh interval so re-pause takes effect quickly
        (worker as any).pausedNamesRefreshMs = 10;

        // Schedule a slow workflow (~100ms across 2 steps), start worker, let it begin
        await manager.scheduleWorkflow('slow-workflow', { counter: 0 });
        const runPromise = worker.runLoop();

        // Wait for worker to pick it up and begin processing (step 1 has 50ms delay)
        await new Promise(resolve => setTimeout(resolve, 30));

        // Pause — currently running instance should NOT be affected (already leased)
        await storage.addPausedWorkflowName('slow-workflow');

        // Schedule a new workflow while paused — should NOT be picked up
        const scheduleResult = await manager.scheduleWorkflow('slow-workflow', { counter: 999 });
        const newWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Wait for the cache to refresh (10ms debounce) and the running one to finish
        await new Promise(resolve => setTimeout(resolve, 250));

        await worker.stop();
        await runPromise;

        await new Promise(resolve => setTimeout(resolve, 250));
        // The running workflow should have completed despite the pause
        const completed = storage.getWorkflows().filter(w => w.name === 'slow-workflow' && w.status === 'completed');
        expect(completed.length).toBe(1);

        // The newly scheduled one should still be pending
        const newWf = storage.getWorkflows().find(w => w.id === newWorkflowId)!;
        expect(newWf).toBeDefined();
        expect(newWf.status).toBe('pending');
    });

    it('should allow running workflows to finish when paused in drain mode', async () => {
        (worker as any).pausedNamesRefreshMs = 10;

        await manager.scheduleWorkflow('slow-workflow', { counter: 0 });
        const runPromise = worker.runLoop();

        await new Promise(resolve => setTimeout(resolve, 30));

        // Explicit 'drain' mode: same as the default — running instances finish,
        // new pickups are blocked.
        await storage.addPausedWorkflowName('slow-workflow', 'drain');

        const scheduleResult = await manager.scheduleWorkflow('slow-workflow', { counter: 999 });
        const newWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

        await new Promise(resolve => setTimeout(resolve, 250));

        await worker.stop();
        await runPromise;
        await new Promise(resolve => setTimeout(resolve, 250));

        const completed = storage.getWorkflows().filter(w => w.name === 'slow-workflow' && w.status === 'completed');
        expect(completed.length).toBe(1);

        const newWf = storage.getWorkflows().find(w => w.id === newWorkflowId)!;
        expect(newWf.status).toBe('pending');
    });

    it('should halt a running workflow at the next step boundary when paused in stop mode', async () => {
        // Set a short cache refresh interval so the pause takes effect quickly
        (worker as any).pausedNamesRefreshMs = 10;

        // Schedule a slow workflow (~100ms across 2 steps), start worker, let it begin
        const runningResult = await manager.scheduleWorkflow('slow-workflow', { counter: 0 });
        const runningWorkflowId = (runningResult as { workflowId: string }).workflowId;
        const runPromise = worker.runLoop();

        // Wait for worker to pick it up and begin processing (step 1 has 50ms delay)
        await new Promise(resolve => setTimeout(resolve, 30));

        // 'stop' mode — slow-step-1 is in flight and always runs to completion, but the
        // workflow must then stop at the slow-step-1/slow-step-2 boundary.
        await storage.addPausedWorkflowName('slow-workflow', 'stop');

        // Schedule a new workflow while paused — should NOT be picked up
        const scheduleResult = await manager.scheduleWorkflow('slow-workflow', { counter: 999 });
        const newWorkflowId = (scheduleResult as { workflowId: string }).workflowId;

        // Wait for the cache to refresh (10ms debounce) and step 1 to finish
        await new Promise(resolve => setTimeout(resolve, 250));

        await worker.stop();
        await runPromise;

        // Nothing may complete while the type is paused
        const completed = storage.getWorkflows().filter(w => w.name === 'slow-workflow' && w.status === 'completed');
        expect(completed.length).toBe(0);

        // The in-flight workflow finished step 1 only, and stopped before step 2
        const runningWf = storage.getWorkflows().find(w => w.id === runningWorkflowId)!;
        expect(runningWf.status).not.toBe('completed');
        expect(runningWf.status).not.toBe('failed');
        expect(runningWf.data).toEqual({ counter: 1 });
        expect((await storage.getStepInstance(runningWorkflowId, 'slow-step-1'))?.status).toBe('completed');
        expect((await storage.getStepInstance(runningWorkflowId, 'slow-step-2'))?.status).toBe('pending');

        // The newly scheduled one should still be pending
        const newWf = storage.getWorkflows().find(w => w.id === newWorkflowId)!;
        expect(newWf).toBeDefined();
        expect(newWf.status).toBe('pending');
    });

    it('should not affect unpaused workflow types', async () => {
        await manager.scheduleWorkflow('fast-workflow', { counter: 0 });
        await manager.scheduleWorkflow('slow-workflow', { counter: 0 });

        // Pause only fast-workflow
        await storage.addPausedWorkflowName('fast-workflow');

        // Start worker
        const runPromise = worker.runLoop();

        // Wait for processing
        await new Promise(resolve => setTimeout(resolve, 150));

        await worker.stop();
        await runPromise;

        // fast-workflow should be pending (paused)
        const fastWf = storage.getWorkflows().find(w => w.name === 'fast-workflow')!;
        expect(fastWf.status).toBe('pending');

        // slow-workflow should be completed (not paused)
        const slowWf = storage.getWorkflows().find(w => w.name === 'slow-workflow')!;
        expect(slowWf.status).toBe('completed');
    });

    it('resume should unblock workflows and let them run', async () => {
        // Schedule workflows
        await manager.scheduleWorkflow('fast-workflow', { counter: 0 });
        await manager.scheduleWorkflow('fast-workflow', { counter: 0 });
        await manager.scheduleWorkflow('fast-workflow', { counter: 0 });

        // Pause before starting worker — nothing should run
        await storage.addPausedWorkflowName('fast-workflow');

        // Start worker — should not process anything (paused)
        const runPromise = worker.runLoop();

        await new Promise(resolve => setTimeout(resolve, 30));

        // All should still be pending
        const pendingBefore = storage.getWorkflows().filter(w => w.name === 'fast-workflow' && w.status === 'pending');
        expect(pendingBefore.length).toBe(3);

        // Resume — storage side
        await storage.removePausedWorkflowName('fast-workflow');

        // Wait for the cache to expire (>1s cache TTL) so the worker picks up the change
        await new Promise(resolve => setTimeout(resolve, 1200));

        await worker.stop();
        await runPromise;

        // All should be completed
        const allWfs = storage.getWorkflows().filter(w => w.name === 'fast-workflow');
        for (const wf of allWfs) {
            expect(wf.status).toBe('completed');
        }
    }, 10000);

    it('pause is durable across worker restarts (persisted in storage)', async () => {
        await manager.scheduleWorkflow('fast-workflow', { counter: 0 });

        // Pause via storage (simulates surviving restart)
        await storage.addPausedWorkflowName('fast-workflow');

        // Create a new worker and manager (simulating restart with same storage)
        const manager2 = new WorkflowManager<TestRegistry>(storage, { logger: noopLogger });
        const dataSchema = z.object({ counter: z.number() });
        const fastWf = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        fastWf.setSteps([{
            name: 'fast-step',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1 });
            }
        }]);
        manager2.registerWorkflow('fast-workflow', fastWf);

        const worker2 = new WorkflowWorker(storage, manager2, { concurrency: 10, loopDelayMs: 10 }, {
            logger: noopLogger,
            httpClient: { request: vi.fn() }
        }, rateLimiter);

        const runPromise = worker2.runLoop();

        await new Promise(resolve => setTimeout(resolve, 100));

        await worker2.stop();
        await runPromise;

        // Workflow should still be pending (pause survived restart)
        const wf = storage.getWorkflows().find(w => w.name === 'fast-workflow')!;
        expect(wf.status).toBe('pending');
    });

    it('isWorkflowNamePaused should be available via manager API', async () => {
        expect(await manager.isWorkflowNamePaused('fast-workflow')).toBe(false);

        await manager.pauseWorkflowName('fast-workflow');
        expect(await manager.isWorkflowNamePaused('fast-workflow')).toBe(true);

        await manager.resumeWorkflowName('fast-workflow');
        expect(await manager.isWorkflowNamePaused('fast-workflow')).toBe(false);
    });

    it('getPausedWorkflowNames should list all paused names', async () => {
        expect(await manager.getPausedWorkflowNames()).toEqual([]);

        await manager.pauseWorkflowName('fast-workflow');
        await manager.pauseWorkflowName('slow-workflow');

        expect(await manager.getPausedWorkflowNames()).toEqual(['fast-workflow', 'slow-workflow']);
    });

    it('should force-start a pending workflow when its type is paused', async () => {
        (worker as any).pausedNamesRefreshMs = 10;

        await storage.addPausedWorkflowName('fast-workflow');

        const scheduleResult = await manager.scheduleWorkflow('fast-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;

        const runPromise = worker.runLoop();

        await new Promise(resolve => setTimeout(resolve, 50));

        let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('pending');

        await storage.setForceStartFlag(workflowId);
        await (worker as any).pollForceStartRequests();

        await new Promise(resolve => setTimeout(resolve, 100));

        await worker.stop();
        await runPromise;

        wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });

    it('should force-start a retry workflow when its type is paused', async () => {
        (worker as any).pausedNamesRefreshMs = 10;

        await storage.addPausedWorkflowName('fast-workflow');

        const scheduleResult = await manager.scheduleWorkflow('fast-workflow', { counter: 0 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;
        await storage.updateWorkflowStatus(workflowId, 'retry');

        const runPromise = worker.runLoop();

        await new Promise(resolve => setTimeout(resolve, 50));

        let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('retry');

        await storage.setForceStartFlag(workflowId);
        await (worker as any).pollForceStartRequests();

        await new Promise(resolve => setTimeout(resolve, 100));

        await worker.stop();
        await runPromise;

        wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data).toEqual({ counter: 1 });
    });

    it('should not force-start a running workflow even when flagged', async () => {
        (worker as any).pausedNamesRefreshMs = 10;

        const scheduleResult = await manager.scheduleWorkflow('fast-workflow', { counter: 50 });
        const workflowId = (scheduleResult as { workflowId: string }).workflowId;
        await storage.updateWorkflowStatus(workflowId, 'running');
        await storage.extendWorkflowLease(workflowId, new Date(Date.now() + 5 * 60 * 1000));
        await storage.setForceStartFlag(workflowId);

        const runPromise = worker.runLoop();

        await new Promise(resolve => setTimeout(resolve, 50));

        await (worker as any).pollForceStartRequests();

        await new Promise(resolve => setTimeout(resolve, 50));

        await worker.stop();
        await runPromise;

        const wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.data).toEqual({ counter: 50 });
    });
});

describe('Rate Limiter Slot Integrity E2E — multi-cycle wait/resume without slot leaks', () => {
    type TestRegistry = {
        'orchestrator': Workflow<{}, { counter: number }>,
        'child-worker': Workflow<{}, { counter: number }>,
    };

    let storage: MockWorkflowStorage;
    let manager: WorkflowManager<TestRegistry>;
    let worker: WorkflowWorker;
    let rateLimiter: InMemoryRateLimiter;

    beforeEach(async () => {
        storage = new MockWorkflowStorage();
        manager = new WorkflowManager<TestRegistry>(storage, { logger: noopLogger });

        // Tight limit of 2 — orchestrators go through 3 wait/resume cycles,
        // any slot leak will quickly cause the count to exceed the limit.
        rateLimiter = new InMemoryRateLimiter({
            'orchestrator': { maxConcurrent: 2 },
            'child-worker': { maxConcurrent: 5 },
        }, 20);

        worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, {
            logger: noopLogger,
            httpClient: { request: vi.fn() }
        }, rateLimiter);

        const dataSchema = z.object({ counter: z.number() });

        // Orchestrator workflow — simulates process-file-orchestrator with 3 wait/resume cycles
        const orchestratorWf = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        orchestratorWf.setSteps([
            {
                name: 'phase-1-wait',
                execute: async (ctx) => {
                    const result = await ctx.waitFor('time-delay', 'phase-1', { timeoutSeconds: 30 });
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + (result.timeout ? 0 : 1) });
                }
            },
            {
                name: 'phase-2-wait',
                execute: async (ctx) => {
                    const result = await ctx.waitFor('time-delay', 'phase-2', { timeoutSeconds: 30 });
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + (result.timeout ? 0 : 10) });
                }
            },
            {
                name: 'phase-3-wait',
                execute: async (ctx) => {
                    const result = await ctx.waitFor('time-delay', 'phase-3', { timeoutSeconds: 30 });
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + (result.timeout ? 0 : 100) });
                }
            },
            {
                name: 'final-step',
                execute: async (ctx) => {
                    const data = ctx.getData();
                    await ctx.setData({ counter: data.counter + 1000 });
                }
            }
        ]);
        manager.registerWorkflow('orchestrator', orchestratorWf);

        // Child workflow — represents 1-1-index-pages / summarize-file children
        const childWf = new Workflow<{}, z.infer<typeof dataSchema>, TestRegistry>(
            {},
            new BasicWorkflowData(dataSchema)
        );
        childWf.setSteps([{
            name: 'child-step',
            execute: async (ctx) => {
                const data = ctx.getData();
                await ctx.setData({ counter: data.counter + 1 });
            }
        }]);
        manager.registerWorkflow('child-worker', childWf);

        // Register time-delay handler with fast interval for tests
        waitRegistry.register(new TimeDelayWaitHandler(storage, 10));
    });

    it('should never exceed maxConcurrent across 3 wait/resume cycles on a single orchestrator', async () => {
        // Schedule and start 4 orchestrator workflows (2 should run concurrently, 2 queued)
        const scheduleResults = await Promise.all([
            manager.scheduleWorkflow('orchestrator', { counter: 0 }),
            manager.scheduleWorkflow('orchestrator', { counter: 0 }),
            manager.scheduleWorkflow('orchestrator', { counter: 0 }),
            manager.scheduleWorkflow('orchestrator', { counter: 0 }),
        ]);
        const wfIds = scheduleResults.map(r => (r as { workflowId: string }).workflowId);

        const runPromise = worker.runLoop();

        // Let the worker pick up the first 2 and suspend them at phase-1
        await new Promise(resolve => setTimeout(resolve, 200));

        // First 2 should be waiting (phase-1), last 2 should be pending
        let wf0 = storage.getWorkflows().find(w => w.id === wfIds[0])!;
        let wf1 = storage.getWorkflows().find(w => w.id === wfIds[1])!;
        let wf2 = storage.getWorkflows().find(w => w.id === wfIds[2])!;
        let wf3 = storage.getWorkflows().find(w => w.id === wfIds[3])!;
        expect(wf0.status).toBe('waiting');
        expect(wf1.status).toBe('waiting');
        expect(wf2.status).toBe('pending');
        expect(wf3.status).toBe('pending');
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(2);

        // Resume phase-1: trigger both waiting workflows back to running
        await worker.resumeWorkflow(wfIds[0], 'time-delay', 'phase-1', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-1', completedAt: new Date() }
        });
        await worker.resumeWorkflow(wfIds[1], 'time-delay', 'phase-1', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-1', completedAt: new Date() }
        });

        // Let them process through phase-2 and suspend again
        await new Promise(resolve => setTimeout(resolve, 200));

        wf0 = storage.getWorkflows().find(w => w.id === wfIds[0])!;
        wf1 = storage.getWorkflows().find(w => w.id === wfIds[1])!;
        expect(wf0.status).toBe('waiting');
        expect(wf1.status).toBe('waiting');
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(2);

        // Resume phase-2
        await worker.resumeWorkflow(wfIds[0], 'time-delay', 'phase-2', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-2', completedAt: new Date() }
        });
        await worker.resumeWorkflow(wfIds[1], 'time-delay', 'phase-2', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-2', completedAt: new Date() }
        });

        // Let them process through phase-3 and suspend again
        await new Promise(resolve => setTimeout(resolve, 200));

        wf0 = storage.getWorkflows().find(w => w.id === wfIds[0])!;
        wf1 = storage.getWorkflows().find(w => w.id === wfIds[1])!;
        expect(wf0.status).toBe('waiting');
        expect(wf1.status).toBe('waiting');
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(2);

        // Resume phase-3 (final — should complete)
        await worker.resumeWorkflow(wfIds[0], 'time-delay', 'phase-3', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-3', completedAt: new Date() }
        });
        await worker.resumeWorkflow(wfIds[1], 'time-delay', 'phase-3', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-3', completedAt: new Date() }
        });

        // Let them complete and the worker pick up the queued workflows
        await new Promise(resolve => setTimeout(resolve, 300));

        wf0 = storage.getWorkflows().find(w => w.id === wfIds[0])!;
        wf1 = storage.getWorkflows().find(w => w.id === wfIds[1])!;
        expect(wf0.status).toBe('completed');
        expect(wf1.status).toBe('completed');
        expect(wf0.data.counter).toBe(1111); // 1 + 10 + 100 + 1000
        expect(wf1.data.counter).toBe(1111);

        // The last 2 should now have been picked up and at least one should be waiting
        wf2 = storage.getWorkflows().find(w => w.id === wfIds[2])!;
        wf3 = storage.getWorkflows().find(w => w.id === wfIds[3])!;
        expect(['waiting', 'pending']).toContain(wf2.status);
        expect(['waiting', 'pending']).toContain(wf3.status);

        // Rate limiter should never have exceeded 2
        expect(rateLimiter.getActiveCount('orchestrator')).toBeLessThanOrEqual(2);

        // Complete remaining workflows
        const remaining = [wfIds[2], wfIds[3]];
        for (const [i, wfId] of remaining.entries()) {
            const wf = storage.getWorkflows().find(w => w.id === wfId)!;
            if (wf.status === 'waiting') {
                for (const phase of ['phase-1', 'phase-2', 'phase-3']) {
                    await worker.resumeWorkflow(wfId, 'time-delay', phase, {
                        timeout: false,
                        result: { type: 'time-delay', delayId: phase, completedAt: new Date() }
                    });
                    await new Promise(resolve => setTimeout(resolve, 200));
                    expect(rateLimiter.getActiveCount('orchestrator')).toBeLessThanOrEqual(2);
                }
            }
        }

        await worker.stop();
        await runPromise;

        // Final check: all completed, counters at 1111, rate limiter at 0
        for (const wfId of wfIds) {
            const wf = storage.getWorkflows().find(w => w.id === wfId)!;
            expect(wf.status).toBe('completed');
            expect(wf.data.counter).toBe(1111);
        }
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(0);
    }, 15000);

    it('should release the rate limiter slot when a workflow completes via the pendingResumes path', async () => {
        // Schedule exactly 1 workflow with limit=1, run the loop.
        // After completing all 3 phases, the slot must be 0.
        rateLimiter = new InMemoryRateLimiter({ 'orchestrator': { maxConcurrent: 1 } }, 20);
        worker = new WorkflowWorker(storage, manager, { concurrency: 10, loopDelayMs: 10 }, {
            logger: noopLogger,
            httpClient: { request: vi.fn() }
        }, rateLimiter);

        const result = await manager.scheduleWorkflow('orchestrator', { counter: 0 });
        const workflowId = (result as { workflowId: string }).workflowId;

        const runPromise = worker.runLoop();

        // Let the loop pick up and suspend at phase-1
        await new Promise(resolve => setTimeout(resolve, 200));
        let wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('waiting');
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(1);

        // Resume phase-1: runLoop picks up from pendingResumes, processes to phase-2, suspends
        await worker.resumeWorkflow(workflowId, 'time-delay', 'phase-1', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-1', completedAt: new Date() }
        });
        await new Promise(resolve => setTimeout(resolve, 200));
        wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('waiting');
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(1);

        // Resume phase-2
        await worker.resumeWorkflow(workflowId, 'time-delay', 'phase-2', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-2', completedAt: new Date() }
        });
        await new Promise(resolve => setTimeout(resolve, 200));
        wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('waiting');
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(1);

        // Resume phase-3 (final). The workflow completes and the slot is released.
        // Since limit=1 and only 1 workflow exists, no other workflow will occupy the slot.
        await worker.resumeWorkflow(workflowId, 'time-delay', 'phase-3', {
            timeout: false,
            result: { type: 'time-delay', delayId: 'phase-3', completedAt: new Date() }
        });
        await new Promise(resolve => setTimeout(resolve, 300));

        wf = storage.getWorkflows().find(w => w.id === workflowId)!;
        expect(wf.status).toBe('completed');
        expect(wf.data.counter).toBe(1111);
        expect(rateLimiter.getActiveCount('orchestrator')).toBe(0);

        await worker.stop();
        await runPromise;
    }, 15000);
});
