import { workerData } from "worker_threads";
import { DI } from "../utils/di";

type WorkflowStepResult = {
    error?: boolean
    errorMessage?: string
}

type WorkflowStepContext<T, D> = {
    getDeps(): T
    getData(): Readonly<D>
    setData(data: D): Promise<{}>
    logger: DI._Logger
}

type WorkflowStep<T, D> = {
    name: string;
    timeoutSeconds?: number;
    execute(ctx: WorkflowStepContext<T, D>): Promise<WorkflowStepResult>
}

interface WorkflowData<T> { serialize: () => Promise<string>, deserialize: (data: string) => Promise<T>, getData(): T }

class Workflow<T, D> {
    constructor(
        private deps: T,
        private data: WorkflowData<D>
    ) { }
    private steps: WorkflowStep<T, D>[] = [];
    setSteps(steps: WorkflowStep<T, D>[]): void {
        this.steps = steps
    }

    getSteps(): WorkflowStep<T, D>[] {
        return this.steps
    }

    getDeps(): T {
        return this.deps
    }

    getData(): D {
        return this.data.getData()
    }
}

type mwf = {
    mydep: () => string
}

type data = {
    foo: string
}

class BasicWorkflowData<T> implements WorkflowData<T> {
    constructor(
        private data: T
    ) { }

    async serialize(): Promise<string> {
        return JSON.stringify(this.data)
    }

    async deserialize(data: string): Promise<T> {
        return JSON.parse(data) as T
    }

    getData(): T {
        return this.data
    }
}

let myworkflow = new Workflow<mwf, data>({
    mydep: () => { return '' }
}, new BasicWorkflowData({
    foo: 'init',
})).setSteps([
    {
        name: 'blah',
        execute: async (ctx: WorkflowStepContext<mwf, data>) => {
            ctx.getDeps().mydep()
            ctx.setData({ foo: 'update' })
            return {}
        }
    },
    {
        name: 'blah2',
        execute: async (ctx: WorkflowStepContext<mwf, data>) => {
            ctx.getDeps().mydep()

            if (ctx.getData().foo === 'update') {
                ctx.logger.logger.info("Updated!")
            }
            return {}
        }
    },
])


// THE API I want

// define WorkflowStorage interface {
// methods go here
//}

// for psql 

let storage = new PsqlWorkflowStorage(psqlDriver) // it should implement an interface so I can change storages for workflows
let manager = WorkflowManager(storage)

let result = await manager.scheduleWorkflow(myworkflow) // should validate the steps using zod (unique name, timeout seconds is not negative) and split

if (result.error) {
    console.error(result.error)
}

console.log(result.workflowId)

let worker = WorkflowWorker(storage, {
    concurrency: 5 // how many concurrent tasks can be processed at the same time
})

await worker.runLoop() // should continously poll storage for work, if no work, wait 5 seconds
// the storage interface should implement methods for atomically pull pending workflows and steps, update their statuses and data

await worker.runWorkflow(result.workflowId) // I should be able to trigger a workflow manually as well

process.on("SIGINT", async () => {
    await worker.stop() // worker should stop pulling new work, finish current steps, .stop blocks until all work is finished
    process.exit()
})