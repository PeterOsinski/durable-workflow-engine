import { useMemo, useState } from 'react'
import { useConsole } from '../lib/store'
import { durationOf, type WorkflowStatus } from '../lib/types'
import { fmtDateShort, formatDuration, relative } from '../lib/format'
import { Button, Input, StatusBadge } from '../ui/kit'
import { ActivityArea, Spark, usePalette } from '../components/charts'
import { DateRange, LogList, RelatedWorkflows, StepsList, TraceWaterfall } from '../components/blocks'
import type { View } from './SaasConsole'

const TONE: Record<string, string> = {
  completed: 'var(--c-ok)', failed: 'var(--c-danger)', running: 'var(--c-info)',
  waiting: 'var(--c-warn)', retry: 'var(--c-warn)', pending: 'var(--c-faint)', aborted: 'var(--c-faint)',
}

function Heatmap({ data }: { data: { day: string; total: number }[] }) {
  const max = Math.max(1, ...data.map(d => d.total))
  return (
    <div className="flex gap-[3px] overflow-hidden">
      {data.map(d => {
        const intensity = d.total / max
        return (
          <div
            key={d.day}
            title={`${d.day}: ${d.total}`}
            className="h-6 w-[9px] shrink-0"
            style={{
              borderRadius: 2,
              background: d.total === 0
                ? 'var(--c-surface-3)'
                : `color-mix(in srgb, var(--c-accent) ${Math.round(20 + intensity * 80)}%, var(--c-surface-3))`,
            }}
          />
        )
      })}
    </div>
  )
}

function Rail({ activeId, onSelect, dense = true }: { activeId: string; onSelect: (id: string) => void; dense?: boolean }) {
  const c = useConsole()
  const rows = useMemo(() => {
    const order: Record<string, number> = { running: 0, waiting: 1, retry: 2, failed: 3, pending: 4, completed: 5, aborted: 6 }
    return [...c.workflows].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || +new Date(b.createdAt) - +new Date(a.createdAt)).slice(0, 60)
  }, [c.workflows])
  return (
    <div className="flex h-full min-h-0 w-[302px] shrink-0 flex-col border-r hairline" style={{ background: 'var(--c-sidebar)' }}>
      <div className="flex items-center gap-1.5 border-b hairline px-3 py-2">
        <Input placeholder="filter…" value={c.name} onChange={e => c.setName(e.target.value)} className="h-6 flex-1 text-[11px]" />
        <select
          value={c.statusFilter}
          onChange={e => c.setStatus(e.target.value)}
          className="h-6 bg-[var(--c-surface)] px-1 text-[10.5px] text-[var(--c-text)] border border-[var(--c-border)]"
          style={{ borderRadius: 4 }}
        >
          <option value="all">all</option>
          {['running', 'waiting', 'failed', 'completed'].map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {rows.map(w => (
          <button
            key={w.id}
            onClick={() => onSelect(w.id)}
            className={`flex w-full items-center gap-2 border-b hairline px-2.5 text-left transition-colors ${dense ? 'py-[5px]' : 'py-2'} ${
              activeId === w.id ? 'bg-[var(--c-accent-soft)]' : 'hover:bg-[var(--c-surface-2)]'
            }`}
          >
            <span className="dot shrink-0" style={{ background: TONE[w.status], boxShadow: w.status === 'running' ? `0 0 6px ${TONE[w.status]}` : undefined }} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11.5px] font-medium">{w.name.replace(/^[a-z-]+:/, '')}</span>
              <span className="mono block truncate text-[9.5px] faint">{w.id} · {relative(w.createdAt)}</span>
            </span>
            <span className="num shrink-0 text-[10px] faint">{formatDuration(durationOf(w))}</span>
          </button>
        ))}
      </div>
      <div className="border-t hairline px-2.5 py-1.5 text-[10px] faint num">{rows.length} shown · {c.ds.workflows.length} total</div>
    </div>
  )
}

