import { useEffect, useMemo, useState } from 'react'
import { Header, HeaderName, Theme, Tile, Tag, Button, Tabs, TabList, Tab, TabPanels, TabPanel, Table, TableHead, TableRow, TableHeader, TableBody, TableCell, TableContainer, Search, InlineNotification, Modal } from '@carbon/react'
import { Dashboard, List, Pause, Play } from '@carbon/icons-react'
import { PAGE_SIZE, useConsole, type TypeRow } from '../lib/store'
import { durationOf, type WorkflowInstance } from '../lib/types'
import { fmtCompact, formatDuration, pct } from '../lib/format'
import { DateRange, PerStepView, StepsList, TraceWaterfall, WorkflowDataPanel } from '../components/blocks'
import { ActivityBars, DurationBars, StatusDonut, usePalette } from '../components/charts'
import type { View } from '../lib/view'

// Carbon Tag accepts: green, red, blue, magenta, purple, teal, cyan, gray,
// cool-gray, warm-gray, high-contrast, outline.
const STATUS_TAG: Record<string, 'green' | 'red' | 'blue' | 'warm-gray' | 'gray' | 'outline' | 'purple'> = {
  completed: 'green', failed: 'red', running: 'blue', waiting: 'warm-gray',
  retry: 'purple', pending: 'outline', aborted: 'gray',
}

function CSelect({
  value, onChange, label, options, width = 150,
}: {
  value: string; onChange: (v: string) => void; label: string
  options: { value: string; label: string }[]; width?: number
}) {
  return (
    <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--c-muted)' }}>
      <span className="whitespace-nowrap">{label}</span>
      <select
        value={value}
        onChange={e => onChange(e.target.value)}
        className="h-8 bg-[var(--c-surface)] px-2 text-[12px] text-[var(--c-text)] outline-none"
        style={{ width, border: '1px solid var(--c-border)', borderBottom: '1px solid var(--c-border-strong)', borderRadius: 0 }}
      >
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  )
}

function CTag({ status }: { status: string }) {
  return <Tag type={STATUS_TAG[status] ?? 'gray'} size="sm">{status}</Tag>
}

const TAB_ORDER = ['steps', 'trace', 'data']

