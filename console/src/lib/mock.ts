import type {
  ActivityPoint, Dataset, StepInstance, WorkflowInstance, WorkflowLogEntry, WorkflowStatus,
} from './types'

// Deterministic PRNG so screenshots and demos are stable.
function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rnd = mulberry32(20261213)
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
const between = (a: number, b: number) => a + rnd() * (b - a)
const uid = (p: string) => `${p}-${Math.floor(rnd() * 0xffffffff).toString(16).padStart(8, '0')}`

/** Workflow definitions present in ai-core, used to make the console realistic. */
const DEFINITIONS: Record<string, string[]> = {
  'document-processing:0-0-process-file-orchestrator': [
    'resolve-upload', 'extract-pages', 'submit-ocr', 'wait-for-ocr', 'persist-pages',
  ],
  'document-processing:0-1-process-ocr-result': ['fetch-result', 'normalise', 'store-pages'],
  'document-processing:1-1-index-pages': ['load-pages', 'chunk', 'embed', 'upsert-vectors'],
  'document-processing:2-1-summarize-file': ['gather-pages', 'call-llm', 'store-summary'],
  'document-processing:2-2-summarize-pages-batch': ['group-pages', 'summarize-batch', 'merge'],
  'matching:0-match-company-orchestrator': [
    'load-company-profile', 'build-search-intent', 'fan-out', 'collect', 'rank', 'persist-matches',
  ],
  'matching:1-search-candidates': ['load-intent', 'query-vector', 'score', 'shortlist'],
  'matching:2-tender-evaluation': ['fetch-tender', 'evaluate', 'persist-evaluation'],
  'matching:3-final-evaluation': ['assemble-context', 'llm-judge', 'persist'],
  'embeddings:company': ['load-company', 'embed', 'upsert'],
  'embeddings:tender': ['load-tender', 'embed', 'upsert'],
  'phrases:company': ['load-profile', 'generate', 'persist'],
  'phrases:tender': ['load-tender', 'generate', 'persist'],
  'agent:web-research': ['plan', 'search', 'read', 'synthesise'],
  'agent:generate-tender-brief': ['gather', 'draft', 'critique', 'store'],
  'agent:document-research': ['index', 'retrieve', 'answer'],
  'notifications:deliver-event': ['resolve-subscribers', 'render', 'send'],
  'utils:fetch-exchange-rates': ['fetch-nbp', 'upsert'],
  'utils:send-internal-email': ['send-email'],
  'scraper-run': ['start-crawl', 'wait-for-crawl', 'collect-results', 'report'],
}

const NAMES = Object.keys(DEFINITIONS)

const STATUS_WEIGHTS: [WorkflowStatus, number][] = [
  ['completed', 62], ['failed', 12], ['waiting', 10], ['running', 7],
  ['retry', 3], ['pending', 3], ['aborted', 3],
]

function weightedStatus(): WorkflowStatus {
  const total = STATUS_WEIGHTS.reduce((s, [, w]) => s + w, 0)
  let r = rnd() * total
  for (const [s, w] of STATUS_WEIGHTS) { if ((r -= w) <= 0) return s }
  return 'completed'
}

const FAIL_REASONS = [
  'OCR gateway returned 502 after 3 attempts',
  'LLM structured output did not match schema (missing field "summary")',
  'vector upsert rejected: dimension mismatch (1536 vs 3072)',
  'external API timeout after 30000ms',
  'document has zero extractable pages',
]

export const TRACE_ID = 'trace-8f42c1d0-77aa-4e21-9d3b-5c1f0a2e6b91'
export const HERO_WORKFLOW_ID = 'wf-1000'

