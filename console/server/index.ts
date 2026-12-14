/**
 * Read-only REST API for the workflow console.
 *
 * There is no write path here on purpose: the engine owns the tables, and the
 * console is an observability surface. Point it at the same Postgres the worker
 * uses.
 *
 *   DATABASE_URL=postgres://user:pass@host:5432/db npm run api
 *   # or PG* variables; PORT defaults to 5181
 *
 * Runs on Node's built-in type stripping (Node >= 22.18), so `node server/index.ts`
 * needs no build step. `npm run typecheck` checks this file with tsc.
 *
 * Endpoints
 *   GET  /api
 *   GET  /api/health
 *   POST /api/login            (only when CONSOLE_PASSWORD is set)
 *   POST /api/logout
 *   GET  /api/bootstrap?from&to&limit&offset&status&name&priority
 *   GET  /api/workflows/:id
 *   GET  /api/trace/:traceId
 */
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import pg from 'pg'

const { Pool } = pg

const PORT = Number(process.env.PORT ?? 5181)

// Optional password gate. Unset -> the API stays open (the console is meant to
// be optional); set -> every data route requires a bearer token obtained from
// POST /api/login.
const PASSWORD = process.env.CONSOLE_PASSWORD ?? ''
const AUTH_REQUIRED = PASSWORD.length > 0
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000
const tokens = new Map<string, number>() // token -> expiry

// ── shapes returned to the console ────────────────────────────────────────────

export interface WorkflowDTO {
  id: string
  name: string
  status: string
  data: Record<string, unknown>
  initialData?: Record<string, unknown>
  statusMessages?: string
  retryCount: number
  retryDelayMs: number
  customId?: string
  traceId?: string
  priority?: number
  createdAt: string | null
  updatedAt: string | null
  startedAt: string | null
  finishedAt: string | null
}

export interface StepDTO {
  id: string
  workflowId: string
  stepName: string
  status: string
  data: Record<string, unknown>
  retryCount: number
  orderIndex: number
  createdAt: string | null
  updatedAt: string | null
  startedAt: string | null
  finishedAt: string | null
}

export interface LogDTO {
  id: string
  workflowId: string
  stepId?: string
  workflowName: string
  stepName?: string
  timestamp: string | null
  level: string
  message: string
  source?: string
  data?: Record<string, unknown>
}

export interface TypeRowDTO {
  name: string
  runs: number
  completed: number
  failed: number
  success: number
  avg: number
  max: number
}

export interface ActivityPointDTO {
  day: string
  completed: number
  failed: number
  running: number
  waiting: number
  aborted: number
}

export interface BootstrapResult {
  mode: 'live'
  range: { min: string | null; max: string | null }
  workflows: WorkflowDTO[]
  steps: StepDTO[]
  logs: LogDTO[]
  activity: ActivityPointDTO[]
  total: number
  limit: number
  offset: number
  types: TypeRowDTO[]
  durationBuckets: { label: string; count: number }[]
  workflowNames: string[]
  stats: {
    total: number
    byStatus: Record<string, number>
    successRate: number
    avgDuration: number
    p95Duration: number
    active: number
    failed: number
    prevTotal: number
    delta: number
  }
}

// ── raw row shapes (every optional column may be absent on older schemas) ─────

interface WorkflowRow {
  id: string; name: string; status: string; data?: unknown
  initial_data?: unknown; status_messages?: string | null
  retry_count?: number | null; retry_delay_ms?: number | null
  custom_id?: string | null; trace_id?: string | null; priority?: number | null
  created_at?: Date | string | null; updated_at?: Date | string | null
  started_at?: Date | string | null; finished_at?: Date | string | null
}

interface StepRow {
  id: string; workflow_id: string; step_name: string; status: string; data?: unknown
  retry_count?: number | null; order_index?: number | null
  created_at?: Date | string | null; updated_at?: Date | string | null
  started_at?: Date | string | null; finished_at?: Date | string | null
}

