/**
 * Console REST API + static UI host, shipped with the package.
 *
 * Three ways to run it:
 *   1. `npx durable-workflow-engine dwe-console`  (bin/dwe-console.js)
 *   2. embedded: `createConsoleHandler()` mounted in an existing HTTP server
 *   3. standalone: `startConsole()` / `createConsoleServer()`
 *
 * The API is read-only except for pause state (`paused_workflow_names`), which is
 * the same table the engine's `pauseWorkflowName` / `resumeWorkflowName` write.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse, Server } from 'node:http'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import pg from 'pg'

const { Pool } = pg

// ── shapes returned to the console UI ────────────────────────────────────────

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
  name: string; runs: number; completed: number; failed: number
  success: number; avg: number; max: number
}

export interface ActivityPointDTO {
  day: string
  completed: number; failed: number; running: number; waiting: number; aborted: number
}

export type PauseMode = 'drain' | 'stop'

export interface PauseRow { name: string; mode: PauseMode }

// ── options ──────────────────────────────────────────────────────────────────

export interface ConsoleServerOptions {
  /** Reuse the host application's pool instead of opening a new one. */
  pool?: pg.Pool
  /** Or let the console open its own pool. */
  connectionString?: string
  pg?: { host?: string; port?: number; user?: string; password?: string; database?: string }
  /** Enable the password gate (equivalent to CONSOLE_PASSWORD). */
  password?: string
  /** Mount under a prefix, e.g. '/console'. The host keeps the rest of the site. */
  basePath?: string
  /** Where the built UI lives. Defaults to `<package>/dist/console-ui`; `false` disables serving it. */
  uiDir?: string | false
  /** Defaults to 5181. */
  port?: number
  host?: string
  log?: (message: string) => void
}

export type ConsoleHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>

// ── raw row shapes (any column may be absent on older schemas) ───────────────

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
interface PauseRowDB { name: string; mode: PauseMode }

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

// Priority labels mirror the engine: WORKFLOW_PRIORITY_MAP = { high: 10, normal: 5, low: 0 }.
const PRIORITY_SQL: Record<string, string> = {
  high: 'coalesce(priority, 5) >= 10',
  low: 'coalesce(priority, 5) <= 0',
  normal: 'coalesce(priority, 5) > 0 and coalesce(priority, 5) < 10',
}

interface BootstrapParams {
  from: string; to: string; limit: number; offset?: number
  status?: string; name?: string; priority?: string
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
}

/**
 * Build a request handler. Returns `true` when the request belonged to the
 * console, so a host can chain it in front of its own routes.
 */
