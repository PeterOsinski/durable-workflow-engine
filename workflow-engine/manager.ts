import { z } from 'zod';
import { WorkflowStorage } from "./storage/storage";
import { Workflow } from './workflow';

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

export class WorkflowManager {
    private workflows = new Map<string, Workflow<any, any>>();

    constructor(private storage: WorkflowStorage) { }

    registerWorkflow(name: string, workflow: Workflow<any, any>): void {
        // Check if workflow name is unique
        if (this.workflows.has(name)) {
            throw new Error(`Workflow with name '${name}' is already registered`);
        }

        // Validate workflow definition
        const definition = workflow.getDefinition();
        const result = workflowSchema.safeParse(definition);
        if (!result.success) {
            throw new Error(`Invalid workflow definition: ${result.error.message}`);
        }

        this.workflows.set(name, workflow);
    }

    async scheduleWorkflow<D>(name: string, initialData: D): Promise<{ workflowId: string } | { error: string }> {
        const workflow = this.workflows.get(name);
        if (!workflow) {
            return { error: `Workflow '${name}' not found` };
        }

        try {
            const serialized = await workflow.serializeData(initialData);
            const result = await this.storage.scheduleWorkflow(name, serialized);
            if (result.workflowId) {
                const steps = workflow.getDefinition().steps;
                await this.storage.createStepInstances(result.workflowId, steps.map(s => ({ name: s.name, data: serialized })));
            }
            return result;
        } catch (error) {
            return { error: `Failed to schedule workflow: ${(error as Error).message}` };
        }
    }

    getWorkflow(name: string): Workflow<any, any> | undefined {
        return this.workflows.get(name);
    }
}
