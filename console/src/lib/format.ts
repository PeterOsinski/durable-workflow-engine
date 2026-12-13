export function formatDuration(ms?: number | null): string {
  if (ms === undefined || ms === null) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`
  const m = Math.floor(s / 60)
  const rs = Math.round(s % 60)
  if (m < 60) return `${m}m ${rs}s`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

export function fmtDate(d: Date | string | undefined | null): string {
  if (!d) return '—'
  const dt = typeof d === 'string' ? new Date(d) : d
  return dt.toLocaleString(undefined, {
    month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
}

export function fmtDateShort(d: Date | string): string {
  const dt = typeof d === 'string' ? new Date(d) : d
  return dt.toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

export function fmtDay(d: Date | string): string {
  const dt = typeof d === 'string' ? new Date(d) : d
  return dt.toLocaleDateString(undefined, { month: 'short', day: '2-digit' })
}

export function relative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))}s ago`
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`
  return `${Math.round(diff / 86_400_000)}d ago`
}

export function pct(n: number, d: number): string {
  if (!d) return '0%'
  return `${((n / d) * 100).toFixed(1)}%`
}

/** Compact stamp for dense tables: "13 Dec 23:17" (never wraps). */
export function fmtCompact(d: Date | string | undefined | null): string {
  if (!d) return '—'
  const dt = typeof d === 'string' ? new Date(d) : d
  const day = dt.getDate().toString().padStart(2, '0')
  const mon = dt.toLocaleString(undefined, { month: 'short' })
  const hh = dt.getHours().toString().padStart(2, '0')
  const mm = dt.getMinutes().toString().padStart(2, '0')
  return `${day} ${mon} ${hh}:${mm}`
}

/** HH:MM:SS for the log timeline. */
export function fmtClock(d: Date | string): string {
  const dt = typeof d === 'string' ? new Date(d) : d
  return dt.toLocaleTimeString(undefined, { hour12: false })
}
