import { z } from "zod";
import { Workflow, WorkflowStepContext } from "../workflow-engine/workflow";
import { BasicWorkflowData } from "../workflow-engine/workflow-data";
import { WorkflowManager } from "../workflow-engine/manager";
import { WorkflowWorker } from "../workflow-engine/worker";
import { MockWorkflowStorage } from "../workflow-engine/storage/mock/mock";

interface PromptResult { }

type Vector = number[]

interface EmbeddingResult {
    success: boolean,
    vector: Vector
}

interface VectorDocument {
    id: string;
    vector: Vector;
    metadata?: Record<string, any>;
}

interface VectorQueryResult { }

interface VectorQuery { }

interface LLMProvider {
    runPrompt(template: string, data: string): Promise<PromptResult>;
    generateEmbedding(data: string): Promise<EmbeddingResult>;
}

interface VectorDb {
    insertDocument(doc: VectorDocument): Promise<{ status: boolean, error?: string }>
    runQuery(query: VectorQuery): Promise<{ result: VectorQueryResult }>
}

type exampleDependencies = {
    vectorDb: VectorDb,
    llm: LLMProvider
}

const dataSchema = z.object({
    llm: z.enum(['claude-sonnet']),
    companyId: z.string()
});

type exampleData = z.infer<typeof dataSchema>;

type MyWorkflowRegistry = {
    'my-workflow-1': Workflow<exampleDependencies, exampleData>
}

let myworkflow = new Workflow<exampleDependencies, exampleData, MyWorkflowRegistry>({
    llm: {} as LLMProvider,
    vectorDb: {} as VectorDb
}, new BasicWorkflowData(dataSchema));

myworkflow.setSteps([
    {
        name: 'query',
        execute: async (ctx) => {  // ctx type is inferred automatically
            let embeddings = await ctx.getDeps().llm.generateEmbedding('software development nodejs')

            let result = await ctx.getDeps().vectorDb.runQuery(embeddings.vector)

            return {}
        }
    },

])

// Example usage:

const storage = new MockWorkflowStorage();
const manager = new WorkflowManager<MyWorkflowRegistry>(storage);
const worker = new WorkflowWorker(storage, manager, { concurrency: 5 });

manager.registerWorkflow('my-workflow-1', myworkflow);

// trigger via api or cron
await manager.scheduleWorkflow('my-workflow-1', { llm: 'claude-sonnet', companyId: '1234' });

// worker process
await worker.runLoop();
