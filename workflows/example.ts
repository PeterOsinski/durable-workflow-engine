import z from "zod";
import { Workflow, WorkflowStepContext } from "../workflow-engine/workflow";
import { BasicWorkflowData } from "../workflow-engine/workflow-data";

type mwf = {
    mydep: () => string
}

const dataSchema = z.object({
    foo: z.string()
});

type Data = z.infer<typeof dataSchema>;

let myworkflow = new Workflow<mwf, Data>({
    mydep: () => { return '' }
}, new BasicWorkflowData(dataSchema, {
    foo: 'init',
})).setSteps([
    {
        name: 'blah',
        execute: async (ctx: WorkflowStepContext<mwf, Data>) => {
            ctx.getDeps().mydep()
            ctx.setData({ foo: 'update' })
            return {}
        }
    },
    {
        name: 'blah2',
        execute: async (ctx: WorkflowStepContext<mwf, Data>) => {
            ctx.getDeps().mydep()

            if (ctx.getData().foo === 'update') {
                ctx.logger.logger.info("Updated!")
            }
            return {}
        }
    },
])


// Example usage:
//
// import { PsqlWorkflowStorage } from './storage';
// import { WorkflowManager } from './manager';
// import { WorkflowWorker } from './worker';
//
// const storage = new PsqlWorkflowStorage(pool);
// const manager = new WorkflowManager(storage);
// const worker = new WorkflowWorker(storage, manager, { concurrency: 5 });
//
// manager.registerWorkflow('my-workflow-1', myworkflow);
// const result = await manager.scheduleWorkflow('my-workflow-1');
// await worker.runLoop();
