import { z } from "zod";
import { Workflow, WorkflowStepContext } from "../workflow-engine/workflow";
import { BasicWorkflowData } from "../workflow-engine/workflow-data";
import { WorkflowManager } from "../workflow-engine/manager";
import { WorkflowWorker } from "../workflow-engine/worker";
import { MockWorkflowStorage } from "../workflow-engine/storage/mock/mock";

type exampleDependencies = {
    mydep: () => string
}

const dataSchema = z.object({
    foo: z.string()
});

type exampleData = z.infer<typeof dataSchema>;
const dataSchema2 = z.object({
    bar: z.enum(['asd'])
});

type exampleData2 = z.infer<typeof dataSchema2>;

type MyWorkflowRegistry = {
    'my-workflow-1': Workflow<exampleDependencies, exampleData>,
    'my-workflow-2': Workflow<exampleDependencies, exampleData2>,
}

let myworkflow = new Workflow<exampleDependencies, exampleData, MyWorkflowRegistry>({
    mydep: () => { return 'foo' }
}, new BasicWorkflowData(dataSchema));

myworkflow.setSteps([
    {
        name: 'blah',
        execute: async (ctx) => {
            if (ctx.getDeps().mydep() === 'foo') {
                ctx.setData({ foo: 'update' })
            }
            return {}
        }
    },
    {
        name: 'blah2',
        execute: async (ctx) => {
            if (ctx.getData().foo === 'update') {
                ctx.logger.logger.info("Updated!")
            }

            ctx.scheduleWorkflow('my-workflow-2', { bar: 'asd' })
            return {}
        }
    },
])

// Example usage:

const storage = new MockWorkflowStorage();
const manager = new WorkflowManager<MyWorkflowRegistry>(storage);
const worker = new WorkflowWorker(storage, manager, { concurrency: 5 });

manager.registerWorkflow('my-workflow-1', myworkflow);
await manager.scheduleWorkflow('my-workflow-1', { foo: 'asd' });
await worker.runLoop();
