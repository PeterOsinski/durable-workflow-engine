import { useEffect, useState } from 'react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import type { ActivityPoint } from '../lib/types'
import { fmtDay } from '../lib/format'

/** Read the active variant's CSS tokens so charts inherit the theme. */
export function usePalette() {
  const [p, setP] = useState({
    ok: '#067647', danger: '#b42318', info: '#175cd3', warn: '#b54708',
    accent: '#4f46e5', muted: '#98a2b3', grid: '#eceff3', text: '#667085', surface: '#fff',
  })
  useEffect(() => {
    const el = document.getElementById('app-root') ?? document.documentElement
    const s = getComputedStyle(el)
    const v = (n: string, f: string) => (s.getPropertyValue(n) || f).trim()
    setP({
      ok: v('--c-ok', '#067647'),
      danger: v('--c-danger', '#b42318'),
      info: v('--c-info', '#175cd3'),
      warn: v('--c-warn', '#b54708'),
      accent: v('--c-accent', '#4f46e5'),
      muted: v('--c-faint', '#98a2b3'),
      grid: v('--c-chart-grid', '#eceff3'),
      text: v('--c-muted', '#667085'),
      surface: v('--c-surface', '#fff'),
    })
  }, [])
  return p
}

function TipBox({ active, payload, label }: any) {
  if (!active || !payload?.length) return null
  return (
    <div className="chart-tooltip">
      <div className="mb-1 font-semibold">{fmtDay(label)}</div>
      {payload.filter((e: any) => e.value > 0).map((e: any) => (
        <div key={e.dataKey} className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 capitalize" style={{ color: e.color }}>
            <span className="dot" style={{ background: e.color }} />
            {e.dataKey}
          </span>
          <span className="num font-semibold">{e.value}</span>
        </div>
      ))}
    </div>
  )
}

export function ActivityArea({ data, height = 220 }: { data: ActivityPoint[]; height?: number }) {
  const p = usePalette()
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
          <defs>
            {[['completed', p.ok], ['failed', p.danger], ['running', p.info], ['waiting', p.warn]].map(([k, c]) => (
              <linearGradient key={k} id={`g-${k}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={c} stopOpacity={0.35} />
                <stop offset="100%" stopColor={c} stopOpacity={0.02} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid stroke={p.grid} vertical={false} />
          <XAxis dataKey="day" tick={{ fontSize: 10, fill: p.text }} tickLine={false} axisLine={false}
            tickFormatter={(d) => fmtDay(d)} interval={Math.max(0, Math.floor(data.length / 7))} />
          <YAxis tick={{ fontSize: 10, fill: p.text }} tickLine={false} axisLine={false} width={38} />
          <Tooltip content={<TipBox />} cursor={{ stroke: p.grid }} />
          <Area type="monotone" dataKey="completed" stackId="1" stroke={p.ok} strokeWidth={1.5} fill={`url(#g-completed)`} />
          <Area type="monotone" dataKey="waiting" stackId="1" stroke={p.warn} strokeWidth={1.5} fill={`url(#g-waiting)`} />
          <Area type="monotone" dataKey="running" stackId="1" stroke={p.info} strokeWidth={1.5} fill={`url(#g-running)`} />
          <Area type="monotone" dataKey="failed" stackId="1" stroke={p.danger} strokeWidth={1.5} fill={`url(#g-failed)`} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

export function ActivityBars({ data, height = 240, stacked = true }: { data: ActivityPoint[]; height?: number; stacked?: boolean }) {
  const p = usePalette()
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 6, right: 8, left: -18, bottom: 0 }} barCategoryGap={2}>
          <CartesianGrid stroke={p.grid} vertical={false} />
          <XAxis dataKey="day" tick={{ fontSize: 10, fill: p.text }} tickLine={false} axisLine={false}
            tickFormatter={(d) => fmtDay(d)} interval={Math.max(0, Math.floor(data.length / 8))} />
          <YAxis tick={{ fontSize: 10, fill: p.text }} tickLine={false} axisLine={false} width={38} />
          <Tooltip content={<TipBox />} cursor={{ fill: p.grid, fillOpacity: 0.4 }} />
          <Bar dataKey="completed" stackId={stacked ? 'a' : undefined} fill={p.ok} />
          <Bar dataKey="waiting" stackId={stacked ? 'a' : undefined} fill={p.warn} />
          <Bar dataKey="running" stackId={stacked ? 'a' : undefined} fill={p.info} />
          <Bar dataKey="failed" stackId={stacked ? 'a' : undefined} fill={p.danger} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

export function StatusDonut({
  counts, height = 190, donut = true,
}: { counts: { status: string; count: number; color: string }[]; height?: number; donut?: boolean }) {
  const total = counts.reduce((s, c) => s + c.count, 0)
  return (
    <div className="relative" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={counts} dataKey="count" nameKey="status" innerRadius={donut ? '62%' : 0} outerRadius="88%"
            paddingAngle={donut ? 2 : 0} stroke="none" startAngle={90} endAngle={-270}
          >
            {counts.map(c => <Cell key={c.status} fill={c.color} />)}
          </Pie>
          <Tooltip content={({ active, payload }: any) =>
            active && payload?.length ? (
              <div className="chart-tooltip">
                <span className="capitalize">{payload[0].name}</span>: <b>{payload[0].value}</b>
              </div>
            ) : null} />
        </PieChart>
      </ResponsiveContainer>
      {donut && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="num text-[22px] font-semibold leading-none">{total}</span>
          <span className="mt-1 text-[10px] uppercase tracking-wide muted">runs</span>
        </div>
      )}
    </div>
  )
}

export function Spark({ values, tone = 'var(--c-ok)', height = 28 }: { values: number[]; tone?: string; height?: number }) {
  const data = values.map((v, i) => ({ i, v }))
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 3, right: 2, left: 2, bottom: 3 }}>
          <Line type="monotone" dataKey="v" stroke={tone} strokeWidth={1.6} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

export function DurationBars({ buckets, height = 130 }: { buckets: { label: string; count: number }[]; height?: number }) {
  const p = usePalette()
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={buckets} layout="vertical" margin={{ top: 2, right: 12, left: 4, bottom: 2 }}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="label" width={44} tick={{ fontSize: 10, fill: p.text }} tickLine={false} axisLine={false} />
          <Tooltip content={({ active, payload, label }: any) =>
            active && payload?.length ? (
              <div className="chart-tooltip">{label}: <b>{payload[0].value}</b></div>
            ) : null} />
          <Bar dataKey="count" fill={p.accent} radius={[0, 3, 3, 0]} barSize={11} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