function Feed() {
  const c = useConsole()
  const events = useMemo(
    () => [...c.ds.logs].filter(l => l.level === 'error' || l.level === 'warn').sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp)).slice(0, 22),
    [c.ds.logs],
  )
  return (
    <aside className="hidden w-[268px] shrink-0 flex-col border-l hairline xl:flex" style={{ background: 'var(--c-sidebar)' }}>
      <div className="flex items-center justify-between border-b hairline px-3 py-2">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] muted">Live feed</span>
        <span className="flex items-center gap-1 text-[10px] faint"><span className="dot" style={{ background: 'var(--c-ok)' }} />streaming</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto scroll-thin">
        {events.map(e => (
          <div key={e.id} className="border-b hairline px-3 py-[7px]">
            <div className="flex items-center gap-1.5">
              <span className="text-[9.5px] font-semibold uppercase" style={{ color: e.level === 'error' ? 'var(--c-danger)' : 'var(--c-warn)' }}>{e.level}</span>
              <span className="mono text-[9.5px] faint">{new Date(e.timestamp).toLocaleTimeString()}</span>
            </div>
            <div className="mt-0.5 truncate text-[11px]">{e.message}</div>
            <div className="mono truncate text-[9.5px] faint">{e.stepName ?? 'system'} · {e.workflowId}</div>
          </div>
        ))}
      </div>
    </aside>
  )
}