export function buildDataset(now = new Date()): Dataset {
  const workflows: WorkflowInstance[] = []
  const steps: StepInstance[] = []
  const logs: WorkflowLogEntry[] = []

  const DAYS = 90
  const COUNT = 260

  // Hero workflow: an orchestrator mid-flight with children in the same trace.
  {
    const name = 'document-processing:0-0-process-file-orchestrator'
    const created = new Date(now.getTime() - 1000 * 60 * 37)
    const started = new Date(created.getTime() + 1400)
    const stepDefs = DEFINITIONS[name]
    const hero: WorkflowInstance = {
      id: HERO_WORKFLOW_ID,
      name,
      status: 'running',
      priority: 10,
      traceId: TRACE_ID,
      retryCount: 0,
      retryDelayMs: 1000,
      customId: 'tender-88412',
      createdAt: created.toISOString(),
      updatedAt: new Date(now.getTime() - 1000 * 22).toISOString(),
      startedAt: started.toISOString(),
      data: {
        tenderDocumentId: 'doc_88412', tenderId: 'ted-00749324', companyId: 'cmp_2231',
        uploadedFileId: 'up_51ba2', bytes: 24_883_112, mime: 'application/pdf',
        pageCount: 214, extracted: 214, skipped: 0, ocrRequired: 41,
        jobId: 'ocr_9f31a', pages: 214, mode: 'batch',
      },
      initialData: { tenderDocumentId: 'doc_88412', tenderId: 'ted-00749324', companyId: 'cmp_2231' },
      statusMessages: 'Waiting for OCR capacity',
    }
    workflows.push(hero)

    let t = started.getTime()
    stepDefs.forEach((stepName, i) => {
      const isLast = i === stepDefs.length - 1
      const status: WorkflowStatus = isLast ? 'running' : i === 3 ? 'waiting' : 'completed'
      const dur = status === 'completed' ? between(900, 14_000) : status === 'waiting' ? 21_000 : null
      // Mirrors the engine: data accumulates across steps, and a step that never
      // calls setData keeps the value it was seeded with at schedule time.
      const seed = { tenderDocumentId: 'doc_88412', tenderId: 'ted-00749324', companyId: 'cmp_2231' }
      const deltas: Record<string, Record<string, unknown> | null> = {
        'resolve-upload': { uploadedFileId: 'up_51ba2', bytes: 24_883_112, mime: 'application/pdf' },
        'extract-pages': { pageCount: 214, extracted: 214, skipped: 0, ocrRequired: 41 },
        'submit-ocr': { jobId: 'ocr_9f31a', pages: 214, mode: 'batch' },
        'wait-for-ocr': null, // waits only, never writes data
        'persist-pages': { written: 173, pending: 41 },
      }
      const stepData: Record<string, unknown> = Object.keys(deltas)
        .slice(0, i + 1)
        .reduce<Record<string, unknown>>((acc, name) => (deltas[name] ? { ...acc, ...deltas[name]! } : acc), { ...seed })
      const s: StepInstance = {
        id: `step-${HERO_WORKFLOW_ID}-${i}`,
        workflowId: HERO_WORKFLOW_ID,
        stepName,
        status,
        data: stepData,
        retryCount: status === 'completed' && i === 2 ? 1 : 0,
        statusMessages: i === 2 ? 'attempt 1 failed: OCR gateway returned 502 — retrying' : undefined,
        orderIndex: i,
        createdAt: new Date(t).toISOString(),
        updatedAt: new Date(t + (dur ?? 0)).toISOString(),
        startedAt: new Date(t).toISOString(),
        finishedAt: status === 'completed' ? new Date(t + (dur ?? 0)).toISOString() : undefined,
      }
      steps.push(s)
      if (status === 'completed') t += dur ?? 1000
    })

    const heroLogs: Array<[WorkflowLogEntry['level'], string, string]> = [
      ['debug', 'workflow.started', '----> Step execution start <----'],
      ['info', 'ocr.submitted', 'OCR job submitted to gateway (214 pages, batch mode)'],
      ['warn', 'ocr.wait', 'Waiting on external-api: id=ocr_9f31a, timeout=30m'],
      ['info', 'ocr.wait', 'Wait resolved after 21s (external-api, id=ocr_9f31a)'],
      ['info', 'step.completed', 'Step completed'],
      ['info', 'workflow.waiting', 'Waiting for OCR capacity'],
    ]
    heroLogs.forEach(([level, event, message], i) => {
      logs.push({
        id: `log-hero-${i}`,
        workflowId: HERO_WORKFLOW_ID,
        workflowName: name,
        stepName: stepDefs[Math.min(i, stepDefs.length - 1)],
        timestamp: new Date(started.getTime() + i * 4200).toISOString(),
        level, message, event, source: 'step',
        data: i === 2 ? { waitType: 'external-api', waitId: 'ocr_9f31a' } : undefined,
      })
    })

    // Workflow-level events: logs with no step attached (ai-core shows these in a
    // separate "Workflow Events" panel above the per-step list).
    ;[
      ['info', 'workflow.created', 'Workflow scheduled from api'],
      ['info', 'workflow.started', 'Lease acquired by worker-3 (ttl 300s)'],
      ['warn', 'workflow.slow', 'No progress for 20m — still waiting on OCR'],
    ].forEach(([level, event, message], i) => {
      logs.push({
        id: `log-hero-sys-${i}`,
        workflowId: HERO_WORKFLOW_ID,
        workflowName: name,
        timestamp: new Date(started.getTime() + i * 900).toISOString(),
        level: level as WorkflowLogEntry['level'],
        source: 'system',
        event,
        message,
      })
    })

    // Children sharing the trace.
    ;[
      ['document-processing:0-1-process-ocr-result', 'completed', 12, 41_000],
      ['document-processing:1-1-index-pages', 'running', 2, 6_000],
      ['document-processing:2-1-summarize-file', 'waiting', 1, 30_000],
    ].forEach(([childName, childStatus, order, offset], idx) => {
      const cId = `wf-100${idx + 1}`
      const cStart = new Date(started.getTime() + (offset as number))
      const childNameStr = childName as string
      workflows.push({
        id: cId,
        name: childNameStr,
        status: childStatus as WorkflowStatus,
        traceId: TRACE_ID,
        priority: 5,
        retryCount: 0,
        retryDelayMs: 1000,
        customId: idx === 0 ? 'ocr-result-88412' : undefined,
        createdAt: cStart.toISOString(),
        updatedAt: new Date(cStart.getTime() + (order as number) * 500).toISOString(),
        startedAt: cStart.toISOString(),
        finishedAt: childStatus === 'completed' ? new Date(cStart.getTime() + 38_000).toISOString() : undefined,
        data: { parentStep: 'wait-for-ocr' },
      })

      // Child steps, so the trace waterfall has spans for every workflow in the trace.
      const childDefs = DEFINITIONS[childNameStr] ?? ['execute']
      let ct = cStart.getTime()
      childDefs.forEach((stepName, si) => {
        const done = childStatus === 'completed' || si < childDefs.length - 1
        const stepStatus: WorkflowStatus = done ? 'completed' : (childStatus as WorkflowStatus)
        const dur = done ? between(500, 9_000) : null
        steps.push({
          id: `step-${cId}-${si}`,
          workflowId: cId,
          stepName,
          status: stepStatus,
          data: {},
          retryCount: 0,
          orderIndex: si,
          createdAt: new Date(ct).toISOString(),
          updatedAt: new Date(ct + (dur ?? 0)).toISOString(),
          startedAt: new Date(ct).toISOString(),
          finishedAt: done ? new Date(ct + (dur ?? 0)).toISOString() : undefined,
        })
        if (dur) ct += dur
      })
    })
  }

  for (let i = 0; i < COUNT; i++) {
    const name = pick(NAMES)
    const status = weightedStatus()
    const created = new Date(now.getTime() - Math.floor(rnd() * DAYS * 86_400_000))
    const startedAt = ['pending', 'aborted'].includes(status)
      ? undefined
      : new Date(created.getTime() + between(200, 4000))
    const finishedAt = ['completed', 'failed', 'aborted'].includes(status) && startedAt
      ? new Date(startedAt.getTime() + between(2000, 480_000))
      : undefined

    const id = `wf-${String(i).padStart(4, '0')}`
    const wfTenderId = `ted-${Math.floor(rnd() * 90000000 + 10000000)}`
    const wfCompanyId = `cmp_${Math.floor(rnd() * 9000 + 1000)}`
    const priority = pick([10, 5, 5, 5, 0] as const)
    const failed = status === 'failed'
    const wf: WorkflowInstance = {
      id,
      name,
      status,
      priority,
      retryCount: status === 'retry' ? 2 : failed ? 1 : 0,
      retryDelayMs: 1000,
      traceId: rnd() > 0.55 ? `trace-${uid('t')}` : undefined,
      customId: rnd() > 0.7 ? `ref-${Math.floor(rnd() * 90000 + 10000)}` : undefined,
      createdAt: created.toISOString(),
      updatedAt: (finishedAt ?? startedAt ?? created).toISOString(),
      startedAt: startedAt?.toISOString(),
      finishedAt: finishedAt?.toISOString(),
      data: {
        tenderId: wfTenderId,
        companyId: wfCompanyId,
        ...(status === 'completed' ? { pageCount: Math.floor(rnd() * 300), ocrMode: 'batch' } : {}),
      },
      initialData: { tenderId: wfTenderId, companyId: wfCompanyId },
      statusMessages: failed ? pick(FAIL_REASONS) : undefined,
    }
    workflows.push(wf)

    const defs = DEFINITIONS[name] ?? ['execute']
    const doneCount = status === 'completed' ? defs.length : Math.max(1, Math.floor(rnd() * defs.length))
    let cursor = startedAt?.getTime() ?? created.getTime()
    defs.forEach((stepName, orderIdx) => {
      const stepStatus: WorkflowStatus =
        orderIdx < doneCount
          ? (failed && orderIdx === doneCount - 1 ? 'failed' : 'completed')
          : orderIdx === doneCount
            ? (status === 'running' ? 'running' : 'pending')
            : 'pending'
      const dur = stepStatus === 'completed' ? between(400, 26_000) : null
      steps.push({
        id: `step-${id}-${orderIdx}`,
        workflowId: id,
        stepName,
        status: stepStatus,
        data: {},
        retryCount: stepStatus === 'failed' ? 2 : 0,
        orderIndex: orderIdx,
        createdAt: new Date(cursor).toISOString(),
        updatedAt: new Date(cursor + (dur ?? 0)).toISOString(),
        startedAt: new Date(cursor).toISOString(),
        finishedAt: stepStatus === 'completed' ? new Date(cursor + (dur ?? 0)).toISOString() : undefined,
      })
      if (dur) cursor += dur
    })

    const logCount = 3 + Math.floor(rnd() * 6)
    for (let l = 0; l < logCount; l++) {
      const level: WorkflowLogEntry['level'] =
        failed && l === logCount - 1 ? 'error' : rnd() > 0.85 ? 'warn' : rnd() > 0.5 ? 'debug' : 'info'
      logs.push({
        id: `log-${id}-${l}`,
        workflowId: id,
        workflowName: name,
        stepName: defs[Math.min(l, defs.length - 1)],
        timestamp: new Date((startedAt?.getTime() ?? created.getTime()) + l * between(500, 5000)).toISOString(),
        level,
        source: 'step',
        event: level === 'error' ? 'step.failed' : 'step.activity',
        message:
          level === 'error'
            ? pick(FAIL_REASONS)
            : pick([
              'Step completed',
              'Query',
              'Calling LLM provider',
              'Upserting vectors',
              'Wait registered',
              'Retry scheduled',
              'Helper method called',
            ]),
        data: level === 'error' ? { attempt: 3, willRetry: false } : undefined,
      })
    }
  }

  return { workflows, steps, logs }
}

