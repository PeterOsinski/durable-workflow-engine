import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import {
  activitySeries, buildDataset, durationBuckets, HERO_WORKFLOW_ID,
} from './mock'
import { durationOf, type ActivityPoint, type Dataset, type StepInstance, type WorkflowInstance } from './types'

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
    return t >= from.getTime() && t <= to.getTime()
  })
  const byStatus: Record<string, number> = {}
  for (const w of inRange) byStatus[w.status] = (byStatus[w.status] ?? 0) + 1

  const durations = inRange.map(durationOf).filter((d): d is number => d !== null).sort((a, b) => a - b)
  const avg = durations.length ? durations.reduce((s, d) => s + d, 0) / durations.length : 0
  const p95 = durations.length ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] : 0
  const finished = (byStatus.completed ?? 0) + (byStatus.failed ?? 0)

  const span = to.getTime() - from.getTime()
  const prevFrom = new Date(from.getTime() - span)
  const prevTotal = ds.workflows.filter(w => {
    const t = new Date(w.createdAt).getTime()
    return t >= prevFrom.getTime() && t < from.getTime()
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

interface ConsoleState {
  ds: Dataset
  from: Date
  to: Date
  preset: string
  setPreset: (id: string, days: number) => void
  setRange: (from: string, to: string) => void
  workflows: WorkflowInstance[]
  stats: Stats
  activity: ActivityPoint[]
  buckets: { label: string; count: number }[]
  selectedId: string
  select: (id: string) => void
  selected?: WorkflowInstance
  steps: StepInstance[]
  related: WorkflowInstance[]
  logsOf: (id: string) => Dataset['logs']
  stepsOf: (id: string) => StepInstance[]
  name: string
  statusFilter: string
  setName: (v: string) => void
  setStatus: (v: string) => void
}

const Ctx = createContext<ConsoleState | null>(null)

const iso = (d: Date) => d.toISOString().slice(0, 10)

export function ConsoleProvider({ children }: { children: ReactNode }) {
  const ds = useMemo(() => buildDataset(), [])
  const today = new Date()
  const [to, setTo] = useState<Date>(today)
  const [from, setFrom] = useState<Date>(() => {
    const d = new Date(today); d.setDate(d.getDate() - 29); return d
  })
  const [preset, setPresetId] = useState('30d')
  const [selectedId, setSelectedId] = useState(HERO_WORKFLOW_ID)
  const [name, setName] = useState('')
  const [statusFilter, setStatus] = useState('all')

  const workflows = useMemo(() => {
    let xs = ds.workflows.filter(w => {
      const t = new Date(w.createdAt).getTime()
      return t >= from.getTime() && t <= to.getTime() + 86_400_000
    })
    if (name.trim()) {
      const q = name.trim().toLowerCase()
      xs = xs.filter(w => w.name.toLowerCase().includes(q) || (w.customId ?? '').toLowerCase().includes(q))
    }
    if (statusFilter !== 'all') xs = xs.filter(w => w.status === statusFilter)
    return xs
  }, [ds.workflows, from, to, name, statusFilter])

  const stepsOf = (id: string) => ds.steps.filter(s => s.workflowId === id).sort((a, b) => a.orderIndex - b.orderIndex)
  const logsOf = (id: string) => ds.logs.filter(l => l.workflowId === id)

  const selected = ds.workflows.find(w => w.id === selectedId)
  const related = selected?.traceId
    ? ds.workflows.filter(w => w.traceId === selected.traceId && w.id !== selected.id)
    : []

  const value: ConsoleState = {
    ds,
    from, to, preset,
    setPreset: (id, days) => {
      const end = new Date()
      const start = new Date(); start.setDate(start.getDate() - (days - 1))
      setFrom(start); setTo(end); setPresetId(id)
    },
    setRange: (f, t) => { setFrom(new Date(f)); setTo(new Date(t)); setPresetId('custom') },
    workflows,
    stats: computeStats(ds, from, to),
    activity: activitySeries(ds, from, to),
    buckets: durationBuckets(ds),
    selectedId,
    select: setSelectedId,
    selected,
    steps: selected ? stepsOf(selected.id) : [],
    related,
    logsOf, stepsOf,
    name, setName, statusFilter, setStatus,
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useConsole(): ConsoleState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useConsole outside provider')
  return v
}

export const todayIso = () => iso(new Date())
