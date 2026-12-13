import { useMemo, useState } from 'react'
import { Header, HeaderName, HeaderGlobalBar, HeaderGlobalAction, Theme, Tile, Tag, Button, Tabs, TabList, Tab, TabPanels, TabPanel, Table, TableHead, TableRow, TableHeader, TableBody, TableCell, TableContainer, Search, InlineNotification } from '@carbon/react'
import { Activity, Branch, Dashboard, DataVis_1, List, Settings, Notification, UserAvatar } from '@carbon/icons-react'
import { useConsole } from '../lib/store'
import { durationOf } from '../lib/types'
import { fmtCompact, formatDuration, pct } from '../lib/format'
import { CodeBlock, DateRange, LogList, RelatedWorkflows, StepsList, TraceWaterfall } from '../components/blocks'
import { ActivityBars, DurationBars, StatusDonut, usePalette } from '../components/charts'
import type { View } from './SaasConsole'

// Carbon Tag accepts: green, red, blue, magenta, purple, teal, cyan, gray,
// cool-gray, warm-gray, high-contrast, outline.
const STATUS_TAG: Record<string, 'green' | 'red' | 'blue' | 'warm-gray' | 'gray' | 'outline' | 'purple'> = {
  completed: 'green', failed: 'red', running: 'blue', waiting: 'warm-gray',
  retry: 'purple', pending: 'outline', aborted: 'gray',
}

function CTag({ status }: { status: string }) {
  return <Tag type={STATUS_TAG[status] ?? 'gray'} size="sm">{status}</Tag>
}

const TAB_ORDER = ['steps', 'logs', 'trace', 'data']