interface LogRow {
  id: string; workflow_id: string; step_id?: string | null; workflow_name: string
  step_name?: string | null; timestamp?: Date | string | null; level: string
  message: string; source?: string | null; data?: unknown
}

interface StatusCountRow { status: string; c: number }
interface TypeRow { name: string; runs: number; completed: number; failed: number; avg_ms: string | number | null; max_ms: string | number | null }
interface BucketRow { b0?: number; b1?: number; b2?: number; b3?: number; b4?: number }
interface TotalRow { c: number }
interface DurationRow { p50: string | number | null; p95: string | number | null }
interface DayRow { day: string; status: string; c: number }
interface NameRow { name: string }
interface ColumnRow { column_name: string }

// ── auth ──────────────────────────────────────────────────────────────────────

function bearer(req: IncomingMessage): string | null {
  const h = req.headers['authorization'] ?? ''
  const m = /^Bearer\s+(.+)$/i.exec(h)
  return m ? m[1] : null
}

function isAuthorized(req: IncomingMessage): boolean {
  if (!AUTH_REQUIRED) return true
  const t = bearer(req)
  if (!t) return false
  const exp = tokens.get(t)
  if (!exp) return false
  if (exp < Date.now()) { tokens.delete(t); return false }
  return true
}

function passwordMatches(input: unknown): boolean {
  const a = Buffer.from(String(input ?? ''))
  const b = Buffer.from(PASSWORD)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function readBody(req: IncomingMessage): Promise<{ password?: unknown }> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { password?: unknown } } catch { return {} }
}

// ── database ──────────────────────────────────────────────────────────────────

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  host: process.env.PGHOST ?? 'localhost',
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? 'postgres',
  password: process.env.PGPASSWORD ?? 'root',
  database: process.env.PGDATABASE ?? 'workflow-test',
  max: 6,
  idleTimeoutMillis: 30_000,
})

const colCache = new Map<string, Set<string>>()

/** Older databases predate newer columns (initial_data, source, …). Select only
 *  what actually exists so the console works against any schema version. */
async function columnsOf(table: string): Promise<Set<string>> {
  const cached = colCache.get(table)
  if (cached) return cached
  const r = await pool.query<ColumnRow>(
    `select column_name from information_schema.columns
     where table_schema='public' and table_name=$1`, [table],
  )
  const set = new Set(r.rows.map(x => x.column_name))
  colCache.set(table, set)
  return set
}

async function pick(table: string, wanted: string[]): Promise<string[]> {
  const have = await columnsOf(table)
  return wanted.filter(c => have.has(c))
}

const hasLogs: { value: boolean | null } = { value: null }

async function logsExist(): Promise<boolean> {
  if (hasLogs.value !== null) return hasLogs.value
  const r = await pool.query<{ ok: boolean }>(
    `select exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='workflow_logs') as ok`,
  )
  hasLogs.value = r.rows[0]?.ok ?? false
  return hasLogs.value
}

const iso = (d: Date | string | null | undefined): string | null =>
  d instanceof Date ? d.toISOString() : (d ?? null)

function mapWorkflow(r: WorkflowRow): WorkflowDTO {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    data: (r.data ?? {}) as Record<string, unknown>,
    initialData: (r.initial_data ?? undefined) as Record<string, unknown> | undefined,
    statusMessages: r.status_messages ?? undefined,
    retryCount: r.retry_count ?? 0,
    retryDelayMs: r.retry_delay_ms ?? 1000,
    customId: r.custom_id ?? undefined,
    traceId: r.trace_id ?? undefined,
    priority: r.priority ?? undefined,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  }
}

function mapStep(r: StepRow): StepDTO {
  return {
    id: r.id,
    workflowId: r.workflow_id,
    stepName: r.step_name,
    status: r.status,
    data: (r.data ?? {}) as Record<string, unknown>,
    retryCount: r.retry_count ?? 0,
    orderIndex: r.order_index ?? 0,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  }
}

