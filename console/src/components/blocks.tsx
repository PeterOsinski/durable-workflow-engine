import { Fragment, useEffect, useMemo, useState } from 'react'
import { cn } from '../lib/cn'
import { durationOf, priorityLabel, type StepInstance, type WorkflowInstance, type WorkflowLogEntry, type WorkflowStatus } from '../lib/types'
import { fmtDate, fmtDateShort, formatDuration } from '../lib/format'
import { Button, Empty, Input, PriorityBadge, StatusBadge, Surface } from '../ui/kit'

const PRESETS = [
  { id: '24h', label: '24h', days: 1 },
  { id: '7d', label: '7d', days: 7 },
  { id: '30d', label: '30d', days: 30 },
  { id: '90d', label: '90d', days: 90 },
] as const

export function DateRange({
  from, to, onApply, activePreset, onPreset,
}: {
  from: string; to: string; activePreset?: string
  onApply: (from: string, to: string) => void
  onPreset?: (id: string, days: number) => void
}) {
  const [f, setF] = useState(from)
  const [t, setT] = useState(to)

  // Live mode anchors the range to the database's own data window after the first
  // fetch, so the inputs must follow the props rather than only seed from them.
  useEffect(() => { setF(from) }, [from])
  useEffect(() => { setT(to) }, [to])

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex items-center gap-1 rounded-[var(--c-radius-sm)] border border-[var(--c-border)] bg-[var(--c-surface-2)] p-0.5">
        {PRESETS.map(p => (
          <button
            key={p.id}
            onClick={() => onPreset?.(p.id, p.days)}
            className={cn(
              'h-6 px-2 text-[11px] font-medium transition-colors',
              activePreset === p.id
                ? 'bg-[var(--c-surface)] text-[var(--c-text)] shadow-sm'
                : 'text-[var(--c-muted)] hover:text-[var(--c-text)]',
            )}
            style={{ borderRadius: 'calc(var(--c-radius-sm) - 2px)' }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <Input type="date" value={f} onChange={e => setF(e.target.value)} className="h-7 w-[128px] text-[11px]" />
      <span className="text-[11px] faint">→</span>
      <Input type="date" value={t} onChange={e => setT(e.target.value)} className="h-7 w-[128px] text-[11px]" />
      <Button size="sm" onClick={() => onApply(f, t)}>Apply</Button>
    </div>
  )
}

export function StatusLegend({ counts }: { counts: { status: string; count: number; color: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5">
      {counts.map(c => (
        <span key={c.status} className="flex items-center gap-1.5 text-[11px] muted capitalize">
          <span className="dot" style={{ background: c.color }} />
          {c.status}
          <span className="num font-semibold text-[var(--c-text)]">{c.count}</span>
        </span>
      ))}
    </div>
  )
}

// ── workflow table ────────────────────────────────────────────────────────────

type SortKey = 'createdAt' | 'status' | 'name' | 'duration' | 'priority'

export function WorkflowTable({
  rows, selectedId, onSelect, pageSize = 8, dense = false, showTrace = true, className,
}: {
  rows: WorkflowInstance[]
  selectedId?: string
  onSelect?: (id: string) => void
  pageSize?: number
  dense?: boolean
  showTrace?: boolean
  className?: string
}) {
  const [page, setPage] = useState(0)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'createdAt', dir: 'desc' })

  const sorted = useMemo(() => {
    const val = (w: WorkflowInstance): string | number => {
      switch (sort.key) {
        case 'status': return w.status
        case 'name': return w.name
        case 'priority': return w.priority ?? 5
        case 'duration': return durationOf(w) ?? -1
        default: return new Date(w.createdAt).getTime()
      }
    }
    return [...rows].sort((a, b) => {
      const av = val(a), bv = val(b)
      const cmp = av < bv ? -1 : av > bv ? 1 : 0
      return sort.dir === 'asc' ? cmp : -cmp
    })
  }, [rows, sort])

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const safePage = Math.min(page, totalPages - 1)
  const view = sorted.slice(safePage * pageSize, safePage * pageSize + pageSize)

  const th = (key: SortKey, label: string, cls?: string) => (
    <th className={cn('select-none px-3 py-1.5 text-left font-medium', cls)}>
      <button
        className="inline-flex items-center gap-1 hover:text-[var(--c-text)]"
        onClick={() => setSort(s => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}
      >
        {label}
        {sort.key === key && <span className="text-[9px] faint">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
      </button>
    </th>
  )

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 z-10 bg-[var(--c-surface)] text-[10.5px] uppercase tracking-[0.04em] muted">
            <tr className="border-b hairline">
              {th('status', 'Status', 'w-[104px]')}
              {th('name', 'Workflow')}
              {th('priority', 'Prio', 'w-[72px]')}
              {th('createdAt', 'Created', 'w-[124px]')}
              {th('duration', 'Duration', 'w-[92px] text-right [&>button]:w-full [&>button]:justify-end')}
              {showTrace && <th className="px-3 py-1.5 text-left font-medium w-[104px]">Trace</th>}
            </tr>
          </thead>
          <tbody>
            {view.map(w => {
              const dur = durationOf(w)
              return (
                <tr
                  key={w.id}
                  onClick={() => onSelect?.(w.id)}
                  className={cn(
                    'border-b hairline last:border-0 transition-colors',
                    onSelect && 'cursor-pointer',
                    selectedId === w.id
                      ? 'bg-[var(--c-accent-soft)]'
                      : 'hover:bg-[var(--c-surface-2)]',
                  )}
                >
                  <td className={cn('px-3', dense ? 'py-1' : 'py-1.5')}><StatusBadge status={w.status} /></td>
                  <td className={cn('px-3', dense ? 'py-1' : 'py-1.5')}>
                    <div className="truncate font-medium">{w.name}</div>
                    <div className="mono text-[10px] faint">{w.customId ?? w.id}</div>
                  </td>
                  <td className={cn('px-3', dense ? 'py-1' : 'py-1.5')}><PriorityBadge priority={w.priority} /></td>
                  <td className={cn('num px-3 text-[11.5px] muted', dense ? 'py-1' : 'py-1.5')}>{fmtDateShort(w.createdAt)}</td>
                  <td className={cn('num px-3 text-right', dense ? 'py-1' : 'py-1.5', dur === null && 'faint')}>
                    {formatDuration(dur)}
                  </td>
                  {showTrace && (
                    <td className={cn('px-3', dense ? 'py-1' : 'py-1.5')}>
                      {w.traceId ? <span className="mono text-[10px] text-[var(--c-info)]">{w.traceId.slice(0, 12)}…</span> : <span className="faint">—</span>}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
        {view.length === 0 && <Empty title="No workflows match" hint="Adjust the filters or the date range." />}
      </div>
      <footer className="flex items-center justify-between border-t hairline px-3 py-1.5 text-[11px] muted">
        <span className="num">
          {sorted.length === 0 ? 0 : safePage * pageSize + 1}–{Math.min(sorted.length, (safePage + 1) * pageSize)} of {sorted.length}
        </span>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>Prev</Button>
          <span className="num px-1">{safePage + 1}/{totalPages}</span>
          <Button size="sm" variant="ghost" disabled={safePage >= totalPages - 1} onClick={() => setPage(safePage + 1)}>Next</Button>
        </div>
      </footer>
    </div>
  )
}

// ── detail pieces ─────────────────────────────────────────────────────────────

export function DetailHeader({ wf, right }: { wf: WorkflowInstance; right?: React.ReactNode }) {
  return (
    <div className="surface px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{wf.name}</h1>
            <StatusBadge status={wf.status} />
            <PriorityBadge priority={wf.priority} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] muted">
            <span className="mono">{wf.id}</span>
            {wf.customId && <span>custom: <span className="mono">{wf.customId}</span></span>}
            {wf.traceId && <span>trace: <span className="mono text-[var(--c-info)]">{wf.traceId}</span></span>}
            <span>created {fmtDate(wf.createdAt)}</span>
            {wf.startedAt && <span>started {fmtDate(wf.startedAt)}</span>}
            {wf.finishedAt && <span>finished {fmtDate(wf.finishedAt)}</span>}
            <span>retries <b className="num">{wf.retryCount}</b></span>
          </div>
          {wf.statusMessages && (
            <div className="mt-2 flex items-start gap-1.5 border-l-2 pl-2 text-[11.5px]" style={{ borderColor: `var(--c-${wf.status === 'failed' ? 'danger' : 'warn'})` }}>
              <span className="muted">{wf.statusMessages}</span>
            </div>
          )}
        </div>
        {right && <div className="flex shrink-0 items-center gap-1.5">{right}</div>}
      </div>
    </div>
  )
}

export function StepsList({ steps, dense = false }: { steps: StepInstance[]; dense?: boolean }) {
  const maxDur = Math.max(...steps.map(s => {
    if (!s.startedAt) return 1
    const end = s.finishedAt ? new Date(s.finishedAt).getTime() : Date.now()
    return end - new Date(s.startedAt).getTime()
  }), 1)
  return (
    <ol className="divide-y hairline">
      {steps.map((s, i) => {
        const dur = s.startedAt ? (s.finishedAt ? new Date(s.finishedAt).getTime() : Date.now()) - new Date(s.startedAt).getTime() : null
        const width = dur ? Math.max(3, (dur / maxDur) * 100) : 0
        return (
          <li key={s.id} className={cn('flex items-center gap-3 px-4', dense ? 'py-1.5' : 'py-2')}>
            <span className="mono w-4 text-[10px] faint">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-[12.5px] font-medium">{s.stepName}</span>
                <StatusBadge status={s.status} dot={false} className="scale-90" />
                {s.retryCount > 0 && <span className="tone tone-warn">retry ×{s.retryCount}</span>}
              </div>
              <div className="mt-1 h-1 w-full overflow-hidden bg-[var(--c-surface-3)]" style={{ borderRadius: 999 }}>
                <div
                  className="h-full"
                  style={{
                    width: `${width}%`,
                    background: s.status === 'failed' ? 'var(--c-danger)' : s.status === 'running' ? 'var(--c-info)' : s.status === 'waiting' ? 'var(--c-warn)' : 'var(--c-ok)',
                    borderRadius: 999,
                  }}
                />
              </div>
            </div>
            <span className="num w-16 text-right text-[11.5px] muted">{formatDuration(dur)}</span>
            <span className="num w-[70px] text-right text-[10.5px] faint">{s.startedAt ? fmtDateShort(s.startedAt).split(', ')[1] : '—'}</span>
          </li>
        )
      })}
    </ol>
  )
}

export function TraceWaterfall({
  groups, height = 260,
}: {
  groups: { workflow: WorkflowInstance; steps: StepInstance[] }[]
  height?: number
}) {
  const allSteps = groups.flatMap(g => g.steps)
  const start = Math.min(...allSteps.filter(s => s.startedAt).map(s => new Date(s.startedAt!).getTime()))
  const end = Math.max(...allSteps.map(s => s.finishedAt ? new Date(s.finishedAt).getTime() : Date.now()))
  const span = Math.max(end - start, 1)
  const colors: Record<string, string> = {
    completed: 'var(--c-ok)', running: 'var(--c-info)', waiting: 'var(--c-warn)',
    failed: 'var(--c-danger)', pending: 'var(--c-faint)', retry: 'var(--c-warn)', aborted: 'var(--c-faint)',
  }
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  return (
    <div className="overflow-hidden">
      <div className="flex items-center justify-between px-4 pb-1 text-[10px] faint num">
        {ticks.map(t => <span key={t}>{formatDuration(span * t)}</span>)}
      </div>
      <div className="relative px-4">
        <div className="absolute inset-x-4 top-0 bottom-0 flex justify-between">
          {ticks.map(t => <span key={t} className="w-px bg-[var(--c-chart-grid)]" />)}
        </div>
        <div className="relative" style={{ minHeight: height / 2 }}>
          {groups.map(g => (
            <div key={g.workflow.id} className="mb-2">
              <div className="mb-1 flex items-center gap-2">
                <span className="truncate text-[11.5px] font-semibold">{g.workflow.name}</span>
                <StatusBadge status={g.workflow.status} dot={false} className="scale-90 origin-left" />
                <span className="mono text-[10px] faint">
                  {g.workflow.startedAt ? formatDuration((g.workflow.finishedAt ? new Date(g.workflow.finishedAt).getTime() : end) - new Date(g.workflow.startedAt).getTime()) : '—'}
                </span>
              </div>
              <div className="space-y-0.5">
                {g.steps.map(s => {
                  if (!s.startedAt) return null
                  const s0 = new Date(s.startedAt).getTime()
                  const s1 = s.finishedAt ? new Date(s.finishedAt).getTime() : end
                  const left = ((s0 - start) / span) * 100
                  const width = Math.max(0.6, ((s1 - s0) / span) * 100)
                  return (
                    <div key={s.id} className="group flex items-center gap-2">
                      <span className="w-[112px] shrink-0 truncate text-[10.5px] muted">{s.stepName}</span>
                      <div className="relative h-4 flex-1">
                        <div
                          className="absolute top-1 h-2"
                          title={`${s.stepName} · ${formatDuration(s1 - s0)}`}
                          style={{
                            left: `${left}%`, width: `${width}%`, background: colors[s.status] ?? 'var(--c-faint)',
                            borderRadius: 2, opacity: s.status === 'completed' ? 0.9 : 1,
                          }}
                        />
                      </div>
                      <span className="num w-14 shrink-0 text-right text-[10px] faint">{formatDuration(s1 - s0)}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t hairline px-4 py-2 text-[10.5px] muted">
        <span className="font-medium text-[var(--c-text)]">Total span</span>
        <span className="num">{formatDuration(span)}</span>
        <span className="faint">·</span>
        {Object.entries(colors).slice(0, 4).map(([k, v]) => (
          <span key={k} className="flex items-center gap-1 capitalize"><span className="dot" style={{ background: v }} />{k}</span>
        ))}
      </div>
    </div>
  )
}

export function LogList({ logs, maxHeight = 260 }: { logs: WorkflowLogEntry[]; maxHeight?: number }) {
  const [open, setOpen] = useState<string | null>(null)
  if (logs.length === 0) {
    return (
      <div className="px-4 py-4 text-[11.5px] muted">
        No log rows for this workflow.
        <span className="ml-1 faint">The engine writes these only when a WorkflowLogWriter is configured.</span>
      </div>
    )
  }
  const levelColor: Record<string, string> = {
    error: 'var(--c-danger)', warn: 'var(--c-warn)', info: 'var(--c-info)', debug: 'var(--c-faint)',
  }
  return (
    <div className="overflow-auto scroll-thin" style={{ maxHeight }}>
      <table className="w-full border-collapse text-[11.5px]">
        <thead className="sticky top-0 bg-[var(--c-surface)] text-[10px] uppercase tracking-wide muted">
          <tr className="border-b hairline">
            <th className="w-[86px] px-3 py-1.5 text-left font-medium">Time</th>
            <th className="w-[58px] px-2 py-1.5 text-left font-medium">Level</th>
            <th className="w-[128px] px-2 py-1.5 text-left font-medium">Step</th>
            <th className="px-2 py-1.5 text-left font-medium">Message</th>
            <th className="w-[26px]" />
          </tr>
        </thead>
        <tbody>
          {logs.map(l => (
            <Fragment key={l.id}>
              <tr className="border-b hairline align-top hover:bg-[var(--c-surface-2)]">
                <td className="num px-3 py-1 text-[10.5px] muted">{new Date(l.timestamp).toLocaleTimeString()}</td>
                <td className="px-2 py-1">
                  <span className="text-[10px] font-semibold uppercase" style={{ color: levelColor[l.level] }}>{l.level}</span>
                </td>
                <td className="truncate px-2 py-1 text-[10.5px] muted">{l.stepName ?? '—'}</td>
                <td className="px-2 py-1">
                  <span className="text-[11.5px]">{l.message}</span>
                  {l.event && <span className="mono ml-1.5 text-[10px] faint">{l.event}</span>}
                </td>
                <td className="px-1 py-1">
                  {l.data && (
                    <button className="text-[10px] faint hover:text-[var(--c-text)]" onClick={() => setOpen(open === l.id ? null : l.id)}>
                      {open === l.id ? '−' : '+'}
                    </button>
                  )}
                </td>
              </tr>
              {open === l.id && l.data && (
                <tr className="border-b hairline bg-[var(--c-surface-2)]">
                  <td colSpan={5} className="px-3 py-1.5">
                    <pre className="mono overflow-x-auto text-[10.5px] muted">{JSON.stringify(l.data, null, 2)}</pre>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function RelatedWorkflows({
  rows, currentId, onSelect,
}: { rows: WorkflowInstance[]; currentId: string; onSelect?: (id: string) => void }) {
  return (
    <div className="overflow-auto scroll-thin">
      <table className="w-full border-collapse text-[11.5px]">
        <thead className="text-[10px] uppercase tracking-wide muted">
          <tr className="border-b hairline">
            <th className="px-3 py-1.5 text-left font-medium">Name</th>
            <th className="w-[96px] px-2 py-1.5 text-left font-medium">Status</th>
            <th className="w-[92px] px-2 py-1.5 text-right font-medium">Duration</th>
            <th className="w-[86px] px-2 py-1.5 text-left font-medium">Started</th>
            <th className="w-[132px] px-2 py-1.5 text-left font-medium">ID</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(w => (
            <tr
              key={w.id}
              onClick={() => w.id !== currentId && onSelect?.(w.id)}
              className={cn(
                'border-b hairline last:border-0',
                w.id === currentId ? 'bg-[var(--c-surface-2)]' : 'cursor-pointer hover:bg-[var(--c-surface-2)]',
              )}
            >
              <td className="px-3 py-1.5">
                <span className="font-medium">{w.name}</span>
                {w.id === currentId && <span className="ml-1.5 text-[10px] faint">(this)</span>}
              </td>
              <td className="px-2 py-1.5"><StatusBadge status={w.status} /></td>
              <td className="num px-2 py-1.5 text-right muted">{formatDuration(durationOf(w))}</td>
              <td className="num px-2 py-1.5 text-[10.5px] muted">{w.startedAt ? new Date(w.startedAt).toLocaleTimeString() : '—'}</td>
              <td className="mono px-2 py-1.5 text-[10px] faint">{w.id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function StatusStrip({ workflows }: { workflows: WorkflowInstance[] }) {
  const byStatus = workflows.reduce<Record<string, number>>((acc, w) => {
    acc[w.status] = (acc[w.status] ?? 0) + 1
    return acc
  }, {})
  const order: WorkflowStatus[] = ['running', 'waiting', 'retry', 'pending', 'completed', 'failed', 'aborted']
  return (
    <Surface className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[11px]">
      {order.filter(s => byStatus[s]).map(s => (
        <span key={s} className="flex items-center gap-1.5">
          <StatusBadge status={s} dot />
          <span className="num font-semibold">{byStatus[s]}</span>
        </span>
      ))}
      <span className="ml-auto muted">{workflows.length} total · {priorityLabel(10)} priority mix included</span>
    </Surface>
  )
}
