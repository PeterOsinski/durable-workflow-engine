import { z } from "zod";
import { Workflow, WorkflowStepContext } from "../workflow-engine/workflow";
import { BasicWorkflowData } from "../workflow-engine/workflow-data";
import { PsqlWorkflowStorage } from "../workflow-engine/storage/psql/storage";
import { WorkflowManager } from "../workflow-engine/manager";
import { WorkflowWorker } from "../workflow-engine/worker";

type exampleDependencies = {
    mydep: () => string
}

const dataSchema = z.object({
    foo: z.string()
});

type exampleData = z.infer<typeof dataSchema>;

let myworkflow = new Workflow<exampleDependencies, exampleData>({
    mydep: () => { return 'foo' }
}, new BasicWorkflowData(dataSchema));

myworkflow.setSteps([
    {
        name: 'blah',
        execute: async (ctx: WorkflowStepContext<exampleDependencies, exampleData>) => {
            if (ctx.getDeps().mydep() === 'foo') {
                ctx.setData({ foo: 'update' })
            }
            return {}
        }
    },
    {
        name: 'blah2',
        execute: async (ctx: WorkflowStepContext<exampleDependencies, exampleData>) => {
            if (ctx.getData().foo === 'update') {
                ctx.logger.logger.info("Updated!")
            }
            return {}
        }
    },
])

type MyWorkflowRegistry = {
    'my-workflow-1': Workflow<exampleDependencies, exampleData>
}

// Example usage:

const storage = new PsqlWorkflowStorage({} as any);
const manager = new WorkflowManager<MyWorkflowRegistry>(storage);
const worker = new WorkflowWorker(storage, manager, { concurrency: 5 });

manager.registerWorkflow('my-workflow-1', myworkflow);
await manager.scheduleWorkflow('my-workflow-1', { foo: 'asd' });
await worker.runLoop();
