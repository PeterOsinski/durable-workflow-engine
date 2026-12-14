/**
 * Read-only HTTP API for the workflow console.
 *
 * There is no write path here on purpose: the engine owns the tables, and the
 * console is an observability surface. Point it at the same Postgres the worker
 * uses.
 *
 *   DATABASE_URL=postgres://user:pass@host:5432/db node server/index.mjs
 *   # or PG* variables; PORT defaults to 5181
 *
 * Endpoints
 *   GET /api/health
 *   GET /api/bootstrap?from&to&limit&status&name
 *   GET /api/workflows/:id
 *   GET /api/trace/:traceId
 */
import { createServer } from 'node:http'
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
const tokens = new Map() // token -> expiry

function bearer(req) {
  const h = req.headers['authorization'] ?? ''
  const m = /^Bearer\s+(.+)$/i.exec(h)
  return m ? m[1] : null
}
function isAuthorized(req) {
  if (!AUTH_REQUIRED) return true
  const t = bearer(req)
  if (!t) return false
  const exp = tokens.get(t)
  if (!exp) return false
  if (exp < Date.now()) { tokens.delete(t); return false }
  return true
}
function passwordMatches(input) {
  const a = Buffer.from(String(input ?? ''))
  const b = Buffer.from(PASSWORD)
  return a.length === b.length && timingSafeEqual(a, b)
}
async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') } catch { return {} }
}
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

const colCache = new Map()
/** Older databases predate newer columns (initial_data, source, …). Select only
 *  what actually exists so the console works against any schema version. */
async function columnsOf(table) {
  if (colCache.has(table)) return colCache.get(table)
  const r = await pool.query(
    `select column_name from information_schema.columns
     where table_schema='public' and table_name=$1`, [table],
  )
  const set = new Set(r.rows.map(x => x.column_name))
  colCache.set(table, set)
  return set
}

async function pick(table, wanted) {
  const have = await columnsOf(table)
  return wanted.filter(c => have.has(c))
}

const hasLogs = { value: null }
async function logsExist() {
  if (hasLogs.value !== null) return hasLogs.value
  const r = await pool.query(
    `select exists (select 1 from information_schema.tables
      where table_schema='public' and table_name='workflow_logs') as ok`,
  )
  hasLogs.value = r.rows[0].ok
  return hasLogs.value
}

const iso = (d) => (d instanceof Date ? d.toISOString() : d ?? null)

function mapWorkflow(r) {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    data: r.data ?? {},
    initialData: r.initial_data ?? undefined,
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

function mapStep(r) {
  return {
    id: r.id,
    workflowId: r.workflow_id,
    stepName: r.step_name,
    status: r.status,
    data: r.data ?? {},
    retryCount: r.retry_count ?? 0,
    orderIndex: r.order_index ?? 0,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  }
}

function mapLog(r) {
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
    data: r.data ?? undefined,
  }
}

const WORKFLOW_WANTED = ['id','name','status','data','initial_data','status_messages','retry_count','retry_delay_ms','custom_id','trace_id','priority','created_at','updated_at','started_at','finished_at']
const STEP_WANTED = ['id','workflow_id','step_name','status','data','retry_count','order_index','created_at','updated_at','started_at','finished_at']
const LOG_WANTED = ['id','workflow_id','step_id','workflow_name','step_name','timestamp','level','message','data','source']

let WORKFLOW_COLS = WORKFLOW_WANTED.join(',')
let STEP_COLS = STEP_WANTED.join(',')
let LOG_COLS = LOG_WANTED.join(',')
async function initColumns() {
  WORKFLOW_COLS = (await pick('workflow_instances', WORKFLOW_WANTED)).join(',')
  STEP_COLS = (await pick('step_instances', STEP_WANTED)).join(',')
  LOG_COLS = (await pick('workflow_logs', LOG_WANTED)).join(',')
  console.log('[console-api] workflow_instances columns:', WORKFLOW_COLS)
}

async function dataRange() {
  const r = await pool.query(
    'select min(created_at) as min, max(created_at) as max from workflow_instances',
  )
  return { min: iso(r.rows[0].min), max: iso(r.rows[0].max) }
}

// Priority labels mirror the engine: WORKFLOW_PRIORITY_MAP = { high: 10, normal: 5, low: 0 },
// with any integer 0..10 accepted at schedule time. NULL means the default (normal).
const PRIORITY_SQL = {
  high: 'coalesce(priority, 5) >= 10',
  low: 'coalesce(priority, 5) <= 0',
  normal: 'coalesce(priority, 5) > 0 and coalesce(priority, 5) < 10',
}