function mapLog(r: LogRow): LogDTO {
  return {
    id: r.id,
    workflowId: r.workflow_id,
    stepId: r.step_id ?? undefined,
    workflowName: r.workflow_name,
    stepName: r.step_name ?? undefined,
    timestamp: iso(r.timestamp),
    level: r.level,
    message: r.message,
    source: r.source ?? undefined,
    data: (r.data ?? undefined) as Record<string, unknown> | undefined,
  }
}

const WORKFLOW_WANTED = ['id', 'name', 'status', 'data', 'initial_data', 'status_messages', 'retry_count', 'retry_delay_ms', 'custom_id', 'trace_id', 'priority', 'created_at', 'updated_at', 'started_at', 'finished_at']
const STEP_WANTED = ['id', 'workflow_id', 'step_name', 'status', 'data', 'retry_count', 'order_index', 'created_at', 'updated_at', 'started_at', 'finished_at']
const LOG_WANTED = ['id', 'workflow_id', 'step_id', 'workflow_name', 'step_name', 'timestamp', 'level', 'message', 'data', 'source']

let WORKFLOW_COLS = WORKFLOW_WANTED.join(',')
let STEP_COLS = STEP_WANTED.join(',')
let LOG_COLS = LOG_WANTED.join(',')

async function initColumns(): Promise<void> {
  WORKFLOW_COLS = (await pick('workflow_instances', WORKFLOW_WANTED)).join(',')
  STEP_COLS = (await pick('step_instances', STEP_WANTED)).join(',')
  LOG_COLS = (await pick('workflow_logs', LOG_WANTED)).join(',')
  console.log('[console-api] workflow_instances columns:', WORKFLOW_COLS)
}

async function dataRange(): Promise<{ min: string | null; max: string | null }> {
  const r = await pool.query<{ min: Date | null; max: Date | null }>(
    'select min(created_at) as min, max(created_at) as max from workflow_instances',
  )
  return { min: iso(r.rows[0]?.min), max: iso(r.rows[0]?.max) }
}

// Priority labels mirror the engine: WORKFLOW_PRIORITY_MAP = { high: 10, normal: 5, low: 0 },
// with any integer 0..10 accepted at schedule time. NULL means the default (normal).
const PRIORITY_SQL: Record<string, string> = {
  high: 'coalesce(priority, 5) >= 10',
  low: 'coalesce(priority, 5) <= 0',
  normal: 'coalesce(priority, 5) > 0 and coalesce(priority, 5) < 10',
}

interface BootstrapParams {
  from: string
  to: string
  limit: number
  offset?: number
  status?: string
  name?: string
  priority?: string
}