export function activitySeries(ds: Dataset, from: Date, to: Date): ActivityPoint[] {
  const days: ActivityPoint[] = []
  const cursor = new Date(from)
  cursor.setHours(0, 0, 0, 0)
  const end = new Date(to)
  end.setHours(0, 0, 0, 0)
  while (cursor <= end) {
    days.push({
      day: cursor.toISOString().slice(0, 10),
      completed: 0, failed: 0, running: 0, waiting: 0, aborted: 0,
    })
    cursor.setDate(cursor.getDate() + 1)
  }
  const index = new Map(days.map(d => [d.day, d]))
  for (const w of ds.workflows) {
    const key = w.createdAt.slice(0, 10)
    const bucket = index.get(key)
    if (!bucket) continue
    if (w.status === 'completed') bucket.completed++
    else if (w.status === 'failed') bucket.failed++
    else if (w.status === 'running') bucket.running++
    else if (w.status === 'waiting' || w.status === 'retry') bucket.waiting++
    else if (w.status === 'aborted') bucket.aborted++
  }
  return days
}

export function durationBuckets(ds: Dataset) {
  const buckets = [
    { label: '<1m', min: 0, max: 60_000 },
    { label: '1–5m', min: 60_000, max: 300_000 },
    { label: '5–15m', min: 300_000, max: 900_000 },
    { label: '15–60m', min: 900_000, max: 3_600_000 },
    { label: '>1h', min: 3_600_000, max: Infinity },
  ]
  return buckets.map(b => ({
    label: b.label,
    count: ds.workflows.filter(w => {
      if (!w.finishedAt || !w.startedAt) return false
      const d = new Date(w.finishedAt).getTime() - new Date(w.startedAt).getTime()
      return d >= b.min && d < b.max
    }).length,
  }))
}