async function bootstrap({ from, to, limit, offset = 0, status, name, priority }) {
  const where = ['created_at >= $1', 'created_at <= $2']
  const params = [from, to]
  if (status && status !== 'all') { params.push(status); where.push(`status = $${params.length}`) }
  if (name) { params.push(`%${name}%`); where.push(`name ilike $${params.length}`) }
  if (priority && priority !== 'all' && PRIORITY_SQL[priority]) where.push(PRIORITY_SQL[priority])
  const clause = where.join(' and ')

  const workflowsQ = pool.query(
    `select ${WORKFLOW_COLS} from workflow_instances where ${clause}
     order by created_at desc limit $${params.length + 1} offset $${params.length + 2}`,
    [...params, limit, offset],
  )

  // How many rows match the filters — the list is paged, so the client cannot
  // count them itself.
  const totalQ = pool.query(
    `select count(*)::int as c from workflow_instances where ${clause}`,
    params,
  )

  const statusQ = pool.query(
    `select status, count(*)::int as c from workflow_instances where ${clause} group by 1`,
    params,
  )

  const durationQ = pool.query(
    `select
       percentile_cont(0.5) within group (order by extract(epoch from (finished_at - started_at)) * 1000) as p50,
       percentile_cont(0.95) within group (order by extract(epoch from (finished_at - started_at)) * 1000) as p95
     from workflow_instances
     where ${clause} and started_at is not null and finished_at is not null`,
    params,
  )

  const prevQ = (() => {
    const span = new Date(to).getTime() - new Date(from).getTime()
    return pool.query(
      'select count(*)::int as c from workflow_instances where created_at >= $1 and created_at < $2',
      [new Date(new Date(from).getTime() - span).toISOString(), from],
    )
  })()

  const activityQ = pool.query(
    `select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, status, count(*)::int as c
     from workflow_instances where created_at >= $1 and created_at <= $2
     group by 1, 2 order by 1`,
    [from, to],
  )

  // Per-workflow-type breakdown, over the whole filtered range (not just the page).
  const typesQ = pool.query(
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
  const bucketsQ = pool.query(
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
  const namesQ = pool.query('select distinct name from workflow_instances order by name')

  const [w, st, dur, prev, act, tot, typesRes, bucketsRes, names] = await Promise.all([
    workflowsQ, statusQ, durationQ, prevQ, activityQ, totalQ, typesQ, bucketsQ, namesQ,
  ])
  const workflows = w.rows.map(mapWorkflow)
  const ids = workflows.map(x => x.id)

  const [steps, logs] = await Promise.all([
    ids.length
      ? pool.query(
        `select ${STEP_COLS} from step_instances where workflow_id = any($1::uuid[]) order by order_index`,
        [ids],
      ).then(r => r.rows.map(mapStep))
      : [],
    (await logsExist()) && ids.length
      ? pool.query(
        `select ${LOG_COLS} from workflow_logs where workflow_id = any($1::uuid[]) order by timestamp desc limit 2000`,
        [ids],
      ).then(r => r.rows.map(mapLog).reverse())
      : [],
  ])

  const byStatus = {}
  for (const r of st.rows) byStatus[r.status] = r.c
  const finished = (byStatus.completed ?? 0) + (byStatus.failed ?? 0)
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0)
  const prevTotal = prev.rows[0].c
  const p50 = Number(dur.rows[0]?.p50 ?? 0)
  const p95 = Number(dur.rows[0]?.p95 ?? 0)

  // pivot daily rows into the shape the charts expect
  const days = new Map()
  for (const r of act.rows) {
    if (!days.has(r.day)) days.set(r.day, { day: r.day, completed: 0, failed: 0, running: 0, waiting: 0, aborted: 0 })
    const d = days.get(r.day)
    const bucket = ['completed', 'failed', 'running', 'aborted'].includes(r.status) ? r.status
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

  const types = typesRes.rows.map(r => ({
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
    total: tot.rows[0].c,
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

async function workflowDetail(id) {
  const w = await pool.query(`select ${WORKFLOW_COLS} from workflow_instances where id = $1`, [id])
  if (!w.rows.length) return null
  const [steps, logs] = await Promise.all([
    pool.query(
      `select ${STEP_COLS} from step_instances where workflow_id = $1 order by order_index`,
      [id],
    ).then(r => r.rows.map(mapStep)),
    (await logsExist())
      ? pool.query(
        `select ${LOG_COLS} from workflow_logs where workflow_id = $1 order by timestamp limit 500`,
        [id],
      ).then(r => r.rows.map(mapLog))
      : [],
  ])
  return { workflow: mapWorkflow(w.rows[0]), steps, logs }
}

async function trace(traceId) {
  const w = await pool.query(
    `select ${WORKFLOW_COLS} from workflow_instances where trace_id = $1 order by created_at`,
    [traceId],
  )
  const workflows = w.rows.map(mapWorkflow)
  if (!workflows.length) return { workflows: [], steps: [], logs: [] }
  const ids = workflows.map(x => x.id)
  const [steps, logs] = await Promise.all([
    pool.query(
      `select ${STEP_COLS} from step_instances where workflow_id = any($1::uuid[]) order by order_index`,
      [ids],
    ).then(r => r.rows.map(mapStep)),
    (await logsExist())
      ? pool.query(
        `select ${LOG_COLS} from workflow_logs where workflow_id = any($1::uuid[]) order by timestamp limit 1000`,
        [ids],
      ).then(r => r.rows.map(mapLog))
      : [],
  ])
  return { workflows, steps, logs }
}

function json(res, code, body) {
  const payload = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)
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
      const v = await pool.query('select current_database() as db, version() as v')
      return json(res, 200, {
        ok: true,
        db: v.rows[0].db,
        engine: v.rows[0].v.split(' ').slice(0, 2).join(' '),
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
    json(res, 500, { error: String(err?.message ?? err) })
  }
})

initColumns()
  .catch(err => console.error('[console-api] column discovery failed:', err.message))
  .finally(() => {
    server.listen(PORT, () => {
      console.log(`[console-api] listening on http://localhost:${PORT} (read-only)`)
    })
  })
