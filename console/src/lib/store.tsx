import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { activitySeries, buildDataset, durationBuckets, HERO_WORKFLOW_ID } from './mock'
import {
  durationOf, type ActivityPoint, type Dataset, type StepInstance, type WorkflowInstance, type WorkflowLogEntry,
} from './types'

// Explicit API base (dev / split deployments) or same-origin when the console is
// served by its own REST API (the packaged `dwe-console` process).
const API = import.meta.env.VITE_API_BASE as string | undefined
const BASE = API ?? ''

export interface Stats {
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

function computeStats(ds: Dataset, from: Date, to: Date): Stats {
  const inRange = ds.workflows.filter(w => {
    const t = new Date(w.createdAt).getTime()
    return t >= from.getTime() && t <= to.getTime() + 86_400_000
  })
  const byStatus: Record<string, number> = {}
  for (const w of inRange) byStatus[w.status] = (byStatus[w.status] ?? 0) + 1

  const durations = inRange.map(durationOf).filter((d): d is number => d !== null).sort((a, b) => a - b)
  const avg = durations.length ? durations.reduce((s, d) => s + d, 0) / durations.length : 0
  const p95 = durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] : 0
  const finished = (byStatus.completed ?? 0) + (byStatus.failed ?? 0)

  const span = to.getTime() - from.getTime()
  const prevTotal = ds.workflows.filter(w => {
    const t = new Date(w.createdAt).getTime()
    return t >= from.getTime() - span && t < from.getTime()
  }).length

  return {
    total: inRange.length,
    byStatus,
    successRate: finished ? (byStatus.completed ?? 0) / finished : 0,
    avgDuration: avg,
    p95Duration: p95,
    active: (byStatus.running ?? 0) + (byStatus.waiting ?? 0) + (byStatus.retry ?? 0),
    failed: byStatus.failed ?? 0,
    prevTotal,
    delta: prevTotal ? ((inRange.length - prevTotal) / prevTotal) * 100 : 0,
  }
}

export interface TypeRow {
  name: string; runs: number; completed: number; failed: number
  success: number; avg: number; max: number
}

interface LivePayload {
  range: { min: string; max: string }
  workflows: WorkflowInstance[]
  steps: StepInstance[]
  logs: WorkflowLogEntry[]
  activity: ActivityPoint[]
  stats: Stats
  total: number
  limit: number
  offset: number
  types: TypeRow[]
  durationBuckets: { label: string; count: number }[]
  workflowNames: string[]
}

export const PAGE_SIZE = 25

/** Same shape as the server's per-type aggregate, for mock mode. */
function computeTypes(rows: WorkflowInstance[]): TypeRow[] {
  const by = new Map<string, TypeRow>()
  for (const w of rows) {
    const t = by.get(w.name) ?? { name: w.name, runs: 0, completed: 0, failed: 0, success: 0, avg: 0, max: 0 }
    t.runs++
    if (w.status === 'completed') t.completed++
    if (w.status === 'failed') t.failed++
    const d = w.startedAt && w.finishedAt
      ? new Date(w.finishedAt).getTime() - new Date(w.startedAt).getTime() : null
    if (d !== null) { t.max = Math.max(t.max, d) }
    by.set(w.name, t)
  }
  return [...by.values()].map(t => {
    const finished = t.completed + t.failed
    const timed = rows.filter(w => w.name === t.name && w.startedAt && w.finishedAt)
    const avg = timed.length
      ? timed.reduce((a, w) => a + (new Date(w.finishedAt!).getTime() - new Date(w.startedAt!).getTime()), 0) / timed.length
      : 0
    return { ...t, success: finished ? t.completed / finished : 0, avg }
  }).sort((a, b) => b.runs - a.runs)
}

interface DetailPayload { workflow: WorkflowInstance; steps: StepInstance[]; logs: WorkflowLogEntry[] }

