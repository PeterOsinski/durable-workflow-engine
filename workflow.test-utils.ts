import { vi } from 'vitest';
import { WorkflowStepContext, BaseRegistry, JsonValue } from './workflow';
import { DI } from '../apps/di';

export interface MockStepContextResult<T, D, Registry extends BaseRegistry = BaseRegistry> {
    context: WorkflowStepContext<T, D, Registry>;
    getDataChanges: () => Partial<D>[];
    getScheduledWorkflows: () => Array<{ name: keyof Registry, data: any }>;
    getCurrentData: () => D;
    getLogger: () => DI._Logger;
}

/**
 * Creates a mock WorkflowStepContext for testing individual workflow steps in isolation.
 * This allows testing step logic without running full workflows.
 */
export function createMockStepContext<T, D, Registry extends BaseRegistry = BaseRegistry>(options: {
    deps: T;
    initialData: D;
    logger?: DI._Logger;
    registry?: Registry;
}): MockStepContextResult<T, D, Registry> {
    const dataChanges: Partial<D>[] = [];
    const scheduledWorkflows: Array<{ name: keyof Registry, data: any }> = [];
    const onceResults = new Map<string, unknown>();
    let currentData = options.initialData;

    // Create mock logger if not provided
    const mockLogger = options.logger || {
        logger: {
            info: vi.fn(),
            error: vi.fn(),
            warn: vi.fn(),
            debug: vi.fn(),
            modules: {},
            ctxId: 'test',
            context: {},
            formatLogEntry: vi.fn(),
            setContext: vi.fn(),
            clone: vi.fn(),
            createChild: vi.fn()
        }
    } as unknown as DI._Logger;

    const context: WorkflowStepContext<T, D, Registry> = {
        workflowId: 'mock-workflow-id',
        getDeps: () => options.deps as any,
        getData: () => currentData,
        setData: async (partialData: Partial<D>) => {
            const merged = { ...currentData, ...partialData } as D;
            currentData = merged;
            dataChanges.push(partialData);
            return {};
        },
        scheduleWorkflow: async (name, data) => {
            scheduledWorkflows.push({ name, data });
            return { workflowId: `mock-${String(name)}-${Date.now()}` };
        },
        findWorkflow(id, customId) {
            throw new Error('Not implemented')
        },
        waitFor: async (type, id, options) => {
            throw new Error('Not implemented - use real workflow context for waitFor testing')
        },
        createWorkflowGroup: async (name) => {
            return `mock-group-${Date.now()}`;
        },
        addWorkflowToGroup: async (groupId, workflowId) => {
            // Mock implementation - do nothing
        },
        once: async <T extends JsonValue>(fn: () => Promise<T> | T, onceOptions: { name: string; key?: string }) => {
            const onceKey = `${onceOptions.name}:${onceOptions.key ?? ''}`;
            if (onceResults.has(onceKey)) {
                return onceResults.get(onceKey) as T;
            }
            const result = await fn();
            onceResults.set(onceKey, result);
            return result;
        },
        error: (message: string, data?: Record<string, unknown>) => {
            throw new Error(`Workflow terminated by step error: ${message}`);
        },
        complete: (message: string, data?: Record<string, unknown>) => {
            throw new Error(`Workflow completed by step: ${message}`);
        },
        abort: (message: string, data?: Record<string, unknown>) => {
            throw new Error(`Workflow aborted by step: ${message}`);
        },
        assert: ((truthy: boolean, errMsg: string) => {
            if (!truthy) {
                throw new Error(`Assertion failed: ${errMsg}`);
            }
        }) as any,
        logger: mockLogger
    };

    return {
        context,
        getDataChanges: () => [...dataChanges], // Return copy to prevent mutation
        getScheduledWorkflows: () => [...scheduledWorkflows], // Return copy to prevent mutation
        getCurrentData: () => currentData,
        getLogger: () => mockLogger
    };
}
