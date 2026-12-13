import { useMemo, useState } from 'react'
import {
  Activity, ArrowUpRight, ChevronRight, Clock3, GitBranch, LayoutDashboard, ListTree, RefreshCw, Search, Settings, SlidersHorizontal, Workflow as WorkflowIcon,
} from 'lucide-react'
import { useConsole } from '../lib/store'
import { durationOf } from '../lib/types'
import { fmtDateShort, formatDuration, pct } from '../lib/format'
import { Button, Empty, Input, Kpi, Select, StatusBadge, Surface, Tabs } from '../ui/kit'
import { ActivityArea, DurationBars, Spark, StatusDonut, usePalette } from '../components/charts'
import {
  DateRange, DetailHeader, LogList, RelatedWorkflows, StepsList, StatusLegend, TraceWaterfall, WorkflowTable,
} from '../components/blocks'

export type View = 'dashboard' | 'browser' | 'detail' | 'trace'

const NAV: { id: View; label: string; icon: typeof Activity }[] = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { id: 'browser', label: 'Workflows', icon: WorkflowIcon },
  { id: 'trace', label: 'Traces', icon: GitBranch },
]

export function SaasConsole({ view }: { view: View }) {
  const c = useConsole()
  const p = usePalette()
  const [tab, setTab] = useState('steps')

  const counts = useMemo(() => ([
    { status: 'completed', count: c.stats.byStatus.completed ?? 0, color: p.ok },
    { status: 'failed', count: c.stats.byStatus.failed ?? 0, color: p.danger },
    { status: 'running', count: c.stats.byStatus.running ?? 0, color: p.info },
    { status: 'waiting', count: (c.stats.byStatus.waiting ?? 0) + (c.stats.byStatus.retry ?? 0), color: p.warn },
    { status: 'aborted', count: c.stats.byStatus.aborted ?? 0, color: p.muted },
  ]), [c.stats, p])

  const spark = c.activity.slice(-14).map(d => d.completed)
  const title = view === 'dashboard' ? 'Overview' : view === 'browser' ? 'Workflows' : view === 'detail' ? 'Workflow detail' : 'Trace'

  return (
    <div className="flex h-screen overflow-hidden">
      {/* sidebar */}
      <aside className="flex w-[228px] shrink-0 flex-col border-r hairline" style={{ background: 'var(--c-sidebar)' }}>
        <div className="flex items-center gap-2 px-4 py-4">
          <div className="grid h-7 w-7 place-items-center rounded-md text-white" style={{ background: 'var(--c-accent)' }}>
            <ListTree size={15} />
          </div>
          <div className="leading-tight">
            <div className="text-[13px] font-semibold">workflow engine</div>
            <div className="text-[10px] muted">console · local</div>
          </div>
        </div>

        <nav className="mt-1 space-y-0.5 px-2">
          {NAV.map(n => {
            const active = view === n.id || (n.id === 'browser' && view === 'detail')
            return (
              <a
                key={n.id}
                href={`?v=a&view=${n.id}`}
                className={`flex items-center gap-2 rounded-[var(--c-radius-sm)] px-2.5 py-1.5 text-[12.5px] transition-colors ${
                  active ? 'bg-[var(--c-accent-soft)] font-medium text-[var(--c-accent)]' : 'text-[var(--c-muted)] hover:bg-[var(--c-surface-2)]'
                }`}
              >
                <n.icon size={14} />
                {n.label}
                {n.id === 'browser' && <span className="num ml-auto text-[10px] faint">{c.ds.workflows.length}</span>}
              </a>
            )
          })}
        </nav>

        <div className="mt-4 px-4 text-[10px] font-semibold uppercase tracking-[0.06em] faint">Saved views</div>
        <div className="mt-1 space-y-0.5 px-2">
          {[
            ['Failing today', c.stats.failed],
            ['Waiting on external', c.stats.byStatus.waiting ?? 0],
            ['High priority', c.ds.workflows.filter(w => (w.priority ?? 0) >= 10).length],
          ].map(([label, n]) => (
            <div key={String(label)} className="flex items-center gap-2 rounded px-2.5 py-1 text-[12px] text-[var(--c-muted)] hover:bg-[var(--c-surface-2)]">
              <SlidersHorizontal size={12} /> {label}
              <span className="num ml-auto text-[10px] faint">{n as number}</span>
            </div>
          ))}
        </div>

        <div className="mt-auto border-t hairline p-3">
          <div className="flex items-center gap-2 rounded-md bg-[var(--c-surface-2)] px-2 py-1.5 text-[11px]">
            <span className="dot" style={{ background: 'var(--c-ok)' }} />
            <span className="muted">postgres connected</span>
            <Settings size={12} className="ml-auto faint" />
          </div>
        </div>
      </aside>

      {/* main */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[52px] shrink-0 items-center gap-3 border-b hairline px-5" style={{ background: 'var(--c-surface)' }}>
          <div className="flex items-center gap-1.5 text-[12.5px]">
            <span className="muted">console</span>
            <ChevronRight size={12} className="faint" />
            <span className="font-medium">{title}</span>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span
              className="tone"
              style={{
                color: c.mode === 'live' ? 'var(--c-ok)' : 'var(--c-muted)',
                background: c.mode === 'live' ? 'var(--c-ok-soft)' : 'var(--c-muted-soft)',
              }}
              title={c.mode === 'live' ? 'Reading the engine database' : 'Deterministic mock dataset'}
            >
              <span className="dot" /> {c.mode}{c.loading ? ' · loading' : ''}
            </span>
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 faint" />
              <Input
                placeholder="Search workflows, ids…"
                className="h-7 w-[220px] pl-7 text-[11.5px]"
                value={c.name}
                onChange={e => c.setName(e.target.value)}
              />
            </div>
            <Button variant="outline" size="sm"><RefreshCw size={12} /> Refresh</Button>
            <div className="grid h-7 w-7 place-items-center rounded-full bg-[var(--c-surface-2)] text-[10px] font-semibold">PO</div>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto scroll-thin p-5">
          {view === 'dashboard' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-[19px] font-semibold tracking-[-0.02em]">Workflow activity</h1>
                  <p className="mt-0.5 text-[12px] muted">Runs created between the selected dates, across all workflow types.</p>
                </div>
                <DateRange
                  from={c.from.toISOString().slice(0, 10)}
                  to={c.to.toISOString().slice(0, 10)}
                  activePreset={c.preset}
                  onPreset={c.setPreset}
                  onApply={(f, t) => c.setRange(f, t)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Kpi label="Total runs" value={c.stats.total} trend={{ dir: c.stats.delta >= 0 ? 'up' : 'down', label: `${Math.abs(c.stats.delta).toFixed(0)}%` }} sub={`vs ${c.stats.prevTotal} previous period`} />
                <Kpi label="Success rate" value={pct(c.stats.byStatus.completed ?? 0, (c.stats.byStatus.completed ?? 0) + (c.stats.byStatus.failed ?? 0))} tone="ok" sub={`${c.stats.byStatus.completed ?? 0} completed`} spark={<Spark values={spark} tone={p.ok} />} />
                <Kpi label="Failed" value={c.stats.failed} tone="danger" sub="needs triage" />
                <Kpi label="Avg duration" value={formatDuration(c.stats.avgDuration)} tone="info" sub={`p95 ${formatDuration(c.stats.p95Duration)}`} />
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <Surface className="lg:col-span-2">
                  <div className="flex items-start justify-between px-4 pt-3.5">
                    <div>
                      <h2 className="text-[13px] font-semibold">Activity over time</h2>
                      <p className="mt-0.5 text-[11.5px] muted">Stacked by terminal state per day</p>
                    </div>
                    <StatusLegend counts={counts} />
                  </div>
                  <div className="px-2 pb-2 pt-1"><ActivityArea data={c.activity} height={236} /></div>
                </Surface>

                <Surface>
                  <div className="px-4 pt-3.5">
                    <h2 className="text-[13px] font-semibold">Status breakdown</h2>
                    <p className="mt-0.5 text-[11.5px] muted">Selected range</p>
                  </div>
                  <StatusDonut counts={counts.filter(x => x.count > 0)} height={196} />
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 px-4 pb-3 pt-1">
                    {counts.filter(x => x.count > 0).map(x => (
                      <div key={x.status} className="flex items-center gap-1.5 text-[11px]">
                        <span className="dot" style={{ background: x.color }} />
                        <span className="capitalize muted">{x.status}</span>
                        <span className="num ml-1 font-semibold">{x.count}</span>
                      </div>
                    ))}
                  </div>
                </Surface>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <Surface className="lg:col-span-2">
                  <div className="flex items-center justify-between px-4 pt-3.5 pb-1">
                    <h2 className="text-[13px] font-semibold">Recent runs</h2>
                    <a href="?v=a&view=browser" className="flex items-center gap-0.5 text-[11.5px] text-[var(--c-accent)]">Open browser <ArrowUpRight size={12} /></a>
                  </div>
                  <WorkflowTable rows={c.workflows.slice(0, 40)} onSelect={c.select} selectedId={c.selectedId} pageSize={6} dense />
                </Surface>
                <Surface>
                  <div className="px-4 pt-3.5">
                    <h2 className="text-[13px] font-semibold">Duration spread</h2>
                    <p className="mt-0.5 text-[11.5px] muted">Completed runs</p>
                  </div>
                  <DurationBars buckets={c.buckets} height={168} />
                </Surface>
              </div>
            </div>
          )}

          {view === 'browser' && (
            <div className="flex h-full min-h-0 gap-4">
              <Surface className="flex w-[46%] min-w-0 flex-col">
                <div className="flex flex-wrap items-center gap-1.5 border-b hairline px-3 py-2">
                  <Select value={c.statusFilter} onChange={e => c.setStatus(e.target.value)} className="h-7 w-[136px] text-[11.5px]">
                    <option value="all">All statuses</option>
                    {['running', 'waiting', 'completed', 'failed', 'retry', 'pending', 'aborted'].map(s => <option key={s} value={s}>{s}</option>)}
                  </Select>
                  <Input placeholder="Filter by name…" value={c.name} onChange={e => c.setName(e.target.value)} className="h-7 flex-1 text-[11.5px]" />
                  <Button size="sm" variant="ghost">Export</Button>
                </div>
                <WorkflowTable rows={c.workflows} onSelect={c.select} selectedId={c.selectedId} pageSize={12} showTrace={false} className="flex-1" />
              </Surface>

              <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto scroll-thin">
                {c.selected ? (
                  <>
                    <DetailHeader wf={c.selected} right={<><Button size="sm" variant="outline">Clone</Button><Button size="sm" variant="accent">Retry</Button></>} />
                    <Surface>
                      <div className="px-4 pt-3"><h2 className="text-[13px] font-semibold">Steps</h2></div>
                      <StepsList steps={c.steps} />
                    </Surface>
                    <Surface>
                      <div className="px-4 pt-3 pb-1"><h2 className="text-[13px] font-semibold">Logs</h2></div>
                      <LogList logs={c.logsOf(c.selected.id)} maxHeight={220} />
                    </Surface>
                    <a href={`?v=a&view=detail`} className="text-[11.5px] text-[var(--c-accent)]">Open full detail + trace →</a>
                  </>
                ) : <Surface><Empty title="Select a workflow" hint="Pick a run on the left." /></Surface>}
              </div>
            </div>
          )}

          {view === 'detail' && c.selected && (
            <div className="space-y-3">
              <DetailHeader wf={c.selected} right={<><Button size="sm" variant="outline">Clone</Button><Button size="sm" variant="accent">Retry</Button></>} />
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
                <div className="xl:col-span-2 space-y-3">
                  <Surface>
                    <Tabs
                      active={tab} onChange={setTab}
                      tabs={[{ id: 'steps', label: 'Steps', count: c.steps.length }, { id: 'logs', label: 'Logs', count: c.logsOf(c.selected.id).length }, { id: 'data', label: 'Data' }]}
                    />
                    {tab === 'steps' && <StepsList steps={c.steps} />}
                    {tab === 'logs' && <LogList logs={c.logsOf(c.selected.id)} maxHeight={360} />}
                    {tab === 'data' && (
                      <div className="grid gap-3 p-3 md:grid-cols-2">
                        <div>
                          <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide muted">data</div>
                          <pre className="mono surface-2 overflow-x-auto p-2.5 text-[10.5px]">{JSON.stringify(c.selected.data, null, 2)}</pre>
                        </div>
                        <div>
                          <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide muted">initialData</div>
                          <pre className="mono surface-2 overflow-x-auto p-2.5 text-[10.5px]">{JSON.stringify(c.selected.initialData ?? {}, null, 2)}</pre>
                        </div>
                      </div>
                    )}
                  </Surface>
                  {c.related.length > 0 && (
                    <Surface>
                      <div className="flex items-center justify-between px-4 pt-3 pb-1">
                        <h2 className="text-[13px] font-semibold">Related workflows <span className="num text-[11px] faint">same traceId</span></h2>
                        <a href="?v=a&view=trace" className="text-[11.5px] text-[var(--c-accent)]">Trace view →</a>
                      </div>
                      <RelatedWorkflows rows={c.related} currentId={c.selected.id} onSelect={c.select} />
                    </Surface>
                  )}
                </div>
                <div className="space-y-3">
                  <Surface>
                    <div className="px-4 pt-3.5"><h2 className="text-[13px] font-semibold">Timing</h2></div>
                    <div className="space-y-2 p-4 text-[11.5px]">
                      {[
                        ['Created', c.selected.createdAt],
                        ['Started', c.selected.startedAt],
                        ['Finished', c.selected.finishedAt],
                      ].map(([k, v]) => (
                        <div key={String(k)} className="flex items-center justify-between">
                          <span className="muted">{k}</span>
                          <span className="num">{v ? new Date(v as string).toLocaleString() : '—'}</span>
                        </div>
                      ))}
                      <div className="flex items-center justify-between border-t hairline pt-2">
                        <span className="muted">Duration</span>
                        <span className="num font-semibold">{formatDuration(durationOf(c.selected))}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="muted">Retries</span>
                        <span className="num">{c.selected.retryCount}</span>
                      </div>
                    </div>
                  </Surface>
                  <Surface>
                    <div className="px-4 pt-3 pb-2"><h2 className="text-[13px] font-semibold">Live tail</h2></div>
                    <LogList logs={c.logsOf(c.selected.id).slice(-6)} maxHeight={190} />
                  </Surface>
                </div>
              </div>
            </div>
          )}

          {view === 'trace' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h1 className="text-[19px] font-semibold tracking-[-0.02em]">Trace</h1>
                  <p className="mono mt-0.5 text-[11.5px] muted">{c.selected?.traceId ?? 'no trace id on the selected workflow'}</p>
                </div>
                <div className="flex items-center gap-1.5 text-[11.5px] muted"><Clock3 size={13} /> spans {c.related.length + 1} workflows</div>
              </div>
              <Surface>
                <div className="flex items-center justify-between px-4 pt-3.5 pb-1">
                  <h2 className="text-[13px] font-semibold">Waterfall</h2>
                  <span className="text-[11px] faint">steps positioned on a shared time axis</span>
                </div>
                {c.selected && (
                  <TraceWaterfall
                    groups={[{ workflow: c.selected, steps: c.steps }, ...c.related.map(w => ({ workflow: w, steps: c.stepsOf(w.id) }))]}
                  />
                )}
              </Surface>
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
                <Surface className="xl:col-span-2">
                  <div className="px-4 pt-3.5 pb-1"><h2 className="text-[13px] font-semibold">Workflows in this trace</h2></div>
                  {c.selected && <WorkflowTable rows={[c.selected, ...c.related]} selectedId={c.selected.id} onSelect={c.select} pageSize={6} dense />}
                </Surface>
                <Surface>
                  <div className="px-4 pt-3 pb-1"><h2 className="text-[13px] font-semibold">Latest events</h2></div>
                  <LogList logs={[...c.logsOf(c.selectedId), ...c.related.flatMap(w => c.logsOf(w.id))].sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp)).slice(0, 10)} maxHeight={260} />
                </Surface>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