async function bootstrap({ from, to, limit, offset = 0, status, name, priority }: BootstrapParams): Promise<BootstrapResult> {
  const where = ['created_at >= $1', 'created_at <= $2']
  const params: unknown[] = [from, to]
  if (status && status !== 'all') { params.push(status); where.push(`status = $${params.length}`) }
  if (name) { params.push(`%${name}%`); where.push(`name ilike $${params.length}`) }
  if (priority && priority !== 'all' && PRIORITY_SQL[priority]) where.push(PRIORITY_SQL[priority])
  const clause = where.join(' and ')

  const workflowsQ = pool.query<WorkflowRow>(
    `select ${WORKFLOW_COLS} from workflow_instances where ${clause}
     order by created_at desc limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, limit, offset],
  )

  // How many rows match the filters — the list is paged, so the client cannot
  // count them itself.
  const totalQ = pool.query<TotalRow>(
    `select count(*)::int as c from workflow_instances where ${clause}`,
    params,
  )

  const statusQ = pool.query<StatusCountRow>(
    `select status, count(*)::int as c from workflow_instances where ${clause} group by 1`,
    params,
  )

  const durationQ = pool.query<DurationRow>(
    `select
       percentile_cont(0.5) within group (order by extract(epoch from (finished_at - started_at)) * 1000) as p50,
       percentile_cont(0.95) within group (order by extract(epoch from (finished_at - started_at)) * 1000) as p95
     from workflow_instances
     where ${clause} and started_at is not null and finished_at is not null`,
    params,
  )

  const prevQ = (() => {
    const span = new Date(to).getTime() - new Date(from).getTime()
    return pool.query<TotalRow>(
      'select count(*)::int as c from workflow_instances where created_at >= $1 and created_at < $2',
      [new Date(new Date(from).getTime() - span).toISOString(), from],
    )
  })()

  const activityQ = pool.query<DayRow>(
    `select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, status, count(*)::int as c
     from workflow_instances where created_at >= $1 and created_at <= $2
     group by 1, 2 order by 1`,
    [from, to],
  )

  // Per-workflow-type breakdown, over the whole filtered range (not just the page).
  const typesQ = pool.query<TypeRow>(
    `select name,
            count(*)::int as runs,
            count(*) filter (where status = 'completed')::int as completed,
            count(*) filter (where status = 'failed')::int as failed,
            coalesce(avg(extract(epoch from (finished_at - started_at)) * 1000)
              filter (where started_at is not null and finished_at is not null), 0) as avg_ms,
            coalesce(max(extract(epoch from (finished_at - started_at)) * 1000)
              filter (where started_at is not null and finished_at is not null), 0) as max_ms
     from workflow_instances where ${clause}
     group by name order by runs desc`,
    params,
  )

  // Duration histogram, same bounds as the console's client-side buckets.
  const bucketsQ = pool.query<BucketRow>(
    `select
       count(*) filter (where ms >= 0 and ms < 60000)::int as b0,
       count(*) filter (where ms >= 60000 and ms < 300000)::int as b1,
       count(*) filter (where ms >= 300000 and ms < 900000)::int as b2,
       count(*) filter (where ms >= 900000 and ms < 3600000)::int as b3,
       count(*) filter (where ms >= 3600000)::int as b4
     from (
       select extract(epoch from (finished_at - started_at)) * 1000 as ms
       from workflow_instances
       where ${clause} and started_at is not null and finished_at is not null
     ) t`,
    params,
  )

  // Every workflow name in the database, so the filter dropdown is complete even
  // though the list endpoint is paged and filtered.
  const namesQ = pool.query<NameRow>('select distinct name from workflow_instances order by name')

  const [w, st, dur, prev, act, tot, typesRes, bucketsRes, names] = await Promise.all([
    workflowsQ, statusQ, durationQ, prevQ, activityQ, totalQ, typesQ, bucketsQ, namesQ,
  ])
  const workflows = w.rows.map(mapWorkflow)
  const ids = workflows.map(x => x.id)

  const [steps, logs] = await Promise.all([
    ids.length
      ? pool.query<StepRow>(
        `select ${STEP_COLS} from step_instances where workflow_id = any($1::uuid[]) order by order_index`,
        [ids],
      ).then(r => r.rows.map(mapStep))
      : ([] as StepDTO[]),
    (await logsExist()) && ids.length
      ? pool.query<LogRow>(
        `select ${LOG_COLS} from workflow_logs where workflow_id = any($1::uuid[]) order by timestamp desc limit 2000`,
        [ids],
      ).then(r => r.rows.map(mapLog).reverse())
      : ([] as LogDTO[]),
  ])

  const byStatus: Record<string, number> = {}
  for (const r of st.rows) byStatus[r.status] = r.c
  const finished = (byStatus.completed ?? 0) + (byStatus.failed ?? 0)
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0)
  const prevTotal = prev.rows[0]?.c ?? 0
  const p50 = Number(dur.rows[0]?.p50 ?? 0)
  const p95 = Number(dur.rows[0]?.p95 ?? 0)

  // pivot daily rows into the shape the charts expect
  const days = new Map<string, ActivityPointDTO>()
  for (const r of act.rows) {
    let d = days.get(r.day)
    if (!d) {
      d = { day: r.day, completed: 0, failed: 0, running: 0, waiting: 0, aborted: 0 }
      days.set(r.day, d)
    }
    const bucket = (['completed', 'failed', 'running', 'aborted'] as const).includes(r.status as never) ? r.status as keyof Omit<ActivityPointDTO, 'day'>
      : (r.status === 'waiting' || r.status === 'retry') ? 'waiting' : null
    if (bucket) d[bucket] += r.c
  }

  const b = bucketsRes.rows[0] ?? {}
  const durationBuckets = [
    { label: '<1m', count: b.b0 ?? 0 },
    { label: '1–5m', count: b.b1 ?? 0 },
    { label: '5–15m', count: b.b2 ?? 0 },
    { label: '15–60m', count: b.b3 ?? 0 },
    { label: '>1h', count: b.b4 ?? 0 },
  ]

  const types: TypeRowDTO[] = typesRes.rows.map(r => ({
    name: r.name,
    runs: r.runs,
    completed: r.completed,
    failed: r.failed,
    success: r.completed + r.failed ? r.completed / (r.completed + r.failed) : 0,
    avg: Number(r.avg_ms ?? 0),
    max: Number(r.max_ms ?? 0),
  }))

  return {
    mode: 'live',
    range: await dataRange(),
    workflows,
    steps,
    logs,
    activity: [...days.values()],
    total: tot.rows[0]?.c ?? 0,
    limit,
    offset,
    types,
    durationBuckets,
    workflowNames: names.rows.map(r => r.name),
    stats: {
      total,
      byStatus,
      successRate: finished ? (byStatus.completed ?? 0) / finished : 0,
      avgDuration: p50,
      p95Duration: p95,
      active: (byStatus.running ?? 0) + (byStatus.waiting ?? 0) + (byStatus.retry ?? 0),
      failed: byStatus.failed ?? 0,
      prevTotal,
      delta: prevTotal ? ((total - prevTotal) / prevTotal) * 100 : 0,
    },
  }
}

async function workflowDetail(id: string): Promise<{ workflow: WorkflowDTO; steps: StepDTO[]; logs: LogDTO[] } | null> {
  const w = await pool.query<WorkflowRow>(`select ${WORKFLOW_COLS} from workflow_instances where id = $1`, [id])
  const row = w.rows[0]
  if (!row) return null
  const [steps, logs] = await Promise.all([
    pool.query<StepRow>(
      `select ${STEP_COLS} from step_instances where workflow_id = $1 order by order_index`,
      [id],
    ).then(r => r.rows.map(mapStep)),
    (await logsExist())
      ? pool.query<LogRow>(
        `select ${LOG_COLS} from workflow_logs where workflow_id = $1 order by timestamp limit 500`,
        [id],
      ).then(r => r.rows.map(mapLog))
      : ([] as LogDTO[]),
  ])
  return { workflow: mapWorkflow(row), steps, logs }
}

async function trace(traceId: string): Promise<{ workflows: WorkflowDTO[]; steps: StepDTO[]; logs: LogDTO[] }> {
  const w = await pool.query<WorkflowRow>(
    `select ${WORKFLOW_COLS} from workflow_instances where trace_id = $1 order by created_at`,
    [traceId],
  )
  const workflows = w.rows.map(mapWorkflow)
  if (!workflows.length) return { workflows: [], steps: [], logs: [] }
  const ids = workflows.map(x => x.id)
  const [steps, logs] = await Promise.all([
    pool.query<StepRow>(
      `select ${STEP_COLS} from step_instances where workflow_id = any($1::uuid[]) order by order_index`,
      [ids],
    ).then(r => r.rows.map(mapStep)),
    (await logsExist())
      ? pool.query<LogRow>(
        `select ${LOG_COLS} from workflow_logs where workflow_id = any($1::uuid[]) order by timestamp limit 1000`,
        [ids],
      ).then(r => r.rows.map(mapLog))
      : ([] as LogDTO[]),
  ])
  return { workflows, steps, logs }
}

function json(res: ServerResponse, code: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`)
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, authorization',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
      })
      return res.end()
    }

    if (url.pathname === '/api/health') {
      const v = await pool.query<{ db: string; v: string }>('select current_database() as db, version() as v')
      return json(res, 200, {
        ok: true,
        db: v.rows[0]?.db,
        engine: v.rows[0]?.v.split(' ').slice(0, 2).join(' '),
        authRequired: AUTH_REQUIRED,
      })
    }

    if (url.pathname === '/api/login' && req.method === 'POST') {
      if (!AUTH_REQUIRED) return json(res, 200, { token: null, authRequired: false })
      const body = await readBody(req)
      if (!passwordMatches(body.password)) {
        await new Promise(r => setTimeout(r, 350)) // slow down guessing
        return json(res, 401, { error: 'invalid password' })
      }
      const token = randomUUID() + randomUUID()
      tokens.set(token, Date.now() + TOKEN_TTL_MS)
      return json(res, 200, { token, authRequired: true })
    }

    if (url.pathname === '/api/logout' && req.method === 'POST') {
      const t = bearer(req)
      if (t) tokens.delete(t)
      return json(res, 200, { ok: true })
    }

    // Self-describing index: the console's data contract in one place.
    if (url.pathname === '/api' && req.method === 'GET') {
      return json(res, 200, {
        name: 'durable-workflow-engine console API',
        authRequired: AUTH_REQUIRED,
        endpoints: {
          'GET /api/health': 'liveness + database info + authRequired',
          'POST /api/login': '{password} -> {token} (when CONSOLE_PASSWORD is set)',
          'POST /api/logout': 'revoke the bearer token',
          'GET /api/bootstrap': 'workflows, steps, logs, activity, stats, types, durationBuckets, workflowNames, total; query: from, to, limit, offset, status, name, priority',
          'GET /api/workflows/:id': 'one workflow with its steps and logs',
          'GET /api/trace/:traceId': 'every workflow sharing a trace, with steps',
        },
      })
    }

    if (!isAuthorized(req)) return json(res, 401, { error: 'unauthorized' })

    if (url.pathname === '/api/bootstrap') {
      const now = new Date()
      const range = await dataRange()
      const to = url.searchParams.get('to') ?? range.max ?? now.toISOString()
      const from = url.searchParams.get('from') ?? new Date(new Date(to).getTime() - 29 * 86_400_000).toISOString()
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 400), 2000)
      return json(res, 200, await bootstrap({
        from, to,
        limit,
        offset: Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0),
        status: url.searchParams.get('status') ?? undefined,
        name: url.searchParams.get('name') ?? undefined,
        priority: url.searchParams.get('priority') ?? undefined,
      }))
    }

    const wfMatch = url.pathname.match(/^\/api\/workflows\/([0-9a-fA-F-]{36})$/)
    if (wfMatch) {
      const detail = await workflowDetail(wfMatch[1])
      return detail ? json(res, 200, detail) : json(res, 404, { error: 'not found' })
    }

    const traceMatch = url.pathname.match(/^\/api\/trace\/([\w-]+)$/)
    if (traceMatch) return json(res, 200, await trace(traceMatch[1]))

    json(res, 404, { error: `no route ${url.pathname}` })
  } catch (err) {
    console.error('[console-api]', err)
    json(res, 500, { error: err instanceof Error ? err.message : String(err) })
  }
})

initColumns()
  .catch(err => console.error('[console-api] column discovery failed:', (err as Error).message))
  .finally(() => {
    server.listen(PORT, () => {
      console.log(`[console-api] listening on http://localhost:${PORT} (read-only)`)
    })
  })