function TypeBreakdown({ types, total }: { types: TypeRow[]; total: number }) {
  return (
    <div className="space-y-2">
      <TableContainer title="Workflow types" description={`${types.length} types across ${total} runs in the window`}>
        <Table size="sm" useZebraStyles>
          <TableHead>
            <TableRow>
              <TableHeader>Workflow type</TableHeader>
              <TableHeader className="text-right">Runs</TableHeader>
              <TableHeader className="text-right">Completed</TableHeader>
              <TableHeader className="text-right">Failed</TableHeader>
              <TableHeader className="text-right">Success</TableHeader>
              <TableHeader className="text-right">Avg</TableHeader>
              <TableHeader className="text-right">Max</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {types.map(t => (
              <TableRow key={t.name}>
                <TableCell className="text-[12px]">{t.name}</TableCell>
                <TableCell className="num text-right text-[12px]">{t.runs}</TableCell>
                <TableCell className="num text-right text-[12px]">{t.completed}</TableCell>
                <TableCell className="num text-right text-[12px]" style={{ color: t.failed ? 'var(--c-danger)' : undefined }}>{t.failed}</TableCell>
                <TableCell className="num text-right text-[12px]">{(t.success * 100).toFixed(0)}%</TableCell>
                <TableCell className="num text-right text-[12px]">{formatDuration(t.avg)}</TableCell>
                <TableCell className="num text-right text-[12px]">{formatDuration(t.max)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </div>
  )
}

export function CarbonConsole({ view, tab: initialTab = 'steps', stepView = 'per-step' }: { view: View; tab?: string; stepView?: 'table' | 'per-step' }) {
  const c = useConsole()
  const p = usePalette()
  // paging only applies to the browser; other screens read the newest runs
  useEffect(() => { if (view !== 'browser') c.setOffset(0) }, [view]) // eslint-disable-line react-hooks/exhaustive-deps
  const [tabIdx, setTabIdx] = useState(Math.max(0, TAB_ORDER.indexOf(initialTab)))
  const [stepMode, setStepMode] = useState<'table' | 'per-step'>(stepView === 'table' ? 'per-step' : 'per-step')
  // purge-pending confirmation: null = closed, {} = all names, { name } = one name
  const [purgeTarget, setPurgeTarget] = useState<{ name?: string } | null>(null)
  const [purging, setPurging] = useState(false)
  const [purgeError, setPurgeError] = useState<string | undefined>()

  // Every terminal state must be represented, otherwise the donut centre
  // disagrees with the run count for the window (aborted was missing).
  const counts = useMemo(() => ([
    { status: 'completed', count: c.stats.byStatus.completed ?? 0, color: p.ok },
    { status: 'failed', count: c.stats.byStatus.failed ?? 0, color: p.danger },
    { status: 'running', count: c.stats.byStatus.running ?? 0, color: p.info },
    { status: 'waiting', count: (c.stats.byStatus.waiting ?? 0) + (c.stats.byStatus.retry ?? 0), color: p.warn },
    { status: 'aborted', count: c.stats.byStatus.aborted ?? 0, color: p.muted },
  ]), [c.stats, p])

  const navItems: { id: View; label: string; Icon: typeof Dashboard }[] = [
    { id: 'dashboard', label: 'Overview', Icon: Dashboard },
    { id: 'browser', label: 'Workflows', Icon: List },
    { id: 'state', label: 'Workflow state', Icon: Pause },
  ]

  const rows = c.workflows.slice(0, 40)

  return (
    <div className="min-h-screen" style={{ background: 'var(--c-bg)' }}>
      <Header aria-label="durable-workflow-engine">
        <HeaderName href="#" prefix="">
          durable-workflow-engine <span style={{ opacity: 0.6, fontWeight: 400 }}>console</span>
        </HeaderName>
      </Header>

      <div className="flex" style={{ paddingTop: 48 }}>
        {/* rail */}
        <aside className="flex w-[240px] shrink-0 flex-col border-r" style={{ background: 'var(--c-sidebar)', borderColor: 'var(--c-border)', minHeight: 'calc(100vh - 48px)' }}>
          <div className="px-4 pt-4 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: 'var(--c-muted)' }}>
            Navigate
          </div>
          <nav>
            {navItems.map(n => {
              const active = view === n.id || (n.id === 'browser' && view === 'detail')
              return (
                <a
                  key={n.id}
                  href={`?v=b&view=${n.id}`}
                  className="flex items-center gap-3 border-l-[3px] px-4 py-2 text-[13px] transition-colors"
                  style={{
                    borderLeftColor: active ? 'var(--c-accent)' : 'transparent',
                    background: active ? 'var(--c-surface-2)' : 'transparent',
                    color: active ? 'var(--c-text)' : 'var(--c-muted)',
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  <n.Icon size={16} />
                  {n.label}
                </a>
              )
            })}
          </nav>

          {/* The rail used to repeat dashboard figures and database details; both
              duplicated screens that already show them. Sign-out sits at the foot. */}
          <div className="mt-auto border-t px-4 py-3" style={{ borderColor: 'var(--c-border)' }}>
            {c.authRequired ? (
              <Button size="sm" kind="ghost" onClick={() => { void c.logout() }}>
                Sign out
              </Button>
            ) : (
              <span className="text-[11px]" style={{ color: 'var(--c-muted)' }}>
                read-only console
              </span>
            )}
          </div>
        </aside>

        {/* content */}
        <main className="min-w-0 flex-1" style={{ padding: "var(--pad-page)" }}>
          <Theme theme="g10">
            {view === 'dashboard' && (
              <div className="space-y-[var(--gap-section)]">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <div className="text-[11px] uppercase tracking-[0.08em]" style={{ color: 'var(--c-muted)' }}>Operations</div>
                    <h1 className="text-[24px] font-normal leading-tight" style={{ letterSpacing: 0 }}>Workflow operations</h1>
                    <p className="text-[13px]" style={{ color: 'var(--c-muted)' }}>Throughput, terminal states and duration profile for the selected window.</p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <DateRange
                      from={c.from.toISOString().slice(0, 10)} to={c.to.toISOString().slice(0, 10)}
                      activePreset={c.preset} onPreset={c.setPreset} onApply={(f, t) => c.setRange(f, t)}
                    />
                    <div className="flex items-center gap-3 text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
                      <span className="num">
                        Last updated {c.lastUpdated ? c.lastUpdated.toLocaleTimeString() : '—'}
                      </span>
                      <label className="flex cursor-pointer items-center gap-1.5 select-none">
                        <input
                          type="checkbox"
                          checked={c.autoRefresh}
                          onChange={e => c.setAutoRefresh(e.target.checked)}
                          style={{ accentColor: 'var(--c-accent)' }}
                        />
                        Auto-refresh 15s
                      </label>
                      <Button size="sm" kind="ghost" onClick={c.refresh}>Refresh</Button>
                    </div>
                  </div>
                </div>

                {c.error && (
                  <InlineNotification
                    kind="error"
                    lowContrast
                    title="Could not load data"
                    subtitle={c.error}
                    hideCloseButton
                  />
                )}

                <div className="grid grid-cols-2 gap-px lg:grid-cols-4" style={{ background: 'var(--c-border)' }}>
                  {[
                    ['Runs', c.stats.total, `${c.stats.delta >= 0 ? '+' : ''}${c.stats.delta.toFixed(0)}% vs prev`],
                    ['Success', pct(c.stats.byStatus.completed ?? 0, (c.stats.byStatus.completed ?? 0) + (c.stats.byStatus.failed ?? 0)), `${c.stats.failed} failed`],
                    ['Avg duration', formatDuration(c.stats.avgDuration), `p95 ${formatDuration(c.stats.p95Duration)}`],
                    ['Active now', c.stats.active, `${c.stats.byStatus.waiting ?? 0} waiting`],
                  ].map(([label, value, sub]) => (
                    <div key={String(label)} className="px-5 py-4" style={{ background: 'var(--c-surface)' }}>
                      <div className="text-[11px] uppercase tracking-[0.06em]" style={{ color: 'var(--c-muted)' }}>{label}</div>
                      <div className="num mt-1.5 text-[30px] font-light leading-none">{value as string}</div>
                      <div className="mt-1 text-[11.5px]" style={{ color: 'var(--c-muted)' }}>{sub as string}</div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-[var(--gap-section)] xl:grid-cols-3">
                  <Tile className="xl:col-span-2" style={{ padding: 0 }}>
                    <div className="flex items-center justify-between border-b px-4 py-2.5" style={{ borderColor: 'var(--c-border)' }}>
                      <h2 className="text-[14px] font-semibold">Daily throughput</h2>
                      <div className="flex items-center gap-3 text-[11px]" style={{ color: 'var(--c-muted)' }}>
                        {counts.map(x => (
                          <span key={x.status} className="flex items-center gap-1 capitalize">
                            <span className="dot" style={{ background: x.color }} />{x.status}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="p-2"><ActivityBars data={c.activity} height={244} /></div>
                  </Tile>
                  <Tile style={{ padding: 0 }}>
                    <div className="border-b px-4 py-2.5" style={{ borderColor: 'var(--c-border)' }}>
                      <h2 className="text-[14px] font-semibold">Terminal state mix</h2>
                    </div>
                    <StatusDonut counts={counts} height={196} donut />
                    <div className="grid grid-cols-2 gap-2 px-4 pb-3">
                      {counts.map(x => (
                        <div key={x.status} className="flex w-full items-center gap-1.5 text-[11.5px]">
                          <span className="dot" style={{ background: x.color }} />
                          <span className="capitalize" style={{ color: 'var(--c-muted)' }}>{x.status}</span>
                          <span className="num ml-auto font-semibold">{x.count}</span>
                        </div>
                      ))}
                    </div>
                  </Tile>
                </div>

                <TypeBreakdown types={c.types} total={c.total} />

                <div className="grid grid-cols-1 gap-[var(--gap-section)] xl:grid-cols-3">
                  <div className="xl:col-span-2">
                    <TableContainer title="Recent runs" description={`${c.total} workflows in range`}>
                      <Table size="sm" useZebraStyles aria-label="Recent runs">
                        <TableHead>
                          <TableRow>
                            <TableHeader>Status</TableHeader>
                            <TableHeader>Workflow</TableHeader>
                            <TableHeader>Created</TableHeader>
                            <TableHeader>Started</TableHeader>
                            <TableHeader className="text-right">Duration</TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {rows.slice(0, 7).map(w => (
                            <TableRow key={w.id} onClick={() => c.select(w.id)} style={{ cursor: 'pointer' }}>
                              <TableCell><CTag status={w.status} /></TableCell>
                              <TableCell>
                                <div className="text-[12.5px]">{w.name}</div>
                                <div className="mono text-[10.5px]" style={{ color: 'var(--c-muted)' }}>{w.customId ?? w.id}</div>
                              </TableCell>
                              <TableCell className="num whitespace-nowrap text-[12px]">{fmtCompact(w.createdAt)}</TableCell>
                              <TableCell className="num whitespace-nowrap text-[12px]">{w.startedAt ? fmtCompact(w.startedAt) : '—'}</TableCell>
                              <TableCell className="num text-right text-[12px]">{formatDuration(durationOf(w))}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  </div>
                  <Tile style={{ padding: 0 }}>
                    <div className="border-b px-4 py-2.5" style={{ borderColor: 'var(--c-border)' }}>
                      <h2 className="text-[14px] font-semibold">Duration profile</h2>
                    </div>
                    <DurationBars buckets={c.buckets} height={180} />
                  </Tile>
                </div>
              </div>
            )}

            {view === 'state' && (
              <div className="space-y-[var(--gap-section)]">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                  <h1 className="text-[24px] font-normal leading-tight">Workflow state</h1>
                  <p className="text-[13px]" style={{ color: 'var(--c-muted)' }}>
                    Pause new work per workflow name, or resume it. Writes the same
                    <span className="mono"> paused_workflow_names </span>
                    rows the engine's pauseWorkflowName / resumeWorkflowName use — a running worker picks it up on its next poll.
                  </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="num text-[12px]" style={{ color: 'var(--c-muted)' }}>
                      {c.pending.count} pending run{c.pending.count === 1 ? '' : 's'}
                    </span>
                    <Button
                      size="sm"
                      kind="danger--ghost"
                      disabled={!c.pausesAvailable || c.pending.count === 0}
                      onClick={() => { setPurgeError(undefined); setPurgeTarget({}) }}
                    >
                      Purge all pending
                    </Button>
                  </div>
                </div>

                {!c.pausesAvailable && (
                  <InlineNotification
                    kind="info"
                    lowContrast
                    title="Pause controls need the API"
                    subtitle="Start the console API against the engine database (and ensure the paused_workflow_names table exists)."
                    hideCloseButton
                  />
                )}

                <TableContainer
                  title={`${c.workflowNames.length} workflow names`}
                  description="drain lets in-flight runs finish; stop also halts them"
                >
                  <Table size="sm" useZebraStyles>
                    <TableHead>
                      <TableRow>
                        <TableHeader>Workflow</TableHeader>
                        <TableHeader className="text-right">Runs in window</TableHeader>
                        <TableHeader className="text-right">Pending</TableHeader>
                        <TableHeader>State</TableHeader>
                        <TableHeader>Controls</TableHeader>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {c.workflowNames.map(name => {
                        const mode = c.pausedMode(name)
                        const runs = c.types.find(t => t.name === name)?.runs ?? 0
                        return (
                          <TableRow key={name}>
                            <TableCell className="text-[12.5px]">{name}</TableCell>
                            <TableCell className="num text-right text-[12px]">{runs}</TableCell>
                            <TableCell className="num text-right text-[12px]">
                              {(c.pending.byName[name] ?? 0) || '—'}
                            </TableCell>
                            <TableCell>
                              {mode
                                ? <Tag type="purple" size="sm">paused · {mode}</Tag>
                                : <Tag type="green" size="sm">active</Tag>}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                  size="sm"
                                  kind="ghost"
                                  disabled={!c.pausesAvailable || mode === 'drain'}
                                  onClick={() => void c.pauseName(name, 'drain')}
                                >
                                  <Pause size={14} className="mr-1" />Drain
                                </Button>
                                <Button
                                  size="sm"
                                  kind="ghost"
                                  disabled={!c.pausesAvailable || mode === 'stop'}
                                  onClick={() => void c.pauseName(name, 'stop')}
                                >
                                  <Pause size={14} className="mr-1" />Stop
                                </Button>
                                <Button
                                  size="sm"
                                  kind="tertiary"
                                  disabled={!c.pausesAvailable || !mode}
                                  onClick={() => void c.resumeName(name)}
                                >
                                  <Play size={14} className="mr-1" />Resume
                                </Button>
                                <Button
                                  size="sm"
                                  kind="danger--ghost"
                                  disabled={!c.pausesAvailable || !(c.pending.byName[name] ?? 0)}
                                  onClick={() => { setPurgeError(undefined); setPurgeTarget({ name }) }}
                                >
                                  Purge pending
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>

                <Modal
                  open={purgeTarget !== null}
                  danger
                  modalHeading={purgeTarget?.name ? `Purge pending: ${purgeTarget.name}` : 'Purge all pending workflows'}
                  primaryButtonText={purging ? 'Purging…' : 'Purge'}
                  secondaryButtonText="Cancel"
                  primaryButtonDisabled={purging}
                  onRequestClose={() => { if (!purging) setPurgeTarget(null) }}
                  onRequestSubmit={() => {
                    const target = purgeTarget
                    setPurging(true)
                    c.purgePending(target?.name)
                      .catch(err => setPurgeError(String(err)))
                      .finally(() => { setPurging(false); setPurgeTarget(null) })
                  }}
                >
                  <p className="text-[13px]">
                    This permanently deletes{' '}
                    <strong>
                      {purgeTarget?.name
                        ? (c.pending.byName[purgeTarget.name] ?? 0)
                        : c.pending.count} pending run{(purgeTarget?.name
                          ? (c.pending.byName[purgeTarget.name] ?? 0)
                          : c.pending.count) === 1 ? '' : 's'}
                    </strong>
                    {purgeTarget?.name ? <> of <span className="mono">{purgeTarget.name}</span></> : ' across all workflow names'}.
                  </p>
                  <p className="mt-2 text-[12px]" style={{ color: 'var(--c-muted)' }}>
                    Only runs that are still <span className="mono">pending</span> (never leased by a worker) are
                    deleted, together with their step rows. Running, waiting and finished runs are not touched.
                    This cannot be undone.
                  </p>
                  {purgeError && (
                    <p className="mt-2 text-[12px]" style={{ color: 'var(--c-danger)' }}>{purgeError}</p>
                  )}
                </Modal>
              </div>
            )}

            {view === 'browser' && (
              <div className="space-y-[var(--gap-section)]">
                <div>
                  <h1 className="text-[24px] font-normal leading-tight">Workflow browser</h1>
                  <p className="text-[13px]" style={{ color: 'var(--c-muted)' }}>Filter, sort and open any run. Mirrors the ai-core workflow mailbox.</p>
                </div>

                {/* Filters get their own row: beside the title the date controls
                    wrapped under the heading and collided with it. */}
                <div
                  className="flex flex-wrap items-center gap-3 border-y px-3 py-2.5"
                  style={{ borderColor: 'var(--c-border)', background: 'var(--c-surface)' }}
                >
                  <div style={{ width: 240 }}>
                    <Search size="sm" labelText="Search workflows" placeholder="Filter by name or id" value={c.name} onChange={e => c.setName(e.target.value)} />
                  </div>
                  {/* ai-core offers a dropdown of workflow names, a status filter and
                      a priority filter — mirror all three. */}
                  <CSelect
                    label="Workflow"
                    value={c.workflowNames.includes(c.name) ? c.name : ''}
                    onChange={v => c.setName(v)}
                    width={240}
                    options={[{ value: '', label: 'All workflows' }, ...c.workflowNames.map(n => ({ value: n, label: n }))]}
                  />
                  <CSelect
                    label="Status"
                    value={c.statusFilter}
                    onChange={c.setStatus}
                    options={[{ value: 'all', label: 'All statuses' }, ...['pending', 'running', 'waiting', 'retry', 'completed', 'failed', 'aborted'].map(v => ({ value: v, label: v }))]}
                  />
                  <CSelect
                    label="Priority"
                    value={c.priorityFilter}
                    onChange={c.setPriority}
                    width={120}
                    options={[{ value: 'all', label: 'Any' }, { value: 'high', label: 'High' }, { value: 'normal', label: 'Normal' }, { value: 'low', label: 'Low' }]}
                  />
                  <Button size="sm" kind="ghost" onClick={c.refresh}>Refresh</Button>
                  <span className="num ml-auto whitespace-nowrap text-[12px]" style={{ color: 'var(--c-muted)' }}>{c.total} in range</span>
                  {c.total > PAGE_SIZE && (
                    <div className="flex items-center gap-1">
                      <span className="num mr-1 whitespace-nowrap text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
                        {c.offset + 1}–{Math.min(c.offset + PAGE_SIZE, c.total)}
                      </span>
                      <Button size="sm" kind="ghost" disabled={c.offset === 0} onClick={() => c.setOffset(Math.max(0, c.offset - PAGE_SIZE))}>
                        Prev
                      </Button>
                      <Button size="sm" kind="ghost" disabled={c.offset + PAGE_SIZE >= c.total} onClick={() => c.setOffset(c.offset + PAGE_SIZE)}>
                        Next
                      </Button>
                    </div>
                  )}
                </div>

                {c.error && (
                  <InlineNotification kind="error" lowContrast title="Could not load workflows" subtitle={c.error} hideCloseButton />
                )}

                <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
                  <div className="xl:col-span-3">
                    <TableContainer title={`${c.total} workflows`} description={c.total > PAGE_SIZE ? `page ${Math.floor(c.offset / PAGE_SIZE) + 1} · click a row to open` : "click a row to open"}>
                      <Table size="sm" useZebraStyles>
                        <TableHead>
                          <TableRow>
                            <TableHeader>Status</TableHeader>
                            <TableHeader>Workflow</TableHeader>
                            <TableHeader>Prio</TableHeader>
                            <TableHeader>Created</TableHeader>
                            <TableHeader>Started</TableHeader>
                            <TableHeader className="text-right">Duration</TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {c.workflows.map(w => (
                            <TableRow key={w.id} onClick={() => c.select(w.id)} style={{ cursor: 'pointer', background: w.id === c.selectedId ? 'var(--c-surface-2)' : undefined }}>
                              <TableCell><CTag status={w.status} /></TableCell>
                              <TableCell>
                                <div className="flex items-center gap-2 text-[12.5px]">
                                  {w.name}
                                  {c.pausedMode(w.name) && (
                                    <Tag type="purple" size="sm">paused · {c.pausedMode(w.name)}</Tag>
                                  )}
                                </div>
                                <div className="mono text-[10.5px]" style={{ color: 'var(--c-muted)' }}>{w.id}</div>
                              </TableCell>
                              <TableCell className="text-[12px]">{w.priority === 10 ? 'high' : w.priority === 0 ? 'low' : 'normal'}</TableCell>
                              <TableCell className="num whitespace-nowrap text-[12px]">{fmtCompact(w.createdAt)}</TableCell>
                              <TableCell className="num whitespace-nowrap text-[12px]">{w.startedAt ? fmtCompact(w.startedAt) : '—'}</TableCell>
                              <TableCell className="num text-right text-[12px]">{formatDuration(durationOf(w))}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  </div>
                  <div className="xl:col-span-2 space-y-[var(--gap-section)]">
                    {c.selected && (
                      <>
                        <Tile style={{ padding: 0 }}>
                          <div className="border-b px-4 py-2" style={{ borderColor: 'var(--c-border)' }}>
                            <span className="text-[11px] uppercase tracking-[0.06em]" style={{ color: 'var(--c-muted)' }}>Selected</span>
                          </div>
                          <div className="px-4 py-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="truncate text-[15px] font-semibold" title={c.selected.name}>{c.selected.name}</div>
                                <div className="mono mt-0.5 text-[11px]" style={{ color: 'var(--c-muted)' }}>{c.selected.id}</div>
                              </div>
                              <CTag status={c.selected.status} />
                            </div>
                            <div className="mt-3 flex items-center gap-2">
                              <Button size="sm" kind="primary" disabled title="Read-only console — retry from the ai-core UI or the worker">Retry</Button>
                              <Button size="sm" kind="tertiary" disabled title="Read-only console — clone from the ai-core UI">Clone</Button>
                              <a href="?view=detail" className="text-[12px]" style={{ color: 'var(--c-accent)' }}>Open detail →</a>
                            </div>
                          </div>
                        </Tile>
                        <Tile style={{ padding: 0 }}>
                          <div className="border-b px-4 py-2" style={{ borderColor: 'var(--c-border)' }}><span className="text-[13px] font-semibold">Steps</span></div>
                          <StepsList steps={c.steps} compact />
                        </Tile>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            {view === 'detail' && c.selected && (
              <div className="space-y-[var(--gap-section)]">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h1 className="truncate text-[24px] font-normal leading-tight">{c.selected.name}</h1>
                      <CTag status={c.selected.status} />
                      {c.pausedMode(c.selected.name) && (
                        <Tag type="purple" size="sm">paused · {c.pausedMode(c.selected.name)}</Tag>
                      )}
                    </div>
                    <div className="mono mt-1 text-[12px]" style={{ color: 'var(--c-muted)' }}>
                      {c.selected.id} · trace {c.selected.traceId ?? '—'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" kind="primary" disabled title="Read-only console — retry from the ai-core UI or the worker">Retry</Button>
                    <Button size="sm" kind="tertiary" disabled title="Read-only console — clone from the ai-core UI">Clone</Button>
                    <span className="text-[11px]" style={{ color: 'var(--c-muted)' }}>read-only</span>
                  </div>
                </div>

                {c.selected.status === 'failed' && (
                  <InlineNotification kind="error" lowContrast title="Step failed" subtitle={c.selected.statusMessages} hideCloseButton />
                )}

                <div className="grid grid-cols-2 gap-px lg:grid-cols-4" style={{ background: 'var(--c-border)' }}>
                  {[
                    ['Created', fmtCompact(c.selected.createdAt)],
                    ['Started', fmtCompact(c.selected.startedAt)],
                    ['Duration', formatDuration(durationOf(c.selected))],
                    ['Retries', String(c.selected.retryCount)],
                  ].map(([k, v]) => (
                    <div key={k} className="px-3 py-2" style={{ background: 'var(--c-surface)' }}>
                      <div className="text-[10.5px] uppercase tracking-[0.06em]" style={{ color: 'var(--c-muted)' }}>{k}</div>
                      <div className="num mt-0.5 text-[13px]">{v}</div>
                    </div>
                  ))}
                </div>

                <div>
                  <div>
                    <Tile style={{ padding: 0, minHeight: 380 }}>
                      <Tabs selectedIndex={tabIdx} onChange={({ selectedIndex }) => setTabIdx(selectedIndex)}>
                        <TabList aria-label="Workflow detail tabs">
                          <Tab>Steps ({c.steps.length})</Tab>
                          <Tab>Trace ({c.related.length + 1})</Tab>
                          <Tab>Data</Tab>
                        </TabList>
                        <TabPanels>
                          <TabPanel>
                            <div className="flex items-center justify-between border-b hairline px-3 py-1.5">
                              <span className="num text-[11px] muted">{c.steps.length} steps</span>
                              <div className="flex items-center gap-0.5 border border-[var(--c-border)] p-0.5">
                                {(['table', 'per-step'] as const).map(m => (
                                  <button
                                    key={m}
                                    onClick={() => setStepMode(m)}
                                    className="px-2 py-0.5 text-[11px]"
                                    style={{
                                      background: stepMode === m ? 'var(--c-surface-3)' : 'transparent',
                                      color: stepMode === m ? 'var(--c-text)' : 'var(--c-muted)',
                                    }}
                                  >
                                    {m === 'table' ? 'Table' : 'Per step'}
                                  </button>
                                ))}
                              </div>
                            </div>
                            {stepMode === 'table'
                              ? <StepsList steps={c.steps} />
                              : (() => {
                                const all = c.logsOf(c.selected!.id)
                                const stepNames = new Set(c.steps.map(st => st.stepName))
                                // Logs with no step association are workflow-level events
                                // (ai-core renders them in their own panel).
                                const events = all.filter(l => !l.stepName || !stepNames.has(l.stepName))
                                return (
                                  <PerStepView
                                    steps={c.steps}
                                    seed={c.selected!.initialData ?? {}}
                                    seedKnown={c.selected!.initialData != null}
                                    events={events}
                                    logsFor={st => all.filter(l => l.stepId === st.id || l.stepName === st.stepName)}
                                  />
                                )
                              })()}
                          </TabPanel>
                          <TabPanel>
                            <TraceWaterfall
                              groups={[
                                { workflow: c.selected, steps: c.steps },
                                ...c.related.map(w => ({ workflow: w, steps: c.stepsOf(w.id) })),
                              ]}
                            />
                            <div className="border-t hairline">
                              <TableContainer title={`Workflows in this trace (${c.related.length + 1})`}>
                                <Table size="sm" useZebraStyles>
                                  <TableHead>
                                    <TableRow>
                                      <TableHeader>Name</TableHeader>
                                      <TableHeader>Status</TableHeader>
                                      <TableHeader className="text-right">Duration</TableHeader>
                                      <TableHeader>Started</TableHeader>
                                    </TableRow>
                                  </TableHead>
                                  <TableBody>
                                    {[c.selected, ...c.related].filter(Boolean).map(w => (
                                      <TableRow
                                        key={w!.id}
                                        onClick={() => w!.id !== c.selected?.id && c.select(w!.id)}
                                        style={{ cursor: w!.id === c.selected?.id ? 'default' : 'pointer' }}
                                      >
                                        <TableCell className="text-[12.5px]">
                                          {w!.name}
                                          {w!.id === c.selected?.id && (
                                            <span className="ml-1.5 text-[10.5px]" style={{ color: 'var(--c-muted)' }}>(this)</span>
                                          )}
                                        </TableCell>
                                        <TableCell><CTag status={w!.status} /></TableCell>
                                        <TableCell className="num text-right text-[12px]">{formatDuration(durationOf(w!))}</TableCell>
                                        <TableCell className="num text-[12px]">{w!.startedAt ? fmtCompact(w!.startedAt) : '—'}</TableCell>
                                      </TableRow>
                                    ))}
                                  </TableBody>
                                </Table>
                              </TableContainer>
                            </div>
                          </TabPanel>
                          <TabPanel>
                            <WorkflowDataPanel
                              initial={c.selected.initialData}
                              current={c.selected.data}
                              initialKnown={c.selected.initialData != null}
                              finishedAt={c.selected.finishedAt}
                            />
                          </TabPanel>
                        </TabPanels>
                      </Tabs>
                    </Tile>
                  </div>
                </div>
              </div>
            )}

          </Theme>
        </main>
      </div>
    </div>
  )
}
