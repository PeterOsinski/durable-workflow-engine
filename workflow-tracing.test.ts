import { describe, it, expect, vi, beforeEach, type MockedFunction } from 'vitest';
import {
    BaseTracer,
    createTracedDeps,
    type Tracer,
    type DependencyTracingPlugin,
    type TracingContext
} from './workflow-tracing';
import { WorkflowStatus, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions, Workflow, CreateWorkflow } from './workflow';
import { BasicWorkflowData } from './workflow-data';
import { LLMTracingPlugin } from '../workflow-plugins/llm-tracing-plugin';
import { z } from 'zod';
import { noopLogger } from '../utils/logger';

// Mock plugin for testing
class MockTracingPlugin implements DependencyTracingPlugin {
    name: string;
    shouldTrace: MockedFunction<(target: any, method: string | symbol) => boolean>;
    trace: MockedFunction<(context: TracingContext, target: any, method: string | symbol, args: any[], result: any) => void>;

    constructor(name: string) {
        this.name = name;
        this.shouldTrace = vi.fn();
        this.trace = vi.fn();
    }
}

describe('BaseTracer', () => {
    let tracer: BaseTracer;

    beforeEach(() => {
        tracer = new BaseTracer();
    });

    describe('Base workflow tracing methods', () => {
        it('should have no-op implementations by default', () => {
            // These should not throw and should be callable
            expect(() => {
                tracer.startWorkflow('wf-1', 'test-workflow', 'trace-1');
                tracer.endWorkflow('wf-1', 'completed' as WorkflowStatus);
                tracer.startStep('step-1', 'test-step', 'wf-1');
                tracer.endStep('step-1', 'completed' as StepStatus);
                tracer.scheduleWorkflow('new-workflow', { data: 'test' }, { traceId: 'trace-1' });
                tracer.error('test error', { code: 500 });
                tracer.complete('test complete', { result: 'success' });
                tracer.abort('test abort', { reason: 'cancelled' });
            }).not.toThrow();
        });

        it('should accept all required parameters', () => {
            const workflowId = 'test-workflow-123';
            const stepId = 'test-step-456';
            const traceId = 'test-trace-789';
            const status: WorkflowStatus = 'completed';
            const stepStatus: StepStatus = 'completed';
            const data: WorkflowDataObject = { key: 'value' };
            const options: ScheduleWorkflowOptions = { traceId: 'parent-trace' };

            expect(() => {
                tracer.startWorkflow(workflowId, 'workflow-name', traceId);
                tracer.endWorkflow(workflowId, status);
                tracer.startStep(stepId, 'step-name', workflowId);
                tracer.endStep(stepId, stepStatus);
                tracer.scheduleWorkflow('workflow-type', data, options);
                tracer.error('error message', { details: 'test' });
                tracer.complete('complete message', { result: 'ok' });
                tracer.abort('abort message', { reason: 'test' });
            }).not.toThrow();
        });
    });

    describe('Plugin management', () => {
        let plugin1: MockTracingPlugin;
        let plugin2: MockTracingPlugin;

        beforeEach(() => {
            plugin1 = new MockTracingPlugin('plugin-1');
            plugin2 = new MockTracingPlugin('plugin-2');
        });

        it('should start with no plugins', () => {
            expect(tracer.getDependencyPlugins()).toEqual([]);
        });

        it('should add plugins', () => {
            tracer.addDependencyPlugin(plugin1);
            expect(tracer.getDependencyPlugins()).toEqual([plugin1]);

            tracer.addDependencyPlugin(plugin2);
            expect(tracer.getDependencyPlugins()).toEqual([plugin1, plugin2]);
        });

        it('should replace plugin with same name', () => {
            const plugin1v2 = new MockTracingPlugin('plugin-1'); // Same name as plugin1

            tracer.addDependencyPlugin(plugin1);
            expect(tracer.getDependencyPlugins()).toEqual([plugin1]);

            tracer.addDependencyPlugin(plugin1v2);
            expect(tracer.getDependencyPlugins()).toEqual([plugin1v2]);
        });

        it('should remove plugins by name', () => {
            tracer.addDependencyPlugin(plugin1);
            tracer.addDependencyPlugin(plugin2);
            expect(tracer.getDependencyPlugins()).toEqual([plugin1, plugin2]);

            tracer.removeDependencyPlugin('plugin-1');
            expect(tracer.getDependencyPlugins()).toEqual([plugin2]);

            tracer.removeDependencyPlugin('plugin-2');
            expect(tracer.getDependencyPlugins()).toEqual([]);
        });

        it('should handle removing non-existent plugin', () => {
            tracer.addDependencyPlugin(plugin1);
            expect(tracer.getDependencyPlugins()).toEqual([plugin1]);

            tracer.removeDependencyPlugin('non-existent');
            expect(tracer.getDependencyPlugins()).toEqual([plugin1]);
        });

        it('should return copy of plugins array', () => {
            tracer.addDependencyPlugin(plugin1);
            const plugins = tracer.getDependencyPlugins();
            plugins.push(plugin2); // Modify the returned array

            // Original should be unchanged
            expect(tracer.getDependencyPlugins()).toEqual([plugin1]);
        });
    });

    describe('Dependency tracing integration', () => {
        let plugin: MockTracingPlugin;
        let context: TracingContext;

        beforeEach(() => {
            plugin = new MockTracingPlugin('test-plugin');
            tracer.addDependencyPlugin(plugin);
            context = {
                workflowId: 'wf-123',
                stepId: 'step-456',
                traceId: 'trace-789'
            };
        });

        it('should call plugin trace method when shouldTrace returns true', async () => {
            plugin.shouldTrace.mockReturnValue(true);

            const deps = { testMethod: (arg1: string, arg2: string) => 'result' };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            const result = tracedDeps.testMethod('arg1', 'arg2'); // Sync function, no await

            expect(result).toBe('result');
            expect(plugin.shouldTrace).toHaveBeenCalledWith(deps, 'testMethod');
            expect(plugin.trace).toHaveBeenCalledWith(
                context,
                deps,
                'testMethod',
                ['arg1', 'arg2'],
                'result'
            );
        });

        it('should not call plugin trace method when shouldTrace returns false', async () => {
            plugin.shouldTrace.mockReturnValue(false);

            const deps = { testMethod: () => 'result' };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            tracedDeps.testMethod(); // Sync function, no await

            expect(plugin.shouldTrace).toHaveBeenCalledWith(deps, 'testMethod');
            expect(plugin.trace).not.toHaveBeenCalled();
        });

        it('should handle async methods', async () => {
            plugin.shouldTrace.mockReturnValue(true);

            const deps = {
                async asyncMethod(arg: string) {
                    return Promise.resolve('async-result');
                }
            };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            const result = await tracedDeps.asyncMethod('test-arg');

            expect(result).toBe('async-result');
            expect(plugin.trace).toHaveBeenCalledWith(
                context,
                deps,
                'asyncMethod',
                ['test-arg'],
                'async-result'
            );
        });

        it('should handle method errors', async () => {
            plugin.shouldTrace.mockReturnValue(true);

            const error = new Error('test error');
            const deps = {
                failingMethod() {
                    throw error;
                    return
                }
            };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            expect(() => tracedDeps.failingMethod()).toThrow(error); // Sync function throws directly
            expect(plugin.trace).toHaveBeenCalledWith(
                context,
                deps,
                'failingMethod',
                [],
                undefined // Error thrown, no result
            );
        });

        it('should handle multiple plugins - first matching plugin wins', async () => {
            const plugin2 = new MockTracingPlugin('plugin-2');
            plugin.shouldTrace.mockReturnValue(true);
            plugin2.shouldTrace.mockReturnValue(true);

            tracer.addDependencyPlugin(plugin2);

            const deps = { testMethod: () => 'result' };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            tracedDeps.testMethod(); // Sync function, no await

            // Only first plugin should be called
            expect(plugin.trace).toHaveBeenCalledTimes(1);
            expect(plugin2.trace).not.toHaveBeenCalled();
        });

        it('should handle nested object access', async () => {
            plugin.shouldTrace.mockReturnValue(true);

            const deps = {
                nested: {
                    method: () => 'nested-result'
                }
            };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            const result = tracedDeps.nested.method(); // Sync function, no await

            expect(result).toBe('nested-result');
            expect(plugin.trace).toHaveBeenCalledWith(
                context,
                deps.nested,
                'method',
                [],
                'nested-result'
            );
        });
    });

    describe('createTracedDeps function', () => {
        it('should return original deps when no tracer provided', () => {
            const deps = { method: () => 'result' };
            const tracedDeps = createTracedDeps(deps, {} as TracingContext, undefined);

            expect(tracedDeps).toBe(deps);
        });

        it('should return original deps when tracer has no plugins', () => {
            const deps = { method: () => 'result' };
            const tracedDeps = createTracedDeps(deps, {} as TracingContext, tracer);

            expect(tracedDeps).toBe(deps);
        });

        it('should preserve non-function properties', async () => {
            const deps = {
                value: 'test',
                number: 42,
                method: () => 'result'
            };
            const tracedDeps = createTracedDeps(deps, {} as TracingContext, tracer);

            expect(tracedDeps.value).toBe('test');
            expect(tracedDeps.number).toBe(42);
            expect(tracedDeps.method()).toBe('result'); // Sync function, no await
        });

        it('should handle symbol properties', async () => {
            const symbolKey = Symbol('test');
            const deps = {
                [symbolKey]: () => 'symbol-result'
            };

            const plugin = new MockTracingPlugin('symbol-plugin');
            plugin.shouldTrace.mockReturnValue(true);
            tracer.addDependencyPlugin(plugin);

            const tracedDeps = createTracedDeps(deps, {} as TracingContext, tracer);
            const result = tracedDeps[symbolKey](); // Sync function, no await

            expect(result).toBe('symbol-result');
            expect(plugin.trace).toHaveBeenCalledWith(
                {} as TracingContext,
                deps,
                symbolKey,
                [],
                'symbol-result'
            );
        });

        it('should handle instance methods', async () => {
            class TestClass {
                constructor(public value: string) { }
                method() { return 'instance-method'; }
            }

            const plugin = new MockTracingPlugin('instance-plugin');
            plugin.shouldTrace.mockImplementation((target, method) => method === 'method');
            tracer.addDependencyPlugin(plugin);

            // Create an instance and wrap it directly
            const instance = new TestClass('test');
            const tracedInstance = createTracedDeps(instance, {} as TracingContext, tracer);
            const result = tracedInstance.method(); // Sync function, no await

            expect(result).toBe('instance-method');
            expect(plugin.trace).toHaveBeenCalledWith(
                {} as TracingContext,
                instance,
                'method',
                [],
                'instance-method'
            );
        });

        it('should work with LLM tracing plugin type safety', () => {
            // This test ensures the LLM plugin can be imported and instantiated
            const llmPlugin = new LLMTracingPlugin(noopLogger);

            expect(llmPlugin.name).toBe('llm-tracer');
            expect(llmPlugin.shouldTrace({}, 'runPrompt')).toBe(true);
            expect(llmPlugin.shouldTrace({}, 'getCapabilities')).toBe(false);
            expect(llmPlugin.shouldTrace({}, 'nonExistentMethod')).toBe(false);
        });

        it('should pass metadata from workflow context extractor', async () => {
            const plugin = new MockTracingPlugin('metadata-plugin');
            plugin.shouldTrace.mockReturnValue(true);
            tracer.addDependencyPlugin(plugin);

            const context: TracingContext = {
                workflowId: 'wf-123',
                stepId: 'step-456',
                traceId: 'trace-789',
                metadata: {
                    companyId: 'company-123',
                    workflowType: 'test-workflow'
                }
            };

            const deps = { testMethod: () => 'result' };
            const tracedDeps = createTracedDeps(deps, context, tracer);

            const result = tracedDeps.testMethod(); // Sync function, no await

            expect(result).toBe('result');
            expect(plugin.trace).toHaveBeenCalledWith(
                context,
                deps,
                'testMethod',
                [],
                'result'
            );
        });
    });

    describe('Workflow context extractor integration', () => {
        it('should extract tracing metadata from workflow data', () => {
            // Test the workflow context extractor functionality
            const TestWorkflow = new Workflow(
                {},
                new BasicWorkflowData(z.object({ testId: z.string() }))
            );

            const extractor = (data: any) => ({
                testId: data.testId,
                extracted: true
            });

            TestWorkflow.setTracingContextExtractor(extractor);

            expect(TestWorkflow.getTracingContextExtractor()).toBe(extractor);

            // Test extraction
            const testData = { testId: 'test-123' };
            const metadata = extractor(testData);
            expect(metadata).toEqual({
                testId: 'test-123',
                extracted: true
            });
        });

        it('should include extractor in workflow definition', () => {
            const TestWorkflow = new Workflow(
                {},
                new BasicWorkflowData(z.object({ testId: z.string() }))
            );

            const extractor = (data: any) => ({ testId: data.testId });
            TestWorkflow.setTracingContextExtractor(extractor);

            const definition = TestWorkflow.getDefinition();
            expect(definition.tracingContextExtractor).toBe(extractor);
        });

        it('should handle workflows without extractors', () => {
            const TestWorkflow = new Workflow(
                {},
                new BasicWorkflowData(z.object({ testId: z.string() }))
            );

            expect(TestWorkflow.getTracingContextExtractor()).toBeUndefined();

            const definition = TestWorkflow.getDefinition();
            expect(definition.tracingContextExtractor).toBeUndefined();
        });

        it('should work with CreateWorkflow fluent API', () => {
            const extractor = (data: any) => ({ companyId: data.companyId });
            const workflow = CreateWorkflow({}, new BasicWorkflowData(z.object({ companyId: z.string() })))
                .setTracingContextExtractor(extractor);

            expect(workflow.getTracingContextExtractor()).toBe(extractor);
        });

        it('should allow chaining setTracingContextExtractor calls', () => {
            const workflow = new Workflow({}, new BasicWorkflowData(z.object({ testId: z.string() })));

            const extractor1 = (data: any) => ({ id: data.testId });
            const extractor2 = (data: any) => ({ name: 'override' });

            // Should allow chaining and return the same instance
            const result = workflow
                .setTracingContextExtractor(extractor1)
                .setTracingContextExtractor(extractor2);

            expect(result).toBe(workflow);
            expect(workflow.getTracingContextExtractor()).toBe(extractor2); // Last one wins
        });
    });

    describe('Type safety', () => {
        it('should implement Tracer interface', () => {
            const typedTracer: Tracer = tracer;
            expect(typedTracer).toBeDefined();
            expect(typeof typedTracer.addDependencyPlugin).toBe('function');
            expect(typeof typedTracer.getDependencyPlugins).toBe('function');
        });

        it('should accept valid TracingContext', () => {
            const validContext: TracingContext = {
                workflowId: 'wf-123',
                stepId: 'step-456',
                traceId: 'trace-789'
            };

            const deps = { method: () => 'test' };
            expect(() => createTracedDeps(deps, validContext, tracer)).not.toThrow();
        });
    });

    describe('Edge cases', () => {
        it('should handle plugins that throw errors', async () => {
            const plugin = new MockTracingPlugin('error-plugin');
            plugin.shouldTrace.mockReturnValue(true);
            plugin.trace.mockImplementation(() => {
                throw new Error('Plugin error');
            });

            tracer.addDependencyPlugin(plugin);

            const deps = { method: () => 'result' };
            const tracedDeps = createTracedDeps(deps, {} as TracingContext, tracer);

            // Should still return result despite plugin error
            const result = tracedDeps.method(); // Sync function, no await
            expect(result).toBe('result');
        });

        it('should handle null/undefined target in shouldTrace', async () => {
            const plugin = new MockTracingPlugin('null-plugin');
            plugin.shouldTrace.mockImplementation((target) => {
                // Return false for this specific test
                return false;
            });

            tracer.addDependencyPlugin(plugin);

            const deps = { method: () => 'result' };
            const tracedDeps = createTracedDeps(deps, {} as TracingContext, tracer);

            tracedDeps.method(); // Sync function, no await

            expect(plugin.shouldTrace).toHaveBeenCalledWith(deps, 'method');
            expect(plugin.trace).not.toHaveBeenCalled(); // shouldTrace returned false
        });

        it('should handle empty plugin list', async () => {
            tracer.removeDependencyPlugin('non-existent'); // Should not throw

            const deps = { method: () => 'result' };
            const tracedDeps = createTracedDeps(deps, {} as TracingContext, tracer);

            expect(tracedDeps.method()).toBe('result'); // Sync function, no await
        });
    });
});
