/**
 * Fan-out + wait group — the shape ai-core uses for document processing: one
 * orchestrator schedules child workflows (OCR, index, summarise), adds them to a
 * workflow group, and waits for the whole group before finishing.
 *
 *   npx tsx examples/workflows/wait-group-fanout.ts
 *
 * The orchestrator sits in `waiting` until every child completes; the console's
 * Overview shows it in the "Waiting" bucket and the detail view shows the group
 * step blocked on `waitFor`.
 */
import { z } from 'zod'
import pg from 'pg'
import {
  BasicWorkflowData, CreateWorkflow, InMemoryRateLimiter, NoopLogger, NoopMetricsCollector,
  PsqlWorkflowStorage, WaitMonitor, WorkflowGroupManager, WorkflowManager, WorkflowWorker,
  type Workflow,
} from 'durable-workflow-engine'

const logger = new NoopLogger()

const childData = z.object({ documentId: z.string(), part: z.string(), pages: z.number().optional() })
const parentData = z.object({
  documentId: z.string(),
  groupId: z.string().optional(),
  parts: z.array(z.string()),
  groupResult: z.unknown().optional(),
})

type Registry = {
  'doc:process': Workflow<{}, z.infer<typeof parentData>, Registry>
  'doc:extract-pages': Workflow<{}, z.infer<typeof childData>, Registry>
  'doc:index-pages': Workflow<{}, z.infer<typeof childData>, Registry>
  'doc:summarize': Workflow<{}, z.infer<typeof childData>, Registry>
}

// ── children: one unit of work each ──────────────────────────────────────────
function child(name: string) {
  const wf = CreateWorkflow<{}, z.infer<typeof childData>, Registry>({}, new BasicWorkflowData(childData))
  wf.setSteps([{
    name,
    async execute(ctx) {
      const { documentId, part } = ctx.getData()
      await ctx.setData({ pages: 12 })
      await ctx.complete(`${part} done for ${documentId}`)
    },
  }])
  return wf
}

// ── orchestrator: create group → schedule children → wait for the group ──────
const orchestrator = CreateWorkflow<{}, z.infer<typeof parentData>, Registry>({}, new BasicWorkflowData(parentData))
orchestrator.setSteps([
  {
    name: 'create-group',
    async execute(ctx) {
      const groupId = await ctx.createWorkflowGroup(`document:${ctx.getData().documentId}`)
      await ctx.setData({ groupId })
      await ctx.complete('group created')
    },
  },
  {
    name: 'schedule-children',
    async execute(ctx) {
      const { documentId, groupId } = ctx.getData()
      const children = ['doc:extract-pages', 'doc:index-pages', 'doc:summarize'] as const
      for (const [i, childName] of children.entries()) {
        const res = await ctx.scheduleWorkflow(childName, { documentId, part: String(i) })
        if ('error' in res) throw new Error(res.error)
        await ctx.addWorkflowToGroup(groupId!, res.workflowId)
      }
      await ctx.complete(`scheduled ${children.length} children`)
    },
  },
  {
    name: 'wait-for-group',
    async execute(ctx) {
      const { groupId } = ctx.getData()
      // Resumes when the last child completes (WorkflowGroupManager notifies).
      const result = await ctx.waitFor('workflow-group', groupId!, { timeoutSeconds: 300 })
      await ctx.setData({ groupResult: result })
      await ctx.complete('all children finished')
    },
  },
])

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  const storage = new PsqlWorkflowStorage(pool, logger)
  const manager = new WorkflowManager<Registry>(storage, { logger })

  manager.registerWorkflow('doc:process', orchestrator)
  manager.registerWorkflow('doc:extract-pages', child('extract-pages'))
  manager.registerWorkflow('doc:index-pages', child('index-pages'))
  manager.registerWorkflow('doc:summarize', child('summarize'))

  const worker = new WorkflowWorker(
    storage, manager,
    { concurrency: 4, loopDelayMs: 250 },
    { logger, httpClient: { request: async () => ({ statusCode: 200, headers: {}, body: '' }) } },
    new InMemoryRateLimiter({ 'doc:summarize': { maxConcurrent: 1 } }, 10),
  )
  // The group manager needs the worker, and the worker notifies the group
  // manager when a workflow completes — wire it after construction.
  const groupManager = new WorkflowGroupManager(storage, worker, logger)
  ;(worker as unknown as { groupManager: WorkflowGroupManager }).groupManager = groupManager

  const waitMonitor = new WaitMonitor(worker, logger, storage, 1000)
  waitMonitor.start()
  await worker.runLoop()
}

void main().catch(err => { console.error(err); process.exit(1) })
