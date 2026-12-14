/**
 * Human-in-the-loop gate — a step that parks the workflow until a person answers.
 * ai-core uses this shape for "questions to the tender author": the workflow
 * waits, a UI/API call resumes it with the answer.
 *
 *   npx tsx examples/workflows/approval-gate.ts
 *
 * The workflow stops at `waitFor('user-input', …)` with status `waiting`. Resume
 * it with manager.resumeWaitForUserInput(workflowId, waitId, answer) — exposed
 * over HTTP below so you can curl it.
 */
import { createServer } from 'node:http'
import { z } from 'zod'
import pg from 'pg'
import {
  BasicWorkflowData, CreateWorkflow, NoopLogger, NoopMetricsCollector,
  PsqlWorkflowStorage, WaitMonitor, WorkflowManager, WorkflowWorker, type Workflow,
} from 'durable-workflow-engine'

const logger = new NoopLogger()
const data = z.object({
  requestId: z.string(),
  question: z.string(),
  answer: z.string().optional(),
  approved: z.boolean().optional(),
})
type Registry = { 'review:approve': Workflow<{}, z.infer<typeof data>, Registry> }

const review = CreateWorkflow<{}, z.infer<typeof data>, Registry>({}, new BasicWorkflowData(data))
review.setSteps([
  {
    name: 'ask-for-approval',
    async execute(ctx) {
      const { requestId, question } = ctx.getData()
      const waitId = `approval:${requestId}`
      const result = await ctx.waitFor('user-input', waitId, { timeoutSeconds: 24 * 3600 })
      const answer = (result as { data?: { answer?: string } }).data?.answer ?? ''
      await ctx.setData({ answer, approved: answer.toLowerCase() === 'approve' })
      await ctx.complete(`reviewed: ${answer}`)
    },
  },
  {
    name: 'apply-decision',
    async execute(ctx) {
      const { approved } = ctx.getData()
      if (!approved) { await ctx.error('rejected by reviewer'); return }
      await ctx.complete('approved and applied')
    },
  },
])

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const storage = new PsqlWorkflowStorage(pool, logger)
  const manager = new WorkflowManager<Registry>(storage, { logger })
  manager.registerWorkflow('review:approve', review)

  const worker = new WorkflowWorker(
    storage, manager,
    { concurrency: 2, loopDelayMs: 200 },
    { logger, httpClient: { request: async () => ({ statusCode: 200, headers: {}, body: '' }) } },
  )
  const waitMonitor = new WaitMonitor(worker, logger, storage, 1000)
  waitMonitor.start()

  // Human surface: POST /answer?workflowId=…&waitId=…&answer=approve
  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const workflowId = url.searchParams.get('workflowId')
    const waitId = url.searchParams.get('waitId')
    const answer = url.searchParams.get('answer') ?? 'approve'
    if (!workflowId || !waitId) { res.writeHead(400).end('workflowId and waitId required'); return }
    void manager.resumeWaitForUserInput(workflowId, waitId, { answer })
      .then(result => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result)) })
      .catch(err => { res.writeHead(500).end(String(err)) })
  }).listen(Number(process.env.PORT ?? 5199), () => console.log('answer surface on :5199'))

  const scheduled = await manager.scheduleWorkflow('review:approve', {
    requestId: 'req_1',
    question: 'Should we submit this tender?',
  })
  if ('error' in scheduled) throw new Error(scheduled.error)
  const { workflowId } = scheduled
  console.log(`scheduled ${workflowId} — approve with:`)
  console.log(`  curl "http://localhost:5199/answer?workflowId=${workflowId}&waitId=approval:req_1&answer=approve"`)

  await worker.runLoop()
}

void main().catch(err => { console.error(err); process.exit(1) })
