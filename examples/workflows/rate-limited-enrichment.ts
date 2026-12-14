/**
 * Rate limiting — cap how many runs of a workflow type execute concurrently.
 * ai-core does this for OCR (external capacity) and LLM-backed enrichment.
 *
 *   npx tsx examples/workflows/rate-limited-enrichment.ts
 *
 * `InMemoryRateLimiter({ 'enrich:company': { maxConcurrent: 2 } }, 10)` lets only
 * two `enrich:company` runs execute at once; the rest stay queued in storage.
 * The second argument is a global cap across all workflow names.
 */
import { z } from 'zod'
import pg from 'pg'
import {
  BasicWorkflowData, CreateWorkflow, InMemoryRateLimiter, NoopLogger, NoopMetricsCollector,
  PsqlWorkflowStorage, WorkflowManager, WorkflowWorker, type Workflow,
} from 'durable-workflow-engine'

const logger = new NoopLogger()
const data = z.object({ companyId: z.string(), enriched: z.boolean().optional(), profile: z.unknown().optional() })
type Registry = { 'enrich:company': Workflow<{}, z.infer<typeof data>, Registry> }

const enrich = CreateWorkflow<{}, z.infer<typeof data>, Registry>({}, new BasicWorkflowData(data))
enrich.setSteps([
  {
    name: 'fetch-profile',
    async execute(ctx) {
      const { companyId } = ctx.getData()
      // pretend to call a slow external API (the rate limiter is what matters here)
      await new Promise(r => setTimeout(r, 500))
      await ctx.setData({ enriched: true, profile: { companyId, employees: 120 } })
      await ctx.complete('profile fetched')
    },
  },
])

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const storage = new PsqlWorkflowStorage(pool, logger)
  const manager = new WorkflowManager<Registry>(storage, { logger })
  manager.registerWorkflow('enrich:company', enrich)

  const limiter = new InMemoryRateLimiter(
    { 'enrich:company': { maxConcurrent: 2 } }, // at most 2 at a time
    10,                                          // and at most 10 workflows overall
  )

  const worker = new WorkflowWorker(
    storage, manager,
    { concurrency: 8, loopDelayMs: 200 }, // the pool is larger than the limit on purpose
    { logger, httpClient: { request: async () => ({ statusCode: 200, headers: {}, body: '' }) } },
    limiter,
    undefined, undefined, undefined,
    new NoopMetricsCollector(),
  )

  for (let i = 0; i < 8; i++) {
    await manager.scheduleWorkflow('enrich:company', { companyId: `cmp_${1000 + i}` })
  }
  await worker.runLoop()
}

void main().catch(err => { console.error(err); process.exit(1) })
