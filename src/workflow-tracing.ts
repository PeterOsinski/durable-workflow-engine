import { WorkflowStatus, StepStatus, WorkflowDataObject, ScheduleWorkflowOptions } from './workflow';

export interface TracingContext {
    workflowId: string;
    stepId: string;
    traceId: string;
    metadata?: Record<string, unknown>;
}

export interface DependencyTracingPlugin {
    name: string;
    shouldTrace(target: any, method: string | symbol): boolean;
    trace(context: TracingContext, target: any, method: string | symbol, args: any[], result: any): void;
}

export interface BaseTracer {
    startWorkflow(workflowId: string, name: string, traceId?: string): void;
    endWorkflow(workflowId: string, status: WorkflowStatus): void;
    startStep(stepId: string, stepName: string, workflowId: string): void;
    endStep(stepId: string, status: StepStatus): void;
    scheduleWorkflow(name: string, initialData: WorkflowDataObject, options?: ScheduleWorkflowOptions): void;
    error(message: string, data?: Record<string, unknown>): void;
    complete(message: string, data?: Record<string, unknown>): void;
    abort(message: string, data?: Record<string, unknown>): void;
}

export interface Tracer extends BaseTracer {
    addDependencyPlugin(plugin: DependencyTracingPlugin): void;
    removeDependencyPlugin(name: string): void;
    getDependencyPlugins(): DependencyTracingPlugin[];
}

// Utility function to create traced dependencies
export function createTracedDeps<T>(
    originalDeps: T,
    context: TracingContext,
    tracer?: Tracer
): T {
    if (!tracer || tracer.getDependencyPlugins().length === 0) return originalDeps as any;

    return new Proxy(originalDeps as any, {
        get(target, prop) {
            const value = target[prop];
            if (typeof value === 'object' && value !== null) {
                // Recursively wrap nested objects
                return createTracedDeps(value, context, tracer);
            }
            if (typeof value === 'function') {
                return (...args: any[]) => {
                    // Find the first plugin that wants to handle this call
                    const plugins = tracer.getDependencyPlugins();
                    let tracingPlugin = null;
                    for (const plugin of plugins) {
                        if (plugin.shouldTrace(target, prop)) {
                            tracingPlugin = plugin;
                            break; // Only one plugin handles each call
                        }
                    }

                    let result;
                    try {
                        result = value.apply(target, args);
                    } catch (error) {
                        // Trace the error if we have a plugin
                        if (tracingPlugin) {
                            try {
                                tracingPlugin.trace(context, target, prop, args, undefined);
                            } catch (traceError) {
                                // Log plugin errors but don't fail the operation
                                console.warn(`Dependency tracing plugin '${tracingPlugin.name}' failed:`, traceError);
                            }
                        }
                        throw error;
                    }

                    // Handle async results
                    if (result instanceof Promise) {
                        return result.then(
                            (actualResult) => {
                                // Trace successful async result
                                if (tracingPlugin) {
                                    try {
                                        tracingPlugin.trace(context, target, prop, args, actualResult);
                                    } catch (traceError) {
                                        // Log plugin errors but don't fail the operation
                                        console.warn(`Dependency tracing plugin '${tracingPlugin.name}' failed:`, traceError);
                                    }
                                }
                                return actualResult;
                            },
                            (error) => {
                                // Trace async error
                                if (tracingPlugin) {
                                    try {
                                        tracingPlugin.trace(context, target, prop, args, undefined);
                                    } catch (traceError) {
                                        // Log plugin errors but don't fail the operation
                                        console.warn(`Dependency tracing plugin '${tracingPlugin.name}' failed:`, traceError);
                                    }
                                }
                                throw error;
                            }
                        );
                    } else {
                        // Handle sync results
                        if (tracingPlugin) {
                            try {
                                tracingPlugin.trace(context, target, prop, args, result);
                            } catch (traceError) {
                                // Log plugin errors but don't fail the operation
                                console.warn(`Dependency tracing plugin '${tracingPlugin.name}' failed:`, traceError);
                            }
                        }
                        return result;
                    }
                };
            }
            return value;
        }
    });
}

// Base tracer implementation with plugin support
export class BaseTracer implements Tracer {
    private plugins: DependencyTracingPlugin[] = [];

    // Base workflow tracing methods (to be implemented by subclasses)
    startWorkflow(workflowId: string, name: string, traceId?: string): void {
        // Default: no-op, override in subclasses
    }

    endWorkflow(workflowId: string, status: WorkflowStatus): void {
        // Default: no-op, override in subclasses
    }

    startStep(stepId: string, stepName: string, workflowId: string): void {
        // Default: no-op, override in subclasses
    }

    endStep(stepId: string, status: StepStatus): void {
        // Default: no-op, override in subclasses
    }

    scheduleWorkflow(name: string, initialData: WorkflowDataObject, options?: ScheduleWorkflowOptions): void {
        // Default: no-op, override in subclasses
    }

    error(message: string, data?: Record<string, unknown>): void {
        // Default: no-op, override in subclasses
    }

    complete(message: string, data?: Record<string, unknown>): void {
        // Default: no-op, override in subclasses
    }

    abort(message: string, data?: Record<string, unknown>): void {
        // Default: no-op, override in subclasses
    }

    // Plugin management
    addDependencyPlugin(plugin: DependencyTracingPlugin): void {
        // Remove existing plugin with same name if it exists
        this.removeDependencyPlugin(plugin.name);
        this.plugins.push(plugin);
    }

    removeDependencyPlugin(name: string): void {
        this.plugins = this.plugins.filter(p => p.name !== name);
    }

    getDependencyPlugins(): DependencyTracingPlugin[] {
        return [...this.plugins];
    }
}