export interface ConsoleState {
  mode: 'mock' | 'live'
  ds: Dataset
  loading: boolean
  error?: string
  from: Date
  to: Date
  preset: string
  setPreset: (id: string, days: number) => void
  setRange: (from: string, to: string) => void
  workflows: WorkflowInstance[]
  stats: Stats
  activity: ActivityPoint[]
  buckets: { label: string; count: number }[]
  types: TypeRow[]
  total: number
  offset: number
  setOffset: (n: number) => void
  selectedId: string
  select: (id: string) => void
  selected?: WorkflowInstance
  steps: StepInstance[]
  related: WorkflowInstance[]
  logsOf: (id: string) => WorkflowLogEntry[]
  stepsOf: (id: string) => StepInstance[]
  name: string
  setName: (v: string) => void
  statusFilter: string
  setStatus: (v: string) => void
  priorityFilter: string
  setPriority: (v: string) => void
  workflowNames: string[]
  /** Manual refresh; in live mode re-runs the bootstrap query. */
  refresh: () => void
  autoRefresh: boolean
  setAutoRefresh: (v: boolean) => void
  lastUpdated?: Date
  /** true when the API server was started with CONSOLE_PASSWORD. */
  authRequired: boolean
  authed: boolean
  authError?: string
  login: (password: string) => Promise<boolean>
  logout: () => Promise<void>
  /** Paused workflow names (the engine's paused_workflow_names table). */
  pauses: PauseRow[]
  pausesAvailable: boolean
  pauseName: (name: string, mode: PauseMode) => Promise<void>
  resumeName: (name: string) => Promise<void>
  pausedMode: (name: string) => PauseMode | undefined
  /** Pending (never leased) runs, overall and per workflow name. */
  pending: { count: number; byName: Record<string, number> }
  purgePending: (name?: string) => Promise<number>
}

export type PauseMode = 'drain' | 'stop'
export interface PauseRow { name: string; mode: PauseMode }


const Ctx = createContext<ConsoleState | null>(null)

const TOKEN_KEY = 'console.token'
let authToken: string | null = (() => {
  try { return sessionStorage.getItem(TOKEN_KEY) } catch { return null }
})()
let onUnauthorized: (() => void) | null = null

function setToken(token: string | null) {
  authToken = token
  try { token ? sessionStorage.setItem(TOKEN_KEY, token) : sessionStorage.removeItem(TOKEN_KEY) } catch { /* storage blocked */ }
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    headers: authToken ? { authorization: `Bearer ${authToken}` } : undefined,
  })
  if (res.status === 401) {
    // token expired / server restarted with a different password
    setToken(null)
    onUnauthorized?.()
    throw new Error('Session expired — sign in again')
  }
  if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => '')}`.slice(0, 200))
  return res.json() as Promise<T>
}

async function sendJson<T>(path: string, method: 'POST' | 'DELETE', body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) { setToken(null); onUnauthorized?.(); throw new Error('Session expired — sign in again') }
  if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => '')}`.slice(0, 200))
  return res.json() as Promise<T>
}

