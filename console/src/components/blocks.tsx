import { Fragment, useEffect, useMemo, useState } from 'react'
import { cn } from '../lib/cn'
import { durationOf, priorityLabel, type StepInstance, type WorkflowInstance, type WorkflowLogEntry, type WorkflowStatus } from '../lib/types'
import { fmtClock, fmtCompact, formatDuration } from '../lib/format'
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
    <div className="flex flex-wrap items-center gap-2">
      <div
        className="flex items-center gap-0.5 border border-[var(--c-border)] bg-[var(--c-surface-2)] p-0.5"
        style={{ borderRadius: 'var(--c-radius-sm)' }}
      >
        {PRESETS.map(p => (
          <button
            key={p.id}
            onClick={() => onPreset?.(p.id, p.days)}
            className={cn(
              'h-7 px-2.5 text-[11.5px] font-medium transition-colors',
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
      <Input type="date" value={f} onChange={e => setF(e.target.value)} className="h-8 w-[134px] text-[11.5px]" />
      <span className="text-[11px] faint">→</span>
      <Input type="date" value={t} onChange={e => setT(e.target.value)} className="h-8 w-[134px] text-[11.5px]" />
      <Button size="sm" onClick={() => onApply(f, t)}>Apply</Button>
    </div>
  )
}

export function StatusLegend({ counts }: { counts: { status: string; count: number; color: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {counts.map(c => (
        <span key={c.status} className="flex items-center gap-1.5 text-[11px] capitalize muted">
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
  rows, selectedId, onSelect, pageSize = 8, dense = false, showTrace = true, showPriority = true, className,
}: {
  rows: WorkflowInstance[]
  selectedId?: string
  onSelect?: (id: string) => void
  pageSize?: number
  dense?: boolean
  showTrace?: boolean
  showPriority?: boolean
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
    <th className={cls}>
      <button
        className="inline-flex items-center gap-1 hover:text-[var(--c-text)]"
        onClick={() => setSort(s => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}
      >
        {label}
        <span className="text-[9px] faint">{sort.key === key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
      </button>
    </th>
  )

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        <table className="dtable">
          <colgroup>
            <col style={{ width: 118 }} />
            <col />
            {showPriority && <col style={{ width: 78 }} />}
            <col style={{ width: 124 }} />
            <col style={{ width: 92 }} />
            {showTrace && <col style={{ width: 112 }} />}
          </colgroup>
          <thead>
            <tr>
              {th('status', 'Status')}
              {th('name', 'Workflow')}
              {showPriority && th('priority', 'Priority')}
              {th('createdAt', 'Created')}
              {th('duration', 'Duration', 'text-right [&>button]:justify-end')}
              {showTrace && <th>Trace</th>}
            </tr>
          </thead>
          <tbody>
            {view.map(w => {
              const dur = durationOf(w)
              return (
                <tr
                  key={w.id}
                  data-selected={selectedId === w.id}
                  onClick={() => onSelect?.(w.id)}
                  style={{ cursor: onSelect ? 'pointer' : undefined, height: dense ? 'var(--row-h-tight)' : undefined }}
                >
                  <td><StatusBadge status={w.status} /></td>
                  <td style={{ paddingTop: 5, paddingBottom: 5 }}>
                    <div className="truncate font-medium" title={w.name}>{w.name}</div>
                    <div className="mono truncate text-[10px] faint" title={w.customId ?? w.id}>
                      {w.customId ?? w.id}
                    </div>
                  </td>
                  {showPriority && <td><PriorityBadge priority={w.priority} /></td>}
                  <td className="num text-[11.5px] muted">{fmtCompact(w.createdAt)}</td>
                  <td className={cn('num text-right', dur === null && 'faint')}>{formatDuration(dur)}</td>
                  {showTrace && (
                    <td>
                      {w.traceId
                        ? <span className="mono text-[10px] text-[var(--c-info)]" title={w.traceId}>{w.traceId.slice(0, 12)}…</span>
                        : <span className="faint">—</span>}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
        {view.length === 0 && <Empty title="No workflows match" hint="Adjust the filters or the date range." />}
      </div>
      <footer className="flex items-center justify-between border-t hairline px-3 py-2 text-[11px] muted">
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
  const meta: [string, React.ReactNode][] = [
    ['id', <span className="mono" key="id">{wf.id}</span>],
    ...(wf.customId ? [['custom', <span className="mono" key="c">{wf.customId}</span>] as [string, React.ReactNode]] : []),
    ...(wf.traceId ? [['trace', <span className="mono text-[var(--c-info)]" key="t">{wf.traceId}</span>] as [string, React.ReactNode]] : []),
    ['created', fmtCompact(wf.createdAt)],
    ...(wf.startedAt ? [['started', fmtCompact(wf.startedAt)] as [string, string]] : []),
    ...(wf.finishedAt ? [['finished', fmtCompact(wf.finishedAt)] as [string, string]] : []),
    ['retries', String(wf.retryCount)],
  ]
  return (
    <div className="surface" style={{ padding: 'var(--pad-card)' }}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.01em]">{wf.name}</h1>
            <StatusBadge status={wf.status} />
            <PriorityBadge priority={wf.priority} />
          </div>
          <dl className="flex flex-wrap gap-x-6 gap-y-1.5">
            {meta.map(([k, v]) => (
              <div key={k} className="flex items-baseline gap-1.5">
                <dt className="text-[10.5px] uppercase tracking-[0.06em] faint">{k}</dt>
                <dd className="max-w-[340px] truncate text-[11.5px]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
      </div>
      {wf.statusMessages && (
        <div
          className="mt-3 border-l-2 pl-2.5 text-[11.5px] muted"
          style={{ borderColor: `var(--c-${wf.status === 'failed' ? 'danger' : 'warn'})` }}
        >
          {wf.statusMessages}
        </div>
      )}
    </div>
  )
}

export function StepsList({ steps, dense = false, compact = false }: { steps: StepInstance[]; dense?: boolean; compact?: boolean }) {
  const now = Date.now()
  const durations = steps.map(s => {
    if (!s.startedAt) return 0
    return (s.finishedAt ? new Date(s.finishedAt).getTime() : now) - new Date(s.startedAt).getTime()
  })
  const maxDur = Math.max(...durations, 1)

  return (
    <table className="dtable">
      {compact ? (
        <colgroup>
          <col style={{ width: 38 }} />
          <col />
          <col style={{ width: 110 }} />
          <col style={{ width: 86 }} />
        </colgroup>
      ) : (
        <colgroup>
          <col style={{ width: 34 }} />
          <col style={{ width: 168 }} />
          <col style={{ width: 118 }} />
          <col />
          <col style={{ width: 100 }} />
          <col style={{ width: 78 }} />
        </colgroup>
      )}
      <thead>
        <tr>
          <th className="text-right">#</th>
          <th>Step</th>
          <th>State</th>
          {!compact && <th>Duration</th>}
          <th className="text-right">Elapsed</th>
          {!compact && <th className="text-right">Started</th>}
        </tr>
      </thead>
      <tbody>
        {steps.map((s, i) => (
          <tr key={s.id} style={{ height: dense ? 'var(--row-h-tight)' : undefined }}>
            <td className="num text-right text-[10.5px] faint">{i + 1}</td>
            <td>
              <span className="truncate font-medium" title={s.stepName}>{s.stepName}</span>
              {s.retryCount > 0 && <span className="tone tone-warn ml-2">retry ×{s.retryCount}</span>}
            </td>
            <td><StatusBadge status={s.status} dot={false} /></td>
            {!compact && (
            <td>
              <div className="h-1.5 w-full overflow-hidden bg-[var(--c-surface-3)]" style={{ borderRadius: 999 }}>
                <div
                  className="h-full"
                  style={{
                    width: `${Math.max(2, (durations[i] / maxDur) * 100)}%`,
                    background: s.status === 'failed' ? 'var(--c-danger)'
                      : s.status === 'running' ? 'var(--c-info)'
                        : s.status === 'waiting' ? 'var(--c-warn)' : 'var(--c-ok)',
                    borderRadius: 999,
                  }}
                />
              </div>
            </td>
            )}
            <td className="num text-right">{formatDuration(durations[i] || null)}</td>
            {!compact && <td className="num text-right text-[10.5px] faint">{s.startedAt ? fmtClock(s.startedAt) : '—'}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export function TraceWaterfall({
  groups,
}: {
  groups: { workflow: WorkflowInstance; steps: StepInstance[] }[]
}) {
  const now = Date.now()
  const allSteps = groups.flatMap(g => g.steps).filter(s => s.startedAt)
  if (allSteps.length === 0) {
    return <Empty title="No spans recorded" hint="Steps without start times cannot be placed on the timeline." />
  }
  const start = Math.min(...allSteps.map(s => new Date(s.startedAt!).getTime()))
  const end = Math.max(...allSteps.map(s => (s.finishedAt ? new Date(s.finishedAt).getTime() : now)))
  const span = Math.max(end - start, 1)
  const colors: Record<string, string> = {
    completed: 'var(--c-ok)', running: 'var(--c-info)', waiting: 'var(--c-warn)',
    failed: 'var(--c-danger)', pending: 'var(--c-faint)', retry: 'var(--c-warn)', aborted: 'var(--c-faint)',
  }
  const ticks = [0, 0.25, 0.5, 0.75, 1]

  return (
    <div>
      <div className="flex border-b hairline">
        <div className="shrink-0 border-r hairline px-3 py-1.5 text-[10px] uppercase tracking-[0.06em] faint"
          style={{ width: 176 }}>
          span
        </div>
        <div className="relative flex-1 px-3 py-1.5">
          <div className="flex justify-between text-[10px] faint num">
            {ticks.map(t => <span key={t}>{formatDuration(span * t)}</span>)}
          </div>
        </div>
        <div className="w-[76px] shrink-0 border-l hairline px-3 py-1.5 text-right text-[10px] uppercase tracking-[0.06em] faint">
          dur
        </div>
      </div>

      {groups.map(g => (
        <div key={g.workflow.id} className="border-b hairline last:border-b-0">
          <div className="flex items-center gap-2 bg-[var(--c-surface-2)] px-3 py-1.5">
            <span className="truncate text-[12px] font-semibold">{g.workflow.name}</span>
            <StatusBadge status={g.workflow.status} dot={false} />
            <span className="num ml-auto text-[10.5px] faint">
              {g.workflow.startedAt
                ? formatDuration((g.workflow.finishedAt ? new Date(g.workflow.finishedAt).getTime() : now) - new Date(g.workflow.startedAt).getTime())
                : '—'}
            </span>
          </div>
          {g.steps.filter(s => s.startedAt).map(s => {
            const s0 = new Date(s.startedAt!).getTime()
            const s1 = s.finishedAt ? new Date(s.finishedAt).getTime() : now
            const left = ((s0 - start) / span) * 100
            const width = Math.max(0.5, ((s1 - s0) / span) * 100)
            return (
              <div key={s.id} className="flex items-stretch border-t hairline">
                <div className="flex shrink-0 items-center px-3" style={{ width: 176 }}>
                  <span className="truncate text-[11.5px] muted" title={s.stepName}>{s.stepName}</span>
                </div>
                <div className="relative flex-1 px-3" style={{ minHeight: 26 }}>
                  <div
                    className="absolute top-1/2 h-2.5 -translate-y-1/2"
                    title={`${s.stepName} · ${formatDuration(s1 - s0)}`}
                    style={{ left: `calc(${left}% + 12px)`, width: `calc(${width}% - 4px)`, background: colors[s.status] ?? 'var(--c-faint)', borderRadius: 2 }}
                  />
                </div>
                <div className="num flex w-[76px] shrink-0 items-center justify-end border-l hairline px-3 text-[10.5px] faint">
                  {formatDuration(s1 - s0)}
                </div>
              </div>
            )
          })}
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2.5 text-[11px] muted">
        <span className="font-medium text-[var(--c-text)]">Total span</span>
        <span className="num">{formatDuration(span)}</span>
        <span className="faint">·</span>
        {(['completed', 'running', 'waiting', 'failed'] as const).map(k => (
          <span key={k} className="flex items-center gap-1.5 capitalize"><span className="dot" style={{ background: colors[k] }} />{k}</span>
        ))}
      </div>
    </div>
  )
}

export function LogList({
  logs, maxHeight = 300, compact = false, toolbar = false,
}: { logs: WorkflowLogEntry[]; maxHeight?: number; compact?: boolean; toolbar?: boolean }) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const withData = logs.filter(l => l.data)
  const allOpen = withData.length > 0 && withData.every(l => open.has(l.id))

  if (logs.length === 0) {
    return (
      <div className="px-4 py-5 text-[11.5px] muted">
        No log rows for this workflow.
        <span className="ml-1 faint">The engine writes these only when a WorkflowLogWriter is configured.</span>
      </div>
    )
  }
  const levelColor: Record<string, string> = {
    error: 'var(--c-danger)', warn: 'var(--c-warn)', info: 'var(--c-info)', debug: 'var(--c-faint)',
  }
  return (
    <div>
      {toolbar && (
        <div className="flex items-center justify-between border-b hairline px-3 py-1.5">
          <span className="num text-[11px] muted">{logs.length} entries{withData.length ? ` · ${withData.length} with data` : ''}</span>
          {withData.length > 0 && (
            <button
              className="text-[11px] text-[var(--c-accent)] hover:underline"
              onClick={() => setOpen(allOpen ? new Set() : new Set(withData.map(l => l.id)))}
            >
              {allOpen ? 'Collapse all data' : 'Expand all data'}
            </button>
          )}
        </div>
      )}
      <div className="overflow-auto scroll-thin" style={{ maxHeight }}>
      <table className="dtable">
        <colgroup>
          <col style={{ width: 84 }} />
          <col style={{ width: 66 }} />
          <col style={{ width: 150 }} />
          <col />
          <col style={{ width: 34 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Time</th>
            <th>Level</th>
            <th>Step</th>
            <th>Message</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {logs.map(l => (
            <Fragment key={l.id}>
              <tr style={{ height: 'var(--row-h-tight)' }}>
                <td className="mono text-[10.5px] muted">{fmtClock(l.timestamp)}</td>
                <td>
                  <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase" style={{ color: levelColor[l.level] }}>
                    <span className="dot" />{l.level}
                  </span>
                </td>
                <td className="truncate text-[11px] muted" title={l.stepName ?? 'workflow-level event'}>
                  {l.stepName ?? <span className="faint italic">system</span>}
                </td>
                <td
                  className="wrap"
                  style={compact
                    ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
                    : { whiteSpace: 'normal', lineHeight: 1.35, paddingTop: 4, paddingBottom: 4 }}
                >
                  <span title={l.message}>{l.message}</span>
                  {l.event && <span className="mono ml-2 text-[10px] faint">{l.event}</span>}
                </td>
                <td className="text-right">
                  {l.data && (
                    <button
                      className="text-[11px] faint hover:text-[var(--c-text)]"
                      onClick={() => setOpen(prev => {
                        const next = new Set(prev)
                        next.has(l.id) ? next.delete(l.id) : next.add(l.id)
                        return next
                      })}
                      title={open.has(l.id) ? 'hide data' : 'show data'}
                    >
                      {open.has(l.id) ? '−' : '+'}
                    </button>
                  )}
                </td>
              </tr>
              {open.has(l.id) && l.data && (
                <tr>
                  <td colSpan={5} className="wrap" style={{ background: 'var(--c-surface-2)', padding: '8px 12px' }}>
                    <pre className="mono overflow-x-auto text-[10.5px] muted">{JSON.stringify(l.data, null, 2)}</pre>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  )
}

export function RelatedWorkflows({
  rows, currentId, onSelect,
}: { rows: WorkflowInstance[]; currentId: string; onSelect?: (id: string) => void }) {
  return (
    <div className="overflow-auto scroll-thin">
      <table className="dtable">
        <colgroup>
          <col />
          <col style={{ width: 118 }} />
          <col style={{ width: 88 }} />
          <col style={{ width: 78 }} />
          <col style={{ width: 140 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Name</th>
            <th>Status</th>
            <th className="text-right">Duration</th>
            <th className="text-right">Started</th>
            <th>ID</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(w => (
            <tr
              key={w.id}
              data-selected={w.id === currentId}
              onClick={() => w.id !== currentId && onSelect?.(w.id)}
              style={{ cursor: w.id === currentId ? 'default' : 'pointer' }}
            >
              <td>
                <div className="flex items-baseline gap-1.5">
                  <span className="truncate font-medium" title={w.name}>{w.name}</span>
                  {w.id === currentId && <span className="text-[10px] faint">(this)</span>}
                </div>
              </td>
              <td><StatusBadge status={w.status} /></td>
              <td className="num text-right muted">{formatDuration(durationOf(w))}</td>
              <td className="num text-right text-[10.5px] faint">{w.startedAt ? fmtClock(w.startedAt) : '—'}</td>
              <td className="mono text-[10px] faint">{w.id.slice(0, 8)}</td>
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
    <Surface className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-3.5 py-2 text-[11px]">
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


/** Shallow key diff between two data snapshots. */
export function diffData(input: Record<string, unknown> = {}, output: Record<string, unknown> = {}) {
  const added = Object.keys(output).filter(k => !(k in input))
  const removed = Object.keys(input).filter(k => !(k in output))
  const changed = Object.keys(output).filter(k => k in input && JSON.stringify(input[k]) !== JSON.stringify(output[k]))
  return { added, changed, removed }
}

const preview = (v: unknown): string => {
  if (v === undefined) return '—'
  const j = JSON.stringify(v)
  return j.length > 110 ? `${j.slice(0, 110)}…` : j
}

function DataBlock({ title, value, height = 200 }: { title: string; value: unknown; height?: number }) {
  const text = JSON.stringify(value ?? {}, null, 2)
  const bytes = new Blob([text]).size
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-[0.05em]" style={{ color: 'var(--c-muted)' }}>
        <span>{title} · {bytes > 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`}</span>
      </div>
      <pre
        className="mono scroll-thin overflow-auto p-2 text-[10.5px] leading-[1.45]"
        style={{ maxHeight: height, background: 'var(--c-surface-2)', border: '1px solid var(--c-border)', borderRadius: 'var(--c-radius-sm)' }}
      >{text}</pre>
    </div>
  )
}

/**
 * What a step did to the workflow data.
 *
 * The engine seeds every step row with the workflow's initialData at schedule
 * time (manager.ts), then ctx.setData() merges a partial into the running data
 * and writes the whole accumulated object onto the current step (worker.ts).
 * So the stored snapshot is an *output* for a step that wrote data, but still
 * the seeded *input* for a step that never called setData. Showing one blob
 * labelled "data" would conflate the two, so show input, output and the diff.
 */
export function StepDataPanel({
  input, output, isSeed, inputKnown = true, trustRemovals = true, onCopy,
}: {
  input: Record<string, unknown>
  output: Record<string, unknown>
  isSeed: boolean
  /** false when the workflow's initialData is unavailable (older schemas). */
  inputKnown?: boolean
  /**
   * false when the schedule-time seed is unknown: a snapshot missing keys may
   * simply be the value the row was seeded with, so removals are not claimed.
   */
  trustRemovals?: boolean
  onCopy?: (text: string) => void
}) {
  const diff = diffData(input, output)
  const removed = trustRemovals ? diff.removed : []
  const hasChanges = inputKnown && diff.added.length + diff.changed.length + removed.length > 0
  const [mode, setMode] = useState<'changes' | 'input' | 'output'>(hasChanges ? 'changes' : 'output')

  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1">
        {(['changes', 'input', 'output'] as const).map(m => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className="px-2 py-0.5 text-[10.5px] capitalize"
            style={{
              background: mode === m ? 'var(--c-surface-3)' : 'transparent',
              color: mode === m ? 'var(--c-text)' : 'var(--c-muted)',
              border: '1px solid var(--c-border)',
            }}
          >
            {m}
          </button>
        ))}
        <span className="ml-2 text-[10.5px]" style={{ color: 'var(--c-muted)' }}>
          {!inputKnown
            ? 'input not recorded'
            : hasChanges
              ? `${diff.added.length} added · ${diff.changed.length} changed${trustRemovals ? ` · ${diff.removed.length} removed` : ''}`
              : isSeed ? 'no data written by this step' : 'no changes vs input'}
        </span>
        {onCopy && (
          <button className="ml-auto text-[10.5px] text-[var(--c-accent)] hover:underline" onClick={() => onCopy(JSON.stringify(output, null, 2))}>
            copy output
          </button>
        )}
      </div>

      {mode === 'changes' && (
        !inputKnown ? (
          <div className="text-[10.5px]" style={{ color: 'var(--c-muted)' }}>
            The workflow's <span className="mono">initial_data</span> is not available in this
            database, so this step has no recorded input to diff against. Compare its output with an
            earlier step's output instead.
          </div>
        ) : hasChanges ? (
          <div className="overflow-hidden" style={{ border: '1px solid var(--c-border)' }}>
            <table className="dtable">
              <colgroup><col style={{ width: 220 }} /><col /><col /></colgroup>
              <thead>
                <tr><th>Key</th><th>Input</th><th>Output</th></tr>
              </thead>
              <tbody>
                {[
                  ...diff.added.map(k => ({ k, kind: 'added' as const })),
                  ...diff.changed.map(k => ({ k, kind: 'changed' as const })),
                  ...removed.map(k => ({ k, kind: 'removed' as const })),
                ].map(({ k, kind }) => (
                  <tr key={k}>
                    <td className="mono text-[10.5px]">
                      <span
                        className="mr-1.5 inline-block w-3 text-center font-semibold"
                        style={{ color: kind === 'added' ? 'var(--c-ok)' : kind === 'removed' ? 'var(--c-danger)' : 'var(--c-warn)' }}
                      >
                        {kind === 'added' ? '+' : kind === 'removed' ? '−' : '~'}
                      </span>
                      {k}
                    </td>
                    <td className="mono text-[10.5px]" style={{ color: 'var(--c-muted)' }} title={preview(input[k])}>{preview(input[k])}</td>
                    <td className="mono text-[10.5px]" title={preview(output[k])}>{preview(output[k])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!trustRemovals && (
              <div className="border-t px-2 py-1 text-[10px]" style={{ borderColor: 'var(--c-border)', color: 'var(--c-muted)' }}>
                initial_data is unavailable here, so keys missing from this snapshot are not counted as removals —
                they may be the value the row was seeded with at schedule time.
              </div>
            )}
          </div>
        ) : (
          <div className="text-[10.5px]" style={{ color: 'var(--c-muted)' }}>
            {isSeed
              ? 'This step never called setData, so its row still holds the data it was seeded with at schedule time.'
              : 'The recorded data matches the previous step.'}
          </div>
        )
      )}
      {mode === 'input' && <DataBlock title="input (previous step's snapshot)" value={input} />}
      {mode === 'output' && <DataBlock title={isSeed ? 'recorded data = schedule-time seed' : 'output'} value={output} />}
    </div>
  )
}

/**
 * Workflow-level bookends: what it was scheduled with vs. what it holds now.
 *
 * `workflow_instances.initial_data` is written at schedule time; `data` is the
 * accumulated object, updated by ctx.setData() during steps and never rewritten
 * on completion. So once finished, `data` is the final result; while running it
 * is the current state.
 */
export function WorkflowDataPanel({
  initial, current, initialKnown, finishedAt,
}: {
  initial: Record<string, unknown> | undefined
  current: Record<string, unknown> | undefined
  initialKnown: boolean
  finishedAt?: string
}) {
  const finalIsFinal = Boolean(finishedAt)
  const out = current ?? {}
  const diff = diffData(initial ?? {}, out)
  const [mode, setMode] = useState<'changes' | 'initial' | 'final'>(
    initialKnown ? 'changes' : 'final',
  )

  const hasChanges = initialKnown && diff.added.length + diff.changed.length + diff.removed.length > 0
  const bytes = (v: unknown) => {
    const b = new Blob([JSON.stringify(v ?? {})]).size
    return b > 1024 ? `${(b / 1024).toFixed(1)} KB` : `${b} B`
  }

  return (
    <div className="p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {([
          ['changes', 'Changes'],
          ['initial', 'Initial'],
          ['final', finalIsFinal ? 'Final' : 'Current'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setMode(id)}
            className="px-2.5 py-1 text-[11px]"
            style={{
              background: mode === id ? 'var(--c-surface-3)' : 'transparent',
              color: mode === id ? 'var(--c-text)' : 'var(--c-muted)',
              border: '1px solid var(--c-border)',
            }}
          >
            {label}
          </button>
        ))}
        <span className="text-[11px]" style={{ color: 'var(--c-muted)' }}>
          {!initialKnown
            ? 'scheduled data not recorded in this database'
            : hasChanges
              ? `${diff.added.length} added · ${diff.changed.length} changed · ${diff.removed.length} removed since schedule`
              : 'unchanged since schedule'}
        </span>
        <span className="ml-auto text-[11px]" style={{ color: 'var(--c-muted)' }}>
          {initialKnown ? `initial ${bytes(initial ?? {})}` : 'initial not recorded'} → {finalIsFinal ? 'final' : 'current'} {bytes(out)}
        </span>
      </div>

      {mode === 'changes' && (
        !initialKnown ? (
          <div className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
            The workflow was scheduled before this database recorded <span className="mono">initial_data</span>,
            so there is nothing to diff against. The Initial tab is empty; Final shows the accumulated data.
          </div>
        ) : hasChanges ? (
          <div className="overflow-hidden" style={{ border: '1px solid var(--c-border)' }}>
            <table className="dtable">
              <colgroup><col style={{ width: 240 }} /><col /><col /></colgroup>
              <thead><tr><th>Key</th><th>Initial (scheduled)</th><th>{finalIsFinal ? 'Final' : 'Current'}</th></tr></thead>
              <tbody>
                {[
                  ...diff.added.map(k => ({ k, kind: 'added' as const })),
                  ...diff.changed.map(k => ({ k, kind: 'changed' as const })),
                  ...diff.removed.map(k => ({ k, kind: 'removed' as const })),
                ].map(({ k, kind }) => (
                  <tr key={k}>
                    <td className="mono text-[10.5px]">
                      <span
                        className="mr-1.5 inline-block w-3 text-center font-semibold"
                        style={{ color: kind === 'added' ? 'var(--c-ok)' : kind === 'removed' ? 'var(--c-danger)' : 'var(--c-warn)' }}
                      >
                        {kind === 'added' ? '+' : kind === 'removed' ? '−' : '~'}
                      </span>
                      {k}
                    </td>
                    <td className="mono text-[10.5px]" style={{ color: 'var(--c-muted)' }} title={preview((initial ?? {})[k])}>{preview((initial ?? {})[k])}</td>
                    <td className="mono text-[10.5px]" title={preview(out[k])}>{preview(out[k])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
            No keys were added, changed or removed since the workflow was scheduled.
          </div>
        )
      )}

      {mode === 'initial' && (
        initialKnown
          ? <DataBlock title="initial data (as scheduled)" value={initial} height={260} />
          : (
            <div className="text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
              This database predates the <span className="mono">initial_data</span> column, so the data the
              workflow was scheduled with is not available.
            </div>
          )
      )}
      {mode === 'final' && (
        <DataBlock
          title={finalIsFinal ? 'final data (workflow finished)' : 'current data (workflow still running)'}
          value={out}
          height={260}
        />
      )}
    </div>
  )
}

/**
 * Per-step view, mirroring WorkflowDetail.vue's two-column "Step | Logs" table:
 * the step's metadata and data on the left, its log rows on the right, plus a
 * separate panel for workflow-level (system) events above it.
 */
export function PerStepView({
  steps, logsFor, events = [], seed = {}, seedKnown = true,
}: {
  steps: StepInstance[]
  logsFor: (step: StepInstance) => WorkflowLogEntry[]
  events?: WorkflowLogEntry[]
  /** Workflow initialData — the value every step row is seeded with at schedule time. */
  seed?: Record<string, unknown>
  /** Whether `seed` came from initial_data (false on older schemas). */
  seedKnown?: boolean
}) {
  const [openData, setOpenData] = useState<Set<string>>(new Set())
  const [openRaw, setOpenRaw] = useState<Set<string>>(new Set())
  const [openLogData, setOpenLogData] = useState<Set<string>>(new Set())
  const [copied, setCopied] = useState<string | null>(null)

  const levelColor: Record<string, string> = {
    error: 'var(--c-danger)', warn: 'var(--c-warn)', info: 'var(--c-info)', debug: 'var(--c-faint)',
  }
  const allLogs = steps.flatMap(s => logsFor(s))
  const logsWithData = allLogs.filter(l => l.data)
  const allExpanded = logsWithData.length > 0 && logsWithData.every(l => openLogData.has(l.id))

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set)
    next.has(id) ? next.delete(id) : next.add(id)
    setter(next)
  }

  return (
    <div>
      {events.length > 0 && (
        <div className="border-b hairline" style={{ background: 'var(--c-warn-soft)' }}>
          <div className="flex items-center justify-between px-3 py-1.5">
            <span className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.05em]" style={{ color: 'var(--c-warn)' }}>
              <span className="dot" /> Workflow events
              <span className="num font-normal" style={{ color: 'var(--c-muted)' }}>({events.length})</span>
            </span>
            <span className="text-[10.5px]" style={{ color: 'var(--c-muted)' }}>not attached to a step</span>
          </div>
          {events.map(e => (
            <div key={e.id} className="flex items-start gap-2.5 border-t hairline px-3 py-1">
              <span className="mono w-[64px] shrink-0 text-[10.5px] faint">{fmtClock(e.timestamp)}</span>
              <span className="w-[46px] shrink-0 text-[10px] font-semibold uppercase" style={{ color: levelColor[e.level] }}>{e.level}</span>
              <span className="min-w-0 flex-1 text-[11.5px]">{e.message}</span>
              {e.event && <span className="mono shrink-0 text-[10px] faint">{e.event}</span>}
            </div>
          ))}
        </div>
      )}

      <table className="dtable">
        <colgroup>
          <col style={{ width: '44%' }} />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th>Step</th>
            <th>
              <div className="flex items-center justify-between gap-2">
                <span>Logs</span>
                {logsWithData.length > 0 && (
                  <button
                    className="text-[10px] normal-case tracking-normal text-[var(--c-accent)] hover:underline"
                    onClick={() => setOpenLogData(allExpanded ? new Set() : new Set(logsWithData.map(l => l.id)))}
                  >
                    {allExpanded ? 'Collapse all data' : 'Expand all data'}
                  </button>
                )}
              </div>
            </th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s, i) => {
            const logs = logsFor(s)
            const dur = s.startedAt
              ? (s.finishedAt ? new Date(s.finishedAt).getTime() : Date.now()) - new Date(s.startedAt).getTime()
              : null
            const output = s.data ?? {}
            // Every step row is seeded with initialData at schedule time, so an
            // untouched row still holds that seed rather than "no data".
            const isSeed = seedKnown
              ? JSON.stringify(output) === JSON.stringify(seed ?? {})
              : Object.keys(output).length === 0
            const recordedBefore = steps.slice(0, i).reverse()
              .find(st => JSON.stringify(st.data ?? {}) !== JSON.stringify(seed ?? {}))
            const input = recordedBefore?.data ?? seed ?? {}
            const inputKnown = recordedBefore !== undefined || seedKnown
            const diff = diffData(input, output)
            const removals = seedKnown ? diff.removed : []
            const changeCount = diff.added.length + diff.changed.length + removals.length

            return (
              <tr key={s.id} style={{ verticalAlign: 'top' }}>
                <td className="wrap" style={{ whiteSpace: 'normal', paddingTop: 10, paddingBottom: 10, borderRight: '1px solid var(--c-border)' }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="num text-[10px] faint">{i + 1}</span>
                    <span className="text-[12.5px] font-semibold">{s.stepName}</span>
                    <StatusBadge status={s.status} dot={false} />
                    {s.retryCount > 0 && <span className="tone tone-warn">retry ×{s.retryCount}</span>}
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px]" style={{ color: 'var(--c-muted)' }}>
                    <span className="num">started {s.startedAt ? fmtClock(s.startedAt) : '—'}</span>
                    <span className="num">finished {s.finishedAt ? fmtClock(s.finishedAt) : '—'}</span>
                    <span className="num">elapsed {formatDuration(dur)}</span>
                  </div>

                  {s.statusMessages && (
                    <div className="mt-1.5 border-l-2 pl-2 text-[11px]" style={{ borderColor: s.status === 'failed' ? 'var(--c-danger)' : 'var(--c-warn)', color: 'var(--c-muted)' }}>
                      {s.statusMessages}
                    </div>
                  )}

                  <div className="mt-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        className="text-[10.5px] text-[var(--c-accent)] hover:underline"
                        onClick={() => toggle(openData, setOpenData, s.id)}
                      >
                        {openData.has(s.id) ? 'Hide' : 'Show'} data
                      </button>
                      {!inputKnown ? (
                        <span className="text-[10px]" style={{ color: 'var(--c-muted)' }}>input not recorded</span>
                      ) : changeCount > 0 ? (
                        <span className="flex items-center gap-1.5 text-[10px]">
                          {diff.added.length > 0 && <span className="tone tone-ok">+{diff.added.length}</span>}
                          {diff.changed.length > 0 && <span className="tone tone-warn">~{diff.changed.length}</span>}
                          {removals.length > 0 && <span className="tone tone-danger">−{removals.length}</span>}
                        </span>
                      ) : (
                        <span className="text-[10px]" style={{ color: 'var(--c-muted)' }}>
                          {isSeed ? 'no data written' : !seedKnown && diff.removed.length > 0 ? 'no keys written' : 'no changes'}
                        </span>
                      )}
                    </div>

                    {openData.has(s.id) && (
                      <div className="mt-1.5">
                        <StepDataPanel
                          input={input}
                          output={output}
                          isSeed={isSeed}
                          inputKnown={inputKnown}
                          trustRemovals={seedKnown}
                          onCopy={async text => {
                            try {
                              await navigator.clipboard.writeText(text)
                              setCopied(s.id); setTimeout(() => setCopied(null), 1200)
                            } catch { /* clipboard blocked */ }
                          }}
                        />
                        {copied === s.id && <div className="mt-1 text-[10px] faint">output copied</div>}
                      </div>
                    )}
                  </div>

                  <button
                    className="mt-1.5 text-[10.5px] faint hover:text-[var(--c-text)]"
                    onClick={() => toggle(openRaw, setOpenRaw, s.id)}
                  >
                    {openRaw.has(s.id) ? 'Hide' : 'Show'} raw JSON
                  </button>
                  {openRaw.has(s.id) && (
                    <pre className="mono mt-1 overflow-x-auto p-2 text-[10px] leading-[1.4]" style={{ background: 'var(--c-surface-2)', border: '1px solid var(--c-border)', borderRadius: 'var(--c-radius-sm)' }}>{JSON.stringify(s, null, 2)}</pre>
                  )}
                </td>

                <td className="wrap" style={{ whiteSpace: 'normal', paddingTop: 10, paddingBottom: 10 }}>
                  {logs.length === 0 ? (
                    <div className="text-[11px] faint">No logs</div>
                  ) : (
                    <div className="space-y-0.5">
                      {logs.map(l => (
                        <div key={l.id} className="flex items-start gap-2">
                          <span className="mono w-[62px] shrink-0 text-[10.5px] faint">{fmtClock(l.timestamp)}</span>
                          <span className="w-[44px] shrink-0 text-[9.5px] font-semibold uppercase" style={{ color: levelColor[l.level] }}>{l.level}</span>
                          <span className="min-w-0 flex-1 text-[11.5px]" style={{ lineHeight: 1.4 }}>{l.message}</span>
                          {l.event && <span className="mono shrink-0 text-[9.5px] faint">{l.event}</span>}
                          {l.data && (
                            <button
                              className="shrink-0 text-[10px] faint hover:text-[var(--c-text)]"
                              onClick={() => toggle(openLogData, setOpenLogData, l.id)}
                            >
                              {openLogData.has(l.id) ? '−' : '+'}
                            </button>
                          )}
                        </div>
                      ))}
                      {logs.filter(l => l.data && openLogData.has(l.id)).map(l => (
                        <pre key={`${l.id}-d`} className="mono ml-[106px] overflow-x-auto text-[10px] faint">{JSON.stringify(l.data, null, 2)}</pre>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function CodeBlock({ title, value, height = 320 }: { title: string; value: unknown; height?: number }) {
  const [copied, setCopied] = useState(false)
  const text = JSON.stringify(value ?? {}, null, 2)
  return (
    <div className="flex min-w-0 flex-col">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[10.5px] uppercase tracking-[0.06em] faint">{title}</span>
        <button
          className="text-[10.5px] text-[var(--c-accent)] hover:underline"
          onClick={async () => {
            try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200) } catch { /* clipboard blocked */ }
          }}
        >
          {copied ? 'copied' : 'copy'}
        </button>
      </div>
      <pre
        className="mono scroll-thin overflow-auto p-3 text-[11px] leading-[1.5]"
        style={{
          height,
          background: 'var(--c-surface-2)',
          border: '1px solid var(--c-border)',
          borderRadius: 'var(--c-radius-sm)',
          color: 'var(--c-text)',
        }}
      >
        {text}
      </pre>
    </div>
  )
}