export function createConsoleHandler(options: ConsoleServerOptions = {}): ConsoleHandler {
  const pool = options.pool ?? new Pool({
    connectionString: options.connectionString ?? process.env.DATABASE_URL,
    host: options.pg?.host ?? process.env.PGHOST ?? 'localhost',
    port: options.pg?.port ?? Number(process.env.PGPORT ?? 5432),
    user: options.pg?.user ?? process.env.PGUSER ?? 'postgres',
    password: options.pg?.password ?? process.env.PGPASSWORD ?? 'root',
    database: options.pg?.database ?? process.env.PGDATABASE ?? 'workflow-test',
    max: 6,
    idleTimeoutMillis: 30_000,
  })

  const PASSWORD = options.password ?? process.env.CONSOLE_PASSWORD ?? ''
  const AUTH_REQUIRED = PASSWORD.length > 0
  const TOKEN_TTL_MS = 12 * 60 * 60 * 1000
  const tokens = new Map<string, number>()
  const basePath = options.basePath ? `/${options.basePath.replace(/^\/+|\/+$/g, '')}` : ''
  const uiDir = options.uiDir === false ? null : (options.uiDir ?? join(__dirname, '..', 'console-ui'))
  const log = options.log ?? (() => { /* quiet by default */ })

  // ── schema-adaptive columns ────────────────────────────────────────────────
  const colCache = new Map<string, Set<string>>()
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

  let WORKFLOW_COLS = WORKFLOW_WANTED.join(',')
  let STEP_COLS = STEP_WANTED.join(',')
  let LOG_COLS = LOG_WANTED.join(',')
  let hasLogs: boolean | null = null
  let hasPauses: boolean | null = null

  async function initSchema(): Promise<void> {
    WORKFLOW_COLS = (await pick('workflow_instances', WORKFLOW_WANTED)).join(',')
    STEP_COLS = (await pick('step_instances', STEP_WANTED)).join(',')
    LOG_COLS = (await pick('workflow_logs', LOG_WANTED)).join(',')
    const tables = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema='public'`,
    )
    const names = new Set(tables.rows.map(r => r.table_name))
    hasLogs = names.has('workflow_logs')
    hasPauses = names.has('paused_workflow_names')
  }

  async function logsExist(): Promise<boolean> {
    if (hasLogs === null) await initSchema()
    return Boolean(hasLogs)
  }

  // ── auth ───────────────────────────────────────────────────────────────────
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
  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown> } catch { return {} }
  }

  // ── data reads ─────────────────────────────────────────────────────────────
  async function dataRange(): Promise<{ min: string | null; max: string | null }> {
    const r = await pool.query<{ min: Date | null; max: Date | null }>(
      'select min(created_at) as min, max(created_at) as max from workflow_instances',
    )
    return { min: iso(r.rows[0]?.min), max: iso(r.rows[0]?.max) }
  }

  async function bootstrap({ from, to, limit, offset = 0, status, name, priority }: BootstrapParams) {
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
    const totalQ = pool.query<TotalRow>(`select count(*)::int as c from workflow_instances where ${clause}`, params)
    const statusQ = pool.query<StatusCountRow>(
      `select status, count(*)::int as c from workflow_instances where ${clause} group by 1`, params,
    )
    const durationQ = pool.query<DurationRow>(
      `select
         percentile_cont(0.5) within group (order by extract(epoch from (finished_at - started_at)) * 1000) as p50,
         percentile_cont(0.95) within group (order by extract(epoch from (finished_at - started_at)) * 1000) as p95
       from workflow_instances
       where ${clause} and started_at is not null and finished_at is not null`, params,
    )
    const span = new Date(to).getTime() - new Date(from).getTime()
    const prevQ = pool.query<TotalRow>(
      'select count(*)::int as c from workflow_instances where created_at >= $1 and created_at < $2',
      [new Date(new Date(from).getTime() - span).toISOString(), from],
    )
    const activityQ = pool.query<DayRow>(
      `select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, status, count(*)::int as c
       from workflow_instances where created_at >= $1 and created_at <= $2
       group by 1, 2 order by 1`, [from, to],
    )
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
       group by name order by runs desc`, params,
    )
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
       ) t`, params,
    )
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

    const days = new Map<string, ActivityPointDTO>()
    for (const r of act.rows) {
      let d = days.get(r.day)
      if (!d) {
        d = { day: r.day, completed: 0, failed: 0, running: 0, waiting: 0, aborted: 0 }
        days.set(r.day, d)
      }
      const bucket = (['completed', 'failed', 'running', 'aborted'] as const).includes(r.status as never)
        ? r.status as keyof Omit<ActivityPointDTO, 'day'>
        : (r.status === 'waiting' || r.status === 'retry') ? 'waiting' : null
      if (bucket) d[bucket] += r.c
    }

    const b = bucketsRes.rows[0] ?? {}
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
      mode: 'live' as const,
      range: await dataRange(),
      workflows,
      steps,
      logs,
      activity: [...days.values()],
      total: tot.rows[0]?.c ?? 0,
      limit,
      offset,
      types,
      durationBuckets: [
        { label: '<1m', count: b.b0 ?? 0 },
        { label: '1–5m', count: b.b1 ?? 0 },
        { label: '5–15m', count: b.b2 ?? 0 },
        { label: '15–60m', count: b.b3 ?? 0 },
        { label: '>1h', count: b.b4 ?? 0 },
      ],
      workflowNames: names.rows.map(r => r.name),
      stats: {
        total,
        byStatus,
        successRate: finished ? (byStatus.completed ?? 0) / finished : 0,
        avgDuration: Number(dur.rows[0]?.p50 ?? 0),
        p95Duration: Number(dur.rows[0]?.p95 ?? 0),
        active: (byStatus.running ?? 0) + (byStatus.waiting ?? 0) + (byStatus.retry ?? 0),
        failed: byStatus.failed ?? 0,
        prevTotal,
        delta: prevTotal ? ((total - prevTotal) / prevTotal) * 100 : 0,
      },
    }
  }

  async function workflowDetail(id: string) {
    const w = await pool.query<WorkflowRow>(`select ${WORKFLOW_COLS} from workflow_instances where id = $1`, [id])
    const row = w.rows[0]
    if (!row) return null
    const [steps, logs] = await Promise.all([
      pool.query<StepRow>(
        `select ${STEP_COLS} from step_instances where workflow_id = $1 order by order_index`, [id],
      ).then(r => r.rows.map(mapStep)),
      (await logsExist())
        ? pool.query<LogRow>(
          `select ${LOG_COLS} from workflow_logs where workflow_id = $1 order by timestamp limit 500`, [id],
        ).then(r => r.rows.map(mapLog))
        : ([] as LogDTO[]),
    ])
    return { workflow: mapWorkflow(row), steps, logs }
  }

  async function trace(traceId: string) {
    const w = await pool.query<WorkflowRow>(
      `select ${WORKFLOW_COLS} from workflow_instances where trace_id = $1 order by created_at`, [traceId],
    )
    const workflows = w.rows.map(mapWorkflow)
    if (!workflows.length) return { workflows: [], steps: [], logs: [] }
    const ids = workflows.map(x => x.id)
    const [steps, logs] = await Promise.all([
      pool.query<StepRow>(
        `select ${STEP_COLS} from step_instances where workflow_id = any($1::uuid[]) order by order_index`, [ids],
      ).then(r => r.rows.map(mapStep)),
      (await logsExist())
        ? pool.query<LogRow>(
          `select ${LOG_COLS} from workflow_logs where workflow_id = any($1::uuid[]) order by timestamp limit 1000`, [ids],
        ).then(r => r.rows.map(mapLog))
        : ([] as LogDTO[]),
    ])
    return { workflows, steps, logs }
  }

  // ── pause state (the only writes) ──────────────────────────────────────────
  async function pausesAvailable(): Promise<boolean> {
    if (hasPauses === null) await initSchema()
    return Boolean(hasPauses)
  }

  async function listPauses(): Promise<{ available: boolean; pauses: PauseRow[] }> {
    if (!(await pausesAvailable())) return { available: false, pauses: [] }
    const r = await pool.query<PauseRowDB>('select name, mode from paused_workflow_names order by name')
    return { available: true, pauses: r.rows.map(x => ({ name: x.name, mode: x.mode })) }
  }

  async function pauseName(name: string, mode: PauseMode): Promise<void> {
    await pool.query(
      `insert into paused_workflow_names (name, mode) values ($1, $2)
       on conflict (name) do update set mode = excluded.mode`, [name, mode],
    )
  }

  async function resumeName(name: string): Promise<void> {
    await pool.query('delete from paused_workflow_names where name = $1', [name])
  }

  // ── pending purge ──────────────────────────────────────────────────────────
  // Deletes runs that are still `pending` (never leased); steps and wait/group
  // rows cascade from workflow_instances. Optional name and created-before scope.
  // Mirrors WorkflowManager.purgePendingWorkflows.
  async function pendingCounts(): Promise<{ count: number; byName: Record<string, number> }> {
    const r = await pool.query<{ name: string | null; c: number }>(
      `select name, count(*)::int as c from workflow_instances where status = 'pending' group by name`,
    )
    const byName: Record<string, number> = {}
    let count = 0
    for (const row of r.rows) {
      if (!row.name) continue
      byName[row.name] = row.c
      count += row.c
    }
    return { count, byName }
  }

  async function purgePending(name?: string, olderThan?: string): Promise<number> {
    const where = [`status = 'pending'`]
    const params: unknown[] = []
    if (name) { params.push(name); where.push(`name = $${params.length}`) }
    if (olderThan) { params.push(olderThan); where.push(`created_at < $${params.length}`) }
    const r = await pool.query<{ c: number }>(
      `with removed as (
         delete from workflow_instances where ${where.join(' and ')} returning id
       ) select count(*)::int as c from removed`, params,
    )
    const deleted = Number(r.rows[0]?.c ?? 0)
    if (deleted) log(`[console-api] purged ${deleted} pending workflow(s)${name ? ` of ${name}` : ''}`)
    return deleted
  }

  // ── responses ──────────────────────────────────────────────────────────────
  function json(res: ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    })
    res.end(JSON.stringify(body))
  }

  // ── static UI ──────────────────────────────────────────────────────────────
  async function serveUi(res: ServerResponse, pathname: string): Promise<boolean> {
    if (!uiDir) return false
    const rel = normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '')
    let file = join(uiDir, rel)
    try {
      const s = await stat(file)
      if (s.isDirectory()) file = join(file, 'index.html')
    } catch {
      // SPA fallback for client-side routes
      if (extname(rel)) return false
      file = join(uiDir, 'index.html')
    }
    try {
      const s = await stat(file)
      if (!s.isFile()) return false
    } catch { return false }

    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600',
    })
    createReadStream(file).pipe(res)
    return true
  }

  // ── handler ────────────────────────────────────────────────────────────────
  return async function consoleHandler(req, res): Promise<boolean> {
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      return false
    }

    // Only take requests under basePath (when mounted inside a host app).
    let pathname = url.pathname
    if (basePath) {
      if (!pathname.startsWith(basePath)) return false
      pathname = pathname.slice(basePath.length) || '/'
      url.pathname = pathname
    }

    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'content-type, authorization',
          'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
        })
        res.end()
        return true
      }

      if (pathname === '/api/health') {
        const v = await pool.query<{ db: string; v: string }>('select current_database() as db, version() as v')
        json(res, 200, {
          ok: true,
          db: v.rows[0]?.db,
          engine: v.rows[0]?.v.split(' ').slice(0, 2).join(' '),
          authRequired: AUTH_REQUIRED,
          pausesAvailable: await pausesAvailable(),
        })
        return true
      }

      if (pathname === '/api/login' && req.method === 'POST') {
        if (!AUTH_REQUIRED) { json(res, 200, { token: null, authRequired: false }); return true }
        const body = await readBody(req)
        if (!passwordMatches(body.password)) {
          await new Promise(r => setTimeout(r, 350))
          json(res, 401, { error: 'invalid password' })
          return true
        }
        const token = randomUUID() + randomUUID()
        tokens.set(token, Date.now() + TOKEN_TTL_MS)
        json(res, 200, { token, authRequired: true })
        return true
      }

      if (pathname === '/api/logout' && req.method === 'POST') {
        const t = bearer(req)
        if (t) tokens.delete(t)
        json(res, 200, { ok: true })
        return true
      }

      if (pathname === '/api' && req.method === 'GET') {
        json(res, 200, {
          name: 'durable-workflow-engine console API',
          authRequired: AUTH_REQUIRED,
          endpoints: {
            'GET /api/health': 'liveness + database info + authRequired + pausesAvailable',
            'POST /api/login': '{password} -> {token} (when CONSOLE_PASSWORD is set)',
            'POST /api/logout': 'revoke the bearer token',
            'GET /api/bootstrap': 'workflows, steps, logs, activity, stats, types, durationBuckets, workflowNames, total; query: from, to, limit, offset, status, name, priority',
            'GET /api/workflows/:id': 'one workflow with its steps and logs',
            'GET /api/trace/:traceId': 'every workflow sharing a trace, with steps',
            'GET /api/pending': 'pending run counts, overall and by workflow name',
            'POST /api/pending/purge': '{name?, olderThan?} delete pending runs (and their steps); returns deletedCount',
            'GET /api/pauses': 'paused workflow names + modes',
            'POST /api/pauses': '{name, mode: "drain"|"stop"} pause new work for a workflow name',
            'DELETE /api/pauses/:name': 'resume a paused workflow name',
          },
        })
        return true
      }

      if (pathname.startsWith('/api/')) {
        if (!isAuthorized(req)) { json(res, 401, { error: 'unauthorized' }); return true }

        if (pathname === '/api/pending' && req.method === 'GET') {
          const counts = await pendingCounts()
          const name = url.searchParams.get('name') ?? undefined
          json(res, 200, {
            count: name ? (counts.byName[name] ?? 0) : counts.count,
            total: counts.count,
            byName: counts.byName,
          })
          return true
        }

        if (pathname === '/api/pending/purge' && req.method === 'POST') {
          const body = await readBody(req)
          const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined
          let olderThan: string | undefined
          if (body.olderThan !== undefined && body.olderThan !== null && body.olderThan !== '') {
            const d = new Date(String(body.olderThan))
            if (Number.isNaN(d.getTime())) { json(res, 400, { error: 'olderThan must be an ISO date' }); return true }
            olderThan = d.toISOString()
          }
          const deletedCount = await purgePending(name, olderThan)
          json(res, 200, { deletedCount, ...(await pendingCounts()) })
          return true
        }

        if (pathname === '/api/bootstrap') {
          const range = await dataRange()
          const to = url.searchParams.get('to') ?? range.max ?? new Date().toISOString()
          const from = url.searchParams.get('from') ?? new Date(new Date(to).getTime() - 29 * 86_400_000).toISOString()
          const limit = Math.min(Number(url.searchParams.get('limit') ?? 400), 2000)
          json(res, 200, await bootstrap({
            from, to, limit,
            offset: Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0),
            status: url.searchParams.get('status') ?? undefined,
            name: url.searchParams.get('name') ?? undefined,
            priority: url.searchParams.get('priority') ?? undefined,
          }))
          return true
        }

        if (pathname === '/api/pauses') {
          if (req.method === 'GET') { json(res, 200, await listPauses()); return true }
          if (req.method === 'POST') {
            const body = await readBody(req)
            const name = String(body.name ?? '').trim()
            const mode = body.mode === 'stop' ? 'stop' : 'drain'
            if (!name) { json(res, 400, { error: 'name is required' }); return true }
            if (!(await pausesAvailable())) {
              json(res, 400, { error: 'paused_workflow_names table not found — run the engine schema first' })
              return true
            }
            await pauseName(name, mode)
            log(`[console-api] paused ${name} (${mode})`)
            json(res, 200, await listPauses())
            return true
          }
        }

        const pauseMatch = pathname.match(/^\/api\/pauses\/(.+)$/)
        if (pauseMatch && req.method === 'DELETE') {
          const name = decodeURIComponent(pauseMatch[1])
          if (!(await pausesAvailable())) { json(res, 400, { error: 'paused_workflow_names table not found' }); return true }
          await resumeName(name)
          log(`[console-api] resumed ${name}`)
          json(res, 200, await listPauses())
          return true
        }

        const wfMatch = pathname.match(/^\/api\/workflows\/([0-9a-fA-F-]{36})$/)
        if (wfMatch) {
          const detail = await workflowDetail(wfMatch[1])
          json(res, detail ? 200 : 404, detail ?? { error: 'not found' })
          return true
        }

        const traceMatch = pathname.match(/^\/api\/trace\/([\w-]+)$/)
        if (traceMatch) { json(res, 200, await trace(traceMatch[1])); return true }

        json(res, 404, { error: `no route ${pathname}` })
        return true
      }

      // Anything else is the UI.
      return await serveUi(res, pathname)
    } catch (err) {
      log(`[console-api] ${err instanceof Error ? err.message : String(err)}`)
      if (!res.headersSent) json(res, 500, { error: err instanceof Error ? err.message : String(err) })
      return true
    }
  }
}

/** Standalone server wrapping the handler. */
export function createConsoleServer(options: ConsoleServerOptions = {}): { server: Server; handler: ConsoleHandler } {
  const handler = createConsoleHandler(options)
  const server = createServer((req, res) => {
    void handler(req, res).then(handled => {
      if (!handled) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found') }
    })
  })
  return { server, handler }
}

/** Start a standalone console (API + UI) and resolve once it is listening. */
export async function startConsole(options: ConsoleServerOptions = {}): Promise<{
  url: string
  server: Server
  close: () => Promise<void>
}> {
  const { server } = createConsoleServer(options)
  const port = options.port ?? Number(process.env.PORT ?? 5181)
  const host = options.host ?? process.env.HOST ?? '127.0.0.1'
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve())
  })
  return {
    url: `http://${host}:${port}`,
    server,
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  }
}
