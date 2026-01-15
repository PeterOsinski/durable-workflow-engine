import { z } from 'zod';
import { WorkflowStorage } from "./storage/storage";
import { ScheduleWorkflowOptions, ScheduleWorkflowOptionsSchema, Workflow } from './workflow';
import { DI } from '../apps/di';
import { randomUUID } from 'crypto';

const workflowStepSchema = z.object({
    name: z.string().min(1),
    timeoutSeconds: z.number().min(0).optional(),
});

const workflowSchema = z.object({
    steps: z.array(workflowStepSchema).refine(
        (steps) => {
            const names = steps.map(s => s.name);
            return names.length === new Set(names).size;
        },
        { message: "Step names must be unique" }
    ),
});

export class WorkflowManager<Registry extends Record<string, Workflow<any, any>> = Record<string, Workflow<any, any>>> {
    private workflows = new Map<string, Workflow<any, any>>();

    constructor(
        private storage: WorkflowStorage,
        private deps: DI._Logger
    ) {

    }

    registerWorkflow<K extends keyof Registry>(name: K, workflow: Registry[K]): void {
        this.deps.logger.info("Registering workflow", { name })

        // Check if workflow name is unique
        if (this.workflows.has(name as string)) {
            throw new Error(`Workflow with name '${String(name)}' is already registered`);
        }

        // Validate workflow definition
        const definition = workflow.getDefinition();
        const result = workflowSchema.safeParse(definition);
        if (!result.success) {
            throw new Error(`Invalid workflow definition: ${result.error.message}`);
        }

        this.workflows.set(name as string, workflow);
    }

    async scheduleWorkflow<K extends keyof Registry>(
        name: K,
        initialData: Registry[K] extends Workflow<any, infer D> ? D : never,
        options?: ScheduleWorkflowOptions
    ): Promise<{ workflowId: string } | { error: string }> {
        const workflow = this.workflows.get(name as string);
        if (!workflow) {
            this.deps.logger.error("workflow not found", { name })
            throw new Error(`workflow not found (${String(name)}) - register workflow first`)
        }

        if (!options) {
            options = {}
        }

        if (!options?.traceId) {
            options.traceId = randomUUID()
        }

        try {
            if (options) {
                ScheduleWorkflowOptionsSchema.parse(options, { reportInput: true })
            }

            this.deps.logger.info("Scheduling workflow", { name, options })

            // Use atomic workflow scheduling to prevent race conditions
            const steps = workflow.getDefinition().steps;
            const result = await this.storage.scheduleWorkflowWithSteps(
                name as string,
                initialData as any,
                steps.map(s => ({ name: s.name, data: initialData as any })),
                options
            );
            this.deps.logger.info("Workflow scheduled", { workflowId: result.workflowId, traceId: options?.traceId })
            return result;
        } catch (error) {
            this.deps.logger.error("Failed to schedule workflow", { error, name })
            return { error: `Failed to schedule workflow: ${(error as Error).message}` };
        }
    }

    getWorkflow(name: string): Workflow<any, any> | undefined {
        return this.workflows.get(name);
    }

    getRegisteredWorkflowNames(): string[] {
        return Array.from(this.workflows.keys());
    }
}