export function CommandConsole({ view }: { view: View }) {
  const c = useConsole()
  const p = usePalette()
  const [tab, setTab] = useState<'steps' | 'logs' | 'data'>('steps')

  const heat = useMemo(() => {
    const map = new Map<string, number>()
    for (const w of c.ds.workflows) {
      const k = w.createdAt.slice(0, 10)
      map.set(k, (map.get(k) ?? 0) + 1)
    }
    // Anchor to the end of the selected range, not to wall-clock "now": a live
    // database can be months old, and a today-anchored window shows nothing.
    const out: { day: string; total: number }[] = []
    for (let i = 89; i >= 0; i--) {
      const d = new Date(c.to); d.setDate(d.getDate() - i)
      const key = d.toISOString().slice(0, 10)
      out.push({ day: key, total: map.get(key) ?? 0 })
    }
    return out
  }, [c.ds.workflows, c.to])

  const spark = c.activity.slice(-20).map(d => d.completed + d.failed)
  const showRail = view !== 'dashboard'

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      {/* command bar */}
      <header className="flex h-[42px] shrink-0 items-center gap-3 border-b hairline px-3" style={{ background: 'var(--c-sidebar)' }}>
        <div className="flex items-center gap-2">
          <div className="grid h-5 w-5 place-items-center text-[9px] font-bold text-[var(--c-bg)]" style={{ background: 'var(--c-accent)', borderRadius: 4 }}>W</div>
          <span className="text-[11.5px] font-semibold tracking-[0.02em]">workflow-engine</span>
          <span className="mono text-[9.5px] faint">ops</span>
        </div>
        <div className="flex items-center gap-1">
          {(['dashboard', 'browser', 'detail', 'trace'] as View[]).map(v => (
            <a
              key={v}
              href={`?v=c&view=${v}`}
              className={`px-2 py-[3px] text-[10.5px] font-medium capitalize transition-colors ${view === v ? 'bg-[var(--c-surface-2)] text-[var(--c-text)]' : 'text-[var(--c-muted)] hover:text-[var(--c-text)]'}`}
              style={{ borderRadius: 4 }}
            >
              {v === 'browser' ? 'runs' : v}
            </a>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span className="flex items-center gap-1 text-[10px]" style={{ color: c.mode === 'live' ? 'var(--c-ok)' : 'var(--c-muted)' }}>
            <span className="dot" />{c.mode}{c.loading ? '…' : ''}
          </span>
          <div className="flex items-center gap-3 text-[10px]">
            <span className="flex items-center gap-1 faint"><span className="dot" style={{ background: 'var(--c-info)' }} />{c.stats.active} active</span>
            <span className="flex items-center gap-1 faint"><span className="dot" style={{ background: 'var(--c-danger)' }} />{c.stats.failed} failed</span>
            <span className="num faint">{c.stats.total} runs</span>
          </div>
          <div className="flex items-center gap-1 rounded border border-[var(--c-border)] bg-[var(--c-surface-2)] px-2 py-[3px] text-[10px] faint" style={{ borderRadius: 4 }}>
            <span className="mono">⌘K</span> command
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {showRail && <Rail activeId={c.selectedId} onSelect={c.select} />}

        <main className="min-w-0 flex-1 overflow-auto scroll-thin p-3">
          {view === 'dashboard' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <h1 className="text-[15px] font-semibold tracking-[-0.01em]">Operations</h1>
                  <span className="mono text-[10px] faint">{c.from.toISOString().slice(0, 10)} → {c.to.toISOString().slice(0, 10)}</span>
                </div>
                <DateRange from={c.from.toISOString().slice(0, 10)} to={c.to.toISOString().slice(0, 10)} activePreset={c.preset} onPreset={c.setPreset} onApply={(f, t) => c.setRange(f, t)} />
              </div>

              {/* KPI strip */}
              <div className="surface flex flex-wrap items-stretch divide-x" style={{ borderColor: 'var(--c-border)' }}>
                {[
                  ['runs', String(c.stats.total), p.accent],
                  ['success', `${(c.stats.successRate * 100).toFixed(1)}%`, p.ok],
                  ['failed', String(c.stats.failed), p.danger],
                  ['active', String(c.stats.active), p.info],
                  ['avg', formatDuration(c.stats.avgDuration), p.text],
                  ['p95', formatDuration(c.stats.p95Duration), p.text],
                ].map(([k, v, color]) => (
                  <div key={k as string} className="min-w-[112px] flex-1 px-3 py-2">
                    <div className="text-[9.5px] uppercase tracking-[0.08em] faint">{k as string}</div>
                    <div className="num mt-0.5 text-[19px] font-semibold leading-none" style={{ color: color as string }}>{v as string}</div>
                  </div>
                ))}
                <div className="grid w-[110px] place-items-center px-2 py-1">
                  <div className="h-8 w-full"><Spark values={spark} tone={p.accent} /></div>
                </div>
              </div>

              {/* heatmap + chart */}
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
                <div className="surface xl:col-span-2">
                  <div className="flex items-center justify-between px-3 pt-2.5">
                    <h2 className="text-[12px] font-semibold">Activity</h2>
                    <span className="text-[10px] faint">stacked by state · daily</span>
                  </div>
                  <div className="px-1 pb-1"><ActivityArea data={c.activity} height={196} /></div>
                </div>
                <div className="surface">
                  <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5">
                    <h2 className="text-[12px] font-semibold">90-day density</h2>
                    <span className="num text-[10px] faint">{heat.reduce((s, d) => s + d.total, 0)} runs</span>
                  </div>
                  <div className="px-3"><Heatmap data={heat} /></div>
                  <div className="mt-3 space-y-1.5 px-3 pb-3">
                    {(['completed', 'failed', 'running', 'waiting'] as WorkflowStatus[]).map(s => {
                      const n = c.stats.byStatus[s] ?? 0
                      const total = Object.values(c.stats.byStatus).reduce((a, b) => a + b, 0) || 1
                      return (
                        <div key={s} className="flex items-center gap-2 text-[10.5px]">
                          <span className="w-[62px] capitalize muted">{s}</span>
                          <div className="h-1 flex-1 overflow-hidden" style={{ background: 'var(--c-surface-3)', borderRadius: 999 }}>
                            <div className="h-full" style={{ width: `${(n / total) * 100}%`, background: TONE[s] }} />
                          </div>
                          <span className="num w-7 text-right">{n}</span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>

              {/* dense table */}
              <div className="surface">
                <div className="flex items-center justify-between border-b hairline px-3 py-1.5">
                  <h2 className="text-[12px] font-semibold">Recent runs</h2>
                  <a href="?v=c&view=browser" className="text-[10.5px] text-[var(--c-accent)]">browse all →</a>
                </div>
                <table className="w-full border-collapse text-[11px]">
                  <thead className="text-[9.5px] uppercase tracking-[0.06em] faint">
                    <tr className="border-b hairline">
                      <th className="w-[84px] px-2 py-1 text-left font-medium">state</th>
                      <th className="px-2 py-1 text-left font-medium">workflow</th>
                      <th className="w-[104px] px-2 py-1 text-left font-medium">created</th>
                      <th className="w-[72px] px-2 py-1 text-right font-medium">dur</th>
                      <th className="w-[64px] px-2 py-1 text-left font-medium">prio</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.workflows.slice(0, 12).map(w => (
                      <tr key={w.id} className="cursor-pointer border-b hairline last:border-0 hover:bg-[var(--c-surface-2)]" onClick={() => c.select(w.id)}>
                        <td className="px-2 py-[3px]"><StatusBadge status={w.status} /></td>
                        <td className="truncate px-2 py-[3px]">{w.name}</td>
                        <td className="num px-2 py-[3px] faint">{fmtDateShort(w.createdAt)}</td>
                        <td className="num px-2 py-[3px] text-right">{formatDuration(durationOf(w))}</td>
                        <td className="px-2 py-[3px] faint">{w.priority === 10 ? 'high' : w.priority === 0 ? 'low' : 'norm'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {view === 'browser' && (
            <div className="grid grid-cols-1 gap-3 2xl:grid-cols-3">
              <div className="surface 2xl:col-span-2">
                <div className="flex items-center justify-between border-b hairline px-3 py-1.5">
                  <h2 className="text-[12px] font-semibold">Runs</h2>
                  <span className="num text-[10px] faint">{c.workflows.length} in range</span>
                </div>
                <table className="w-full border-collapse text-[11px]">
                  <thead className="text-[9.5px] uppercase tracking-[0.06em] faint">
                    <tr className="border-b hairline">
                      <th className="w-[84px] px-2 py-1 text-left font-medium">state</th>
                      <th className="px-2 py-1 text-left font-medium">workflow</th>
                      <th className="w-[96px] px-2 py-1 text-left font-medium">created</th>
                      <th className="w-[72px] px-2 py-1 text-right font-medium">dur</th>
                      <th className="w-[92px] px-2 py-1 text-left font-medium">trace</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.workflows.slice(0, 22).map(w => (
                      <tr key={w.id} className={`cursor-pointer border-b hairline last:border-0 ${w.id === c.selectedId ? 'bg-[var(--c-accent-soft)]' : 'hover:bg-[var(--c-surface-2)]'}`} onClick={() => c.select(w.id)}>
                        <td className="px-2 py-[3px]"><StatusBadge status={w.status} /></td>
                        <td className="px-2 py-[3px]">
                          <div className="truncate">{w.name}</div>
                          <div className="mono text-[9.5px] faint">{w.customId ?? w.id}</div>
                        </td>
                        <td className="num px-2 py-[3px] faint">{fmtDateShort(w.createdAt)}</td>
                        <td className="num px-2 py-[3px] text-right">{formatDuration(durationOf(w))}</td>
                        <td className="mono px-2 py-[3px] text-[9.5px]" style={{ color: w.traceId ? 'var(--c-info)' : 'var(--c-faint)' }}>{w.traceId ? `${w.traceId.slice(0, 10)}…` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="surface">
                <div className="border-b hairline px-3 py-1.5">
                  <h2 className="text-[12px] font-semibold">Selected</h2>
                </div>
                {c.selected && (
                  <div className="space-y-2 p-3">
                    <div className="flex items-center gap-2"><StatusBadge status={c.selected.status} /><span className="truncate text-[12px] font-medium">{c.selected.name}</span></div>
                    <div className="grid grid-cols-2 gap-2 text-[10.5px]">
                      {[['id', c.selected.id], ['duration', formatDuration(durationOf(c.selected))], ['priority', String(c.selected.priority ?? 5)], ['retries', String(c.selected.retryCount)]].map(([k, v]) => (
                        <div key={k}><div className="faint">{k}</div><div className="mono truncate">{v}</div></div>
                      ))}
                    </div>
                    <pre className="mono surface-2 overflow-x-auto p-2 text-[10px]">{JSON.stringify(c.selected.data, null, 2)}</pre>
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="accent"><a href="?v=c&view=detail">Open</a></Button>
                      <Button size="sm" variant="outline"><a href="?v=c&view=trace">Trace</a></Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {view === 'detail' && c.selected && (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_320px]">
              <div className="space-y-3">
                <div className="surface px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={c.selected.status} />
                    <h1 className="truncate text-[14px] font-semibold">{c.selected.name}</h1>
                    <span className="mono text-[10px] faint">{c.selected.id}</span>
                  </div>
                  <div className="mono mt-1 text-[10px] faint">
                    trace: {c.selected.traceId ?? '—'} · custom: {c.selected.customId ?? '—'} · retries: {c.selected.retryCount}
                  </div>
                </div>

                <div className="surface">
                  <div className="flex items-center gap-0.5 border-b hairline px-1.5">
                    {(['steps', 'logs', 'data'] as const).map(t => (
                      <button
                        key={t}
                        onClick={() => setTab(t)}
                        className={`px-2.5 py-1.5 text-[11px] capitalize ${tab === t ? 'border-b-2 text-[var(--c-text)]' : 'text-[var(--c-muted)]'}`}
                        style={{ borderColor: tab === t ? 'var(--c-accent)' : 'transparent' }}
                      >
                        {t}{t === 'steps' ? ` (${c.steps.length})` : t === 'logs' ? ` (${c.logsOf(c.selected!.id).length})` : ''}
                      </button>
                    ))}
                  </div>
                  {tab === 'steps' && <StepsList steps={c.steps} dense />}
                  {tab === 'logs' && <LogList logs={c.logsOf(c.selected.id)} maxHeight={400} />}
                  {tab === 'data' && (
                    <pre className="mono overflow-x-auto p-3 text-[10.5px]">{JSON.stringify({ data: c.selected.data, initialData: c.selected.initialData }, null, 2)}</pre>
                  )}
                </div>
              </div>
              <div className="space-y-3">
                <div className="surface">
                  <div className="border-b hairline px-3 py-1.5"><h2 className="text-[12px] font-semibold">Timing</h2></div>
                  <div className="space-y-1 p-3 text-[10.5px]">
                    {[['created', c.selected.createdAt], ['started', c.selected.startedAt], ['finished', c.selected.finishedAt]].map(([k, v]) => (
                      <div key={k as string} className="flex justify-between"><span className="faint">{k}</span><span className="mono">{v ? new Date(v as string).toLocaleString() : '—'}</span></div>
                    ))}
                    <div className="flex justify-between border-t hairline pt-1"><span className="faint">duration</span><span className="mono font-semibold">{formatDuration(durationOf(c.selected))}</span></div>
                  </div>
                </div>
                <div className="surface">
                  <div className="flex items-center justify-between border-b hairline px-3 py-1.5">
                    <h2 className="text-[12px] font-semibold">Trace siblings</h2>
                    <a href="?v=c&view=trace" className="text-[10px] text-[var(--c-accent)]">open →</a>
                  </div>
                  <div className="divide-y" style={{ borderColor: 'var(--c-border)' }}>
                    {c.related.length === 0 && <div className="px-3 py-3 text-[10.5px] faint">no other workflows in this trace</div>}
                    {c.related.map(w => (
                      <button
                        key={w.id}
                        onClick={() => c.select(w.id)}
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--c-surface-2)]"
                      >
                        <span className="dot shrink-0" style={{ background: TONE[w.status] }} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11px]">{w.name}</span>
                          <span className="mono block truncate text-[9.5px] faint">{w.id}</span>
                        </span>
                        <span className="num shrink-0 text-[10px] faint">{formatDuration(durationOf(w))}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {view === 'trace' && c.selected && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-[14px] font-semibold">Trace</h1>
                  <div className="mono text-[10px] faint">{c.selected.traceId}</div>
                </div>
                <div className="num text-[10px] faint">{c.related.length + 1} workflows</div>
              </div>
              <div className="surface">
                <div className="border-b hairline px-3 py-1.5">
                  <h2 className="text-[12px] font-semibold">Waterfall</h2>
                </div>
                <TraceWaterfall groups={[{ workflow: c.selected, steps: c.steps }, ...c.related.map(w => ({ workflow: w, steps: c.stepsOf(w.id) }))]} />
              </div>
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
                <div className="surface xl:col-span-2">
                  <div className="border-b hairline px-3 py-1.5"><h2 className="text-[12px] font-semibold">Related workflows</h2></div>
                  <RelatedWorkflows rows={[c.selected!, ...c.related]} currentId={c.selected!.id} onSelect={c.select} />
                </div>
                <div className="surface">
                  <div className="border-b hairline px-3 py-1.5"><h2 className="text-[12px] font-semibold">Event tail</h2></div>
                  <LogList logs={[...c.logsOf(c.selectedId), ...c.related.flatMap(w => c.logsOf(w.id))].sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp)).slice(0, 12)} maxHeight={300} />
                </div>
              </div>
            </div>
          )}
        </main>

        <Feed />
      </div>
    </div>
  )
}