export function CarbonConsole({ view, tab: initialTab = 'steps' }: { view: View; tab?: string }) {
  const c = useConsole()
  const p = usePalette()
  const [tabIdx, setTabIdx] = useState(Math.max(0, TAB_ORDER.indexOf(initialTab)))

  const counts = useMemo(() => ([
    { status: 'completed', count: c.stats.byStatus.completed ?? 0, color: p.ok },
    { status: 'failed', count: c.stats.byStatus.failed ?? 0, color: p.danger },
    { status: 'running', count: c.stats.byStatus.running ?? 0, color: p.info },
    { status: 'waiting', count: (c.stats.byStatus.waiting ?? 0) + (c.stats.byStatus.retry ?? 0), color: p.warn },
  ]), [c.stats, p])

  const navItems: { id: View; label: string; Icon: typeof Dashboard }[] = [
    { id: 'dashboard', label: 'Overview', Icon: Dashboard },
    { id: 'browser', label: 'Workflows', Icon: List },
    { id: 'trace', label: 'Traces', Icon: Branch },
  ]

  const rows = c.workflows.slice(0, 40)

  return (
    <div className="min-h-screen" style={{ background: 'var(--c-bg)' }}>
      <Header aria-label="durable-workflow-engine">
        <HeaderName href="#" prefix="IBM">
          durable-workflow-engine <span style={{ opacity: 0.6, fontWeight: 400 }}>console</span>
        </HeaderName>
        <HeaderGlobalBar>
          <HeaderGlobalAction aria-label="Activity"><Activity size={20} /></HeaderGlobalAction>
          <HeaderGlobalAction aria-label="Notifications"><Notification size={20} /></HeaderGlobalAction>
          <HeaderGlobalAction aria-label="Account"><UserAvatar size={20} /></HeaderGlobalAction>
        </HeaderGlobalBar>
      </Header>

      <div className="flex" style={{ paddingTop: 48 }}>
        {/* rail */}
        <aside className="w-[240px] shrink-0 border-r" style={{ background: 'var(--c-sidebar)', borderColor: 'var(--c-border)', minHeight: 'calc(100vh - 48px)' }}>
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

          <div className="mt-4 border-t px-4 py-3" style={{ borderColor: 'var(--c-border)' }}>
            <div className="mb-1 flex items-center justify-between text-[11px]" style={{ color: 'var(--c-muted)' }}>
              <span>Queue health</span><span className="num">{(c.stats.successRate * 100).toFixed(0)}%</span>
            </div>
            <div className="h-1.5 w-full" style={{ background: 'var(--c-surface-3)' }}>
              <div className="h-full" style={{ width: `${c.stats.successRate * 100}%`, background: 'var(--c-ok)' }} />
            </div>
            <div className="mt-3 space-y-1 text-[11.5px]" style={{ color: 'var(--c-muted)' }}>
              <div className="flex justify-between"><span>Active</span><span className="num" style={{ color: 'var(--c-text)' }}>{c.stats.active}</span></div>
              <div className="flex justify-between"><span>Failed</span><span className="num" style={{ color: 'var(--c-danger)' }}>{c.stats.failed}</span></div>
              <div className="flex justify-between"><span>Total</span><span className="num" style={{ color: 'var(--c-text)' }}>{c.ds.workflows.length}</span></div>
            </div>
          </div>

          <div className="border-t px-4 py-3 text-[11px]" style={{ borderColor: 'var(--c-border)', color: 'var(--c-muted)' }}>
            <div className="flex items-center gap-2"><Settings size={14} /> Connection</div>
            <div className="mt-1.5 flex items-center gap-1.5">
              <span className="dot" style={{ background: 'var(--c-ok)' }} /> postgres · 8 tables
            </div>
            <div className="mt-1.5 flex items-center gap-1.5">
              <span className="dot" style={{ background: c.mode === 'live' ? 'var(--c-ok)' : 'var(--c-faint)' }} />
              source: <span style={{ color: 'var(--c-text)' }}>{c.mode}</span>
            </div>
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
                  <DateRange
                    from={c.from.toISOString().slice(0, 10)} to={c.to.toISOString().slice(0, 10)}
                    activePreset={c.preset} onPreset={c.setPreset} onApply={(f, t) => c.setRange(f, t)}
                  />
                </div>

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

                <div className="grid grid-cols-1 gap-[var(--gap-section)] xl:grid-cols-3">
                  <div className="xl:col-span-2">
                    <TableContainer title="Recent runs" description={`${c.workflows.length} workflows in range`}>
                      <Table size="sm" useZebraStyles aria-label="Recent runs">
                        <TableHead>
                          <TableRow>
                            <TableHeader>Status</TableHeader>
                            <TableHeader>Workflow</TableHeader>
                            <TableHeader>Created</TableHeader>
                            <TableHeader>Duration</TableHeader>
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
                              <TableCell className="num text-[12px]">{fmtCompact(w.createdAt)}</TableCell>
                              <TableCell className="num text-[12px]">{formatDuration(durationOf(w))}</TableCell>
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
                  <div style={{ width: 260 }}>
                    <Search size="sm" labelText="Search workflows" placeholder="Filter by name or id" value={c.name} onChange={e => c.setName(e.target.value)} />
                  </div>
                  <DateRange from={c.from.toISOString().slice(0, 10)} to={c.to.toISOString().slice(0, 10)} activePreset={c.preset} onPreset={c.setPreset} onApply={(f, t) => c.setRange(f, t)} />
                  <span className="num ml-auto text-[12px]" style={{ color: 'var(--c-muted)' }}>{c.workflows.length} in range</span>
                </div>

                <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
                  <div className="xl:col-span-3">
                    <TableContainer title={`${c.workflows.length} workflows`} description="click a row to open">
                      <Table size="sm" useZebraStyles>
                        <TableHead>
                          <TableRow>
                            <TableHeader>Status</TableHeader>
                            <TableHeader>Workflow</TableHeader>
                            <TableHeader>Prio</TableHeader>
                            <TableHeader>Created</TableHeader>
                            <TableHeader>Duration</TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {c.workflows.slice(0, 11).map(w => (
                            <TableRow key={w.id} onClick={() => c.select(w.id)} style={{ cursor: 'pointer', background: w.id === c.selectedId ? 'var(--c-surface-2)' : undefined }}>
                              <TableCell><CTag status={w.status} /></TableCell>
                              <TableCell>
                                <div className="text-[12.5px]">{w.name}</div>
                                <div className="mono text-[10.5px]" style={{ color: 'var(--c-muted)' }}>{w.id}</div>
                              </TableCell>
                              <TableCell className="text-[12px]">{w.priority === 10 ? 'high' : w.priority === 0 ? 'low' : 'normal'}</TableCell>
                              <TableCell className="num text-[12px]">{fmtCompact(w.createdAt)}</TableCell>
                              <TableCell className="num text-[12px]">{formatDuration(durationOf(w))}</TableCell>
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
                              <Button size="sm" kind="primary">Retry</Button>
                              <Button size="sm" kind="tertiary">Clone</Button>
                              <a href="?v=b&view=detail" className="text-[12px]" style={{ color: 'var(--c-accent)' }}>Open detail →</a>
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
                    </div>
                    <div className="mono mt-1 text-[12px]" style={{ color: 'var(--c-muted)' }}>
                      {c.selected.id} · trace {c.selected.traceId ?? '—'}
                    </div>
                  </div>
                  <div className="flex gap-2"><Button size="sm" kind="primary">Retry</Button><Button size="sm" kind="tertiary">Clone</Button></div>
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

                <div className="grid grid-cols-1 gap-[var(--gap-section)] xl:grid-cols-3">
                  <div className="xl:col-span-2">
                    <Tile style={{ padding: 0, minHeight: 440 }}>
                      <Tabs selectedIndex={tabIdx} onChange={({ selectedIndex }) => setTabIdx(selectedIndex)}>
                        <TabList aria-label="Workflow detail tabs">
                          <Tab>Steps ({c.steps.length})</Tab>
                          <Tab>Logs ({c.logsOf(c.selected.id).length})</Tab>
                          <Tab>Trace ({c.related.length + 1})</Tab>
                          <Tab>Data</Tab>
                        </TabList>
                        <TabPanels>
                          <TabPanel><StepsList steps={c.steps} /></TabPanel>
                          <TabPanel><LogList logs={c.logsOf(c.selected.id)} maxHeight={420} /></TabPanel>
                          <TabPanel>
                            <TraceWaterfall groups={[{ workflow: c.selected, steps: c.steps }, ...c.related.map(w => ({ workflow: w, steps: c.stepsOf(w.id) }))]} />
                          </TabPanel>
                          <TabPanel>
                            <div className="grid gap-4 p-4 md:grid-cols-2">
                              <CodeBlock title="data" value={c.selected.data} />
                              <CodeBlock title="initialData" value={c.selected.initialData} />
                            </div>
                          </TabPanel>
                        </TabPanels>
                      </Tabs>
                    </Tile>
                  </div>

                  <div className="space-y-[var(--gap-section)]">
                    <TableContainer title="Trace siblings" description={`${c.related.length + 1} workflows share this trace`}>
                      <Table size="sm" useZebraStyles>
                        <TableHead>
                          <TableRow><TableHeader>Name</TableHeader><TableHeader>Status</TableHeader><TableHeader>Duration</TableHeader></TableRow>
                        </TableHead>
                        <TableBody>
                          {c.related.map(w => (
                            <TableRow key={w.id} onClick={() => c.select(w.id)} style={{ cursor: 'pointer' }}>
                              <TableCell className="text-[12px]">{w.name}</TableCell>
                              <TableCell><CTag status={w.status} /></TableCell>
                              <TableCell className="num text-[12px]">{formatDuration(durationOf(w))}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>

                    <Tile style={{ padding: 0 }}>
                      <div className="border-b px-4 py-2" style={{ borderColor: 'var(--c-border)' }}>
                        <span className="text-[13px] font-semibold">Recent events</span>
                      </div>
                      <LogList logs={c.logsOf(c.selected.id).slice(-8)} maxHeight={240} compact />
                    </Tile>
                  </div>
                </div>
              </div>
            )}

            {view === 'trace' && (
              <div className="space-y-[var(--gap-section)]">
                <div>
                  <h1 className="text-[24px] font-normal leading-tight">Trace</h1>
                  <p className="mono text-[12px]" style={{ color: 'var(--c-muted)' }}>{c.selected?.traceId}</p>
                </div>
                <Tile style={{ padding: 0 }}>
                  <div className="border-b px-4 py-2.5" style={{ borderColor: 'var(--c-border)' }}>
                    <span className="text-[14px] font-semibold">Span waterfall</span>
                  </div>
                  {c.selected && (
                    <TraceWaterfall groups={[{ workflow: c.selected, steps: c.steps }, ...c.related.map(w => ({ workflow: w, steps: c.stepsOf(w.id) }))]} />
                  )}
                </Tile>
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
                  <div className="xl:col-span-3">
                    <TableContainer title="Workflows in trace">
                      <Table size="sm" useZebraStyles>
                        <TableHead>
                          <TableRow>
                            <TableHeader>Name</TableHeader><TableHeader>Status</TableHeader>
                            <TableHeader>Duration</TableHeader><TableHeader>Started</TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {[c.selected, ...c.related].filter(Boolean).map(w => (
                            <TableRow key={w!.id}>
                              <TableCell className="text-[12.5px]">{w!.name}</TableCell>
                              <TableCell><CTag status={w!.status} /></TableCell>
                              <TableCell className="num text-[12px]">{formatDuration(durationOf(w!))}</TableCell>
                              <TableCell className="num text-[12px]">{w!.startedAt ? fmtCompact(w!.startedAt) : '—'}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  </div>
                  <div className="xl:col-span-2">
                    <Tile style={{ padding: 0 }}>
                      <div className="border-b px-4 py-2" style={{ borderColor: 'var(--c-border)' }}><span className="text-[13px] font-semibold">Event tail</span></div>
                      <LogList logs={[...c.logsOf(c.selectedId), ...c.related.flatMap(w => c.logsOf(w.id))].sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp)).slice(0, 12)} maxHeight={320} compact />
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