export function ConsoleProvider({ children, initialId }: { children: ReactNode; initialId?: string }) {
  const [live, setLive] = useState(Boolean(API))
  const mockDs = useMemo(() => buildDataset(), [])

  const today = new Date()
  const [to, setTo] = useState<Date>(today)
  const [from, setFrom] = useState<Date>(() => {
    const d = new Date(today); d.setDate(d.getDate() - 29); return d
  })
  const [preset, setPresetId] = useState('30d')
  const [name, setName] = useState('')
  const [statusFilter, setStatus] = useState('all')
  const [priorityFilter, setPriority] = useState('all')
  const [offset, setOffset] = useState(0)
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<Date | undefined>()
  const [nonce, setNonce] = useState(0)

  // Served by our own API (packaged console): no env var, but /api/health answers.
  useEffect(() => {
    if (API) return
    let cancelled = false
    fetch('/api/health')
      .then(r => (r.ok ? r.json() : null))
      .then((h: { ok?: boolean } | null) => { if (!cancelled && h?.ok) setLive(true) })
      .catch(() => { /* dev server without the API: stay on mock data */ })
    return () => { cancelled = true }
  }, [])

  const [authRequired, setAuthRequired] = useState<boolean>(!live ? false : true)
  const [authed, setAuthed] = useState<boolean>(!live ? true : Boolean(authToken))
  const [authError, setAuthError] = useState<string | undefined>()
  const [pending, setPending] = useState<{ count: number; byName: Record<string, number> }>({ count: 0, byName: {} })
  const [pauses, setPauses] = useState<PauseRow[]>([])
  const [pausesAvailable, setPausesAvailable] = useState(false)
  const [payload, setPayload] = useState<LivePayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [details, setDetails] = useState<Record<string, DetailPayload>>({})
  const [traces, setTraces] = useState<Record<string, WorkflowInstance[]>>({})
  // `?id=` deep-links straight to a run (and to a finished one for review).
  const [selectedId, setSelectedId] = useState(initialId ?? (live ? '' : HERO_WORKFLOW_ID))
  const rangeInitialised = useRef(false)

  useEffect(() => {
    if (!live) return
    let cancelled = false
    ;(async () => {
      try {
        const h = await (await fetch(`${BASE}/api/health`)).json()
        if (cancelled) return
        setAuthRequired(Boolean(h.authRequired))
        if (!h.authRequired) setAuthed(true)
        else if (authToken) setAuthed(true)
      } catch {
        if (!cancelled) { setAuthRequired(false); setAuthed(true) }
      }
    })()
    return () => { cancelled = true }
  }, [live])

  useEffect(() => {
    onUnauthorized = () => { setAuthed(false); setAuthError('Session expired — sign in again') }
    return () => { onUnauthorized = null }
  }, [])

  // pending-run counts for the purge control
  useEffect(() => {
    if (!live || !authed) return
    let cancelled = false
    getJson<{ count: number; byName: Record<string, number> }>('/api/pending')
      .then(r => { if (!cancelled) setPending({ count: r.count, byName: r.byName }) })
      .catch(() => { /* older API without /api/pending: leave at zero */ })
    return () => { cancelled = true }
  }, [live, authed, nonce])

  // pause state lives in its own endpoint (the UI writes to it)
  useEffect(() => {
    if (!live || !authed) return
    let cancelled = false
    getJson<{ available: boolean; pauses: PauseRow[] }>('/api/pauses')
      .then(r => { if (!cancelled) { setPauses(r.pauses); setPausesAvailable(r.available) } })
      .catch(() => { if (!cancelled) setPausesAvailable(false) })
    return () => { cancelled = true }
  }, [live, authed, nonce])

  // first load: ask the API for its data range, then anchor the range to it
  useEffect(() => {
    if (!live || !authed) return
    let cancelled = false
    ;(async () => {
      try {
        const p = await getJson<LivePayload>(`/api/bootstrap?limit=${PAGE_SIZE}`)
        if (cancelled) return
        setPayload(p)
        if (!rangeInitialised.current && p.range?.max) {
          const max = new Date(p.range.max)
          const start = new Date(max.getTime() - 29 * 86_400_000)
          rangeInitialised.current = true
          setFrom(start); setTo(max); setPresetId('30d')
        }
        // The initial selection may be the mock hero; pick a real row once live.
        if ((!selectedId || !p.workflows.some(w => w.id === selectedId)) && p.workflows.length) {
          setSelectedId(p.workflows[0].id)
        }
      } catch (e) {
        if (!cancelled) setError(String(e))
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, authed])

  // range / filter changes
  const firstRange = useRef(true)
  useEffect(() => {
    if (!live || !authed) return
    if (firstRange.current && !rangeInitialised.current) { firstRange.current = false; return }
    firstRange.current = false
    let cancelled = false
    const t = setTimeout(async () => {
      setLoading(true); setError(undefined)
      try {
        const qs = new URLSearchParams({
          from: from.toISOString(),
          to: new Date(to.getTime() + (23 * 3600 + 59 * 60) * 1000).toISOString(),
          limit: String(PAGE_SIZE),
          offset: String(offset),
        })
        if (statusFilter !== 'all') qs.set('status', statusFilter)
        if (name.trim()) qs.set('name', name.trim())
        if (priorityFilter !== 'all') qs.set('priority', priorityFilter)
        const p = await getJson<LivePayload>(`/api/bootstrap?${qs}`)
        if (!cancelled) setPayload(p)
      } catch (e) {
        if (!cancelled) setError(String(e))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 250)
    return () => { cancelled = true; clearTimeout(t) }
  }, [live, authed, from, to, statusFilter, name, priorityFilter, offset, nonce])

  // a new range / filter invalidates the page offset
  useEffect(() => { setOffset(0) }, [from, to, statusFilter, name, priorityFilter])

  // detail + trace on selection
  useEffect(() => {
    if (!live || !authed || !selectedId) return
    // Don't fetch a detail for an id that is neither on this page nor deep-linked
    // (the mock selection survives one render when the same-origin API is found).
    const known = payload?.workflows.some(w => w.id === selectedId) || initialId === selectedId
    if (!known) return
    let cancelled = false
    ;(async () => {
      try {
        if (!details[selectedId]) {
          const d = await getJson<DetailPayload>(`/api/workflows/${selectedId}`)
          if (!cancelled) setDetails(prev => ({ ...prev, [selectedId]: d }))
        }
        const wf = details[selectedId]?.workflow ?? payload?.workflows.find(w => w.id === selectedId)
        const traceId = wf?.traceId
        if (traceId && !traces[traceId]) {
          const t = await getJson<{ workflows: WorkflowInstance[] }>(`/api/trace/${traceId}`)
          if (!cancelled) setTraces(prev => ({ ...prev, [traceId]: t.workflows }))
        }
      } catch {
        /* a missing detail should not blank the page */
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, authed, selectedId, payload])

  useEffect(() => {
    if (!live || !authed || !autoRefresh) return
    const t = setInterval(() => setNonce(n => n + 1), 15_000)
    return () => clearInterval(t)
  }, [live, authed, autoRefresh])

  // Stamp "last updated" for both modes: payload changes in live mode, nonce/range
  // in mock mode (it stayed blank there before).
  useEffect(() => { setLastUpdated(new Date()) }, [payload, nonce, from, to])

  const ds: Dataset = payload
    ? { workflows: payload.workflows, steps: payload.steps, logs: payload.logs }
    : mockDs

  const matchesPriority = (w: WorkflowInstance) => {
    const p = w.priority ?? 5
    return priorityFilter === 'all' ? true
      : priorityFilter === 'high' ? p >= 10
        : priorityFilter === 'low' ? p <= 0
          : p > 0 && p < 10
  }

  // Everything matching the range + filters, before paging: the aggregates and
  // the total must describe the result set, not the page.
  const mockFiltered = (() => {
    let xs = mockDs.workflows.filter(w => {
      const t = new Date(w.createdAt).getTime()
      return t >= from.getTime() && t <= to.getTime() + 86_400_000
    })
    if (name.trim()) {
      const q = name.trim().toLowerCase()
      xs = xs.filter(w => w.name.toLowerCase().includes(q) || (w.customId ?? '').toLowerCase().includes(q))
    }
    if (statusFilter !== 'all') xs = xs.filter(w => w.status === statusFilter)
    return xs.filter(matchesPriority)
  })()

  const workflows = live
    ? (payload?.workflows ?? [])
    : mockFiltered.slice(offset, offset + PAGE_SIZE)

  const selected = details[selectedId]?.workflow ?? ds.workflows.find(w => w.id === selectedId)
  const traceId = selected?.traceId
  // Live mode fetches the trace; mock mode derives it from the dataset. Without the
  // fallback the "Related workflows" panel silently disappears in mock mode.
  const related = traceId
    ? (traces[traceId] ?? mockDs.workflows.filter(w => w.traceId === traceId)).filter(w => w.id !== selected?.id)
    : []

  const stepsOf = (id: string) => details[id]?.steps ?? ds.steps.filter(s => s.workflowId === id).sort((a, b) => a.orderIndex - b.orderIndex)
  const logsOf = (id: string) => details[id]?.logs ?? ds.logs.filter(l => l.workflowId === id)

  const value: ConsoleState = {
    mode: live ? 'live' : 'mock',
    ds,
    loading,
    error,
    from, to, preset,
    setPreset: (id, days) => {
      const end = live && payload?.range?.max ? new Date(payload.range.max) : new Date()
      const start = new Date(end); start.setDate(start.getDate() - (days - 1))
      setFrom(start); setTo(end); setPresetId(id)
    },
    setRange: (f, t) => { setFrom(new Date(f)); setTo(new Date(t)); setPresetId('custom') },
    workflows,
    stats: payload?.stats ?? computeStats(mockDs, from, to),
    activity: payload?.activity ?? activitySeries(mockDs, from, to),
    buckets: live && payload?.durationBuckets ? payload.durationBuckets : durationBuckets(mockDs),
    types: live && payload?.types ? payload.types : computeTypes(mockFiltered),
    total: live ? (payload?.total ?? workflows.length) : mockFiltered.length,
    offset, setOffset,
    selectedId,
    select: setSelectedId,
    selected,
    steps: selected ? stepsOf(selected.id) : [],
    related,
    logsOf, stepsOf,
    name, setName, statusFilter, setStatus,
    priorityFilter, setPriority,
    workflowNames: live && payload?.workflowNames
      ? payload.workflowNames
      : [...new Set(ds.workflows.map(w => w.name))].sort(),
    refresh: () => setNonce(n => n + 1),
    autoRefresh, setAutoRefresh,
    lastUpdated,
    authRequired,
    authed,
    authError,
    login: async (password: string) => {
      setAuthError(undefined)
      try {
        const r = await fetch(`${BASE}/api/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password }),
        })
        if (!r.ok) { setAuthError('Incorrect password'); return false }
        const { token } = await r.json()
        if (token) setToken(token)
        setAuthed(true)
        return true
      } catch (e) {
        setAuthError(String(e))
        return false
      }
    },
    pauses,
    pausesAvailable,
    pauseName: async (name: string, mode: PauseMode) => {
      const r = await sendJson<{ pauses: PauseRow[] }>('/api/pauses', 'POST', { name, mode })
      setPauses(r.pauses)
    },
    resumeName: async (name: string) => {
      const r = await sendJson<{ pauses: PauseRow[] }>(`/api/pauses/${encodeURIComponent(name)}`, 'DELETE')
      setPauses(r.pauses)
    },
    pausedMode: (name: string) => pauses.find(p => p.name === name)?.mode,
    pending,
    purgePending: async (name?: string) => {
      const r = await sendJson<{ deletedCount: number; count: number; byName: Record<string, number> }>(
        '/api/pending/purge', 'POST', name ? { name } : {},
      )
      setPending({ count: r.count, byName: r.byName })
      setNonce(n => n + 1)
      return r.deletedCount
    },
    logout: async () => {
      try {
        await fetch(`${BASE}/api/logout`, {
          method: 'POST',
          headers: authToken ? { authorization: `Bearer ${authToken}` } : undefined,
        })
      } catch { /* best effort */ }
      setToken(null)
      setAuthed(false)
      setAuthError(undefined)
    },
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useConsole(): ConsoleState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useConsole outside provider')
  return v
}
