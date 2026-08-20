import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { Workflow, CreateWorkflow } from './workflow';
import { BasicWorkflowData } from './workflow-data';

describe('Workflow - TerminationCallback', () => {
    it('should not have a terminationCallback by default', () => {
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        );

        const def = workflow.getDefinition();
        expect(def.terminationCallback).toBeUndefined();
    });

    it('should set and return terminationCallback via setTerminationCallback', () => {
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        );

        const cb = vi.fn();
        workflow.setTerminationCallback(cb);

        const def = workflow.getDefinition();
        expect(def.terminationCallback).toBe(cb);
    });

    it('should allow chaining setTerminationCallback and return the same instance', () => {
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        );

        const cb = vi.fn();
        const result = workflow.setTerminationCallback(cb);

        expect(result).toBe(workflow);
    });

    it('should replace previously set terminationCallback when called again', () => {
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        );

        const cb1 = vi.fn();
        const cb2 = vi.fn();

        workflow.setTerminationCallback(cb1);
        workflow.setTerminationCallback(cb2);

        const def = workflow.getDefinition();
        expect(def.terminationCallback).toBe(cb2);
    });

    it('should include terminationCallback in getDefinition along with other fields', () => {
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        );

        workflow.setSteps([{ name: 'step1', execute: async () => { } }]);
        workflow.setMaxRetries(5);
        workflow.setRetryDelayMs(2000);
        workflow.setTracingContextExtractor(data => ({ id: 'test' }));

        const cb = vi.fn();
        workflow.setTerminationCallback(cb);

        const def = workflow.getDefinition();
        expect(def.steps).toHaveLength(1);
        expect(def.maxRetries).toBe(5);
        expect(def.retryDelayMs).toBe(2000);
        expect(def.tracingContextExtractor).toBeDefined();
        expect(def.terminationCallback).toBe(cb);
    });
});

describe('Workflow - TerminationCallback via CreateWorkflow', () => {
    it('should support setTerminationCallback through CreateWorkflow fluent API', () => {
        const cb = vi.fn();
        type TestRegistry = {
            'test': Workflow<{ dep: () => string }, { counter: number }>
        };

        const workflow = CreateWorkflow<{ dep: () => string }, { counter: number }, TestRegistry>(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        ).setTerminationCallback(cb);

        const def = workflow.getDefinition();
        expect(def.terminationCallback).toBe(cb);
    });
});

describe('Workflow - getDefinition completeness', () => {
    it('should return TerminatiationInfo-compatible status field', () => {
        const workflow = new Workflow(
            { dep: () => 'test' },
            new BasicWorkflowData(z.object({ counter: z.number() }))
        );

        const cb = vi.fn();
        workflow.setTerminationCallback(cb);

        const def = workflow.getDefinition();
        expect(def.terminationCallback).toBe(cb);

        // Verify the callback can be invoked with proper TerminationInfo shape
        const deps = { dep: () => 'test' };
        const data = { counter: 1 };
        const info = {
            workflowId: 'wf-123',
            status: 'completed' as const,
            statusMessage: 'Done',
            statusData: { key: 'value' },
        };

        def.terminationCallback!(deps, data, info, { logger: {} as any });
        expect(cb).toHaveBeenCalledWith(deps, data, info, { logger: {} as any });
    });
});
