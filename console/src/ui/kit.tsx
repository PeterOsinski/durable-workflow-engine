import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { STATUS_TONE, type WorkflowStatus } from '../lib/types'

export function Surface({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('surface', className)} {...rest}>{children}</div>
}

export function Section({
  title, subtitle, right, className, children,
}: { title: ReactNode; subtitle?: ReactNode; right?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <section className={cn('surface', className)}>
      <header
        className="flex items-start justify-between gap-3"
        style={{ padding: 'var(--pad-card)', paddingBottom: 10 }}
      >
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold tracking-[-0.01em]">{title}</h2>
          {subtitle && <p className="mt-0.5 text-[11.5px] muted">{subtitle}</p>}
        </div>
        {right && <div className="flex shrink-0 items-center gap-2">{right}</div>}
      </header>
      {children}
    </section>
  )
}

const STATUS_LABEL: Record<string, string> = {
  completed: 'completed', running: 'running', waiting: 'waiting', pending: 'pending',
  retry: 'retry', failed: 'failed', aborted: 'aborted',
}

export function StatusBadge({ status, className, dot = true }: { status: WorkflowStatus | string; className?: string; dot?: boolean }) {
  const tone = STATUS_TONE[status as WorkflowStatus] ?? 'neutral'
  return (
    <span className={cn('tone', `tone-${tone}`, className)} title={status}>
      {dot && <span className={cn('dot', status === 'running' && 'animate-pulse')} />}
      {STATUS_LABEL[status] ?? status}
    </span>
  )
}

export function PriorityBadge({ priority }: { priority?: number }) {
  const label = priority === undefined ? 'normal' : priority >= 10 ? 'high' : priority <= 0 ? 'low' : 'normal'
  return <span className="tone tone-neutral">{label}</span>
}

export function Button({
  children, variant = 'default', size = 'md', className, ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'outline' | 'ghost' | 'accent'; size?: 'sm' | 'md' }) {
  const base = 'inline-flex items-center justify-center gap-1.5 font-medium transition-colors disabled:opacity-50'
  const sizes = size === 'sm' ? 'h-7 px-2.5 text-[11.5px]' : 'h-8 px-3 text-[12.5px]'
  const variants: Record<string, string> = {
    default: 'text-[var(--c-text)] bg-[var(--c-surface-2)] border border-[var(--c-border)] hover:bg-[var(--c-surface-3)]',
    outline: 'text-[var(--c-text)] bg-transparent border border-[var(--c-border-strong)] hover:bg-[var(--c-surface-2)]',
    ghost: 'text-[var(--c-muted)] bg-transparent hover:bg-[var(--c-surface-2)] hover:text-[var(--c-text)]',
    accent: 'text-white bg-[var(--c-accent)] hover:opacity-90 border border-transparent',
  }
  return (
    <button className={cn(base, sizes, variants[variant], className)} style={{ borderRadius: 'var(--c-radius-sm)' }} {...rest}>
      {children}
    </button>
  )
}

export function Input({ className, ...rest }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'h-8 w-full bg-[var(--c-surface)] px-2.5 text-[12.5px] text-[var(--c-text)] outline-none',
        'border border-[var(--c-border)] placeholder:text-[var(--c-faint)]',
        'focus:border-[var(--c-accent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--c-accent)_18%,transparent)]',
        className,
      )}
      style={{ borderRadius: 'var(--c-radius-sm)' }}
      {...rest}
    />
  )
}

export function Select({ className, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'h-8 bg-[var(--c-surface)] px-2 pr-7 text-[12.5px] text-[var(--c-text)] outline-none',
        'border border-[var(--c-border)] focus:border-[var(--c-accent)]',
        className,
      )}
      style={{ borderRadius: 'var(--c-radius-sm)' }}
      {...rest}
    >
      {children}
    </select>
  )
}

export function Kpi({
  label, value, sub, trend, tone = 'neutral', spark,
}: { label: string; value: ReactNode; sub?: ReactNode; trend?: { dir: 'up' | 'down'; label: string }; tone?: string; spark?: ReactNode }) {
  const trendTone = trend?.dir === 'up' ? 'var(--c-ok)' : 'var(--c-danger)'
  return (
    <div className="surface flex flex-col justify-between gap-2" style={{ padding: 'var(--pad-card)' }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-[0.04em] muted">{label}</span>
        {trend && (
          <span className="num text-[11px] font-semibold" style={{ color: trendTone }}>
            {trend.dir === 'up' ? '▲' : '▼'} {trend.label}
          </span>
        )}
      </div>
      <div className="flex items-end justify-between gap-2">
        <span className="num text-[24px] font-semibold leading-none tracking-[-0.02em]" style={{ color: tone === 'neutral' ? undefined : `var(--c-${tone})` }}>
          {value}
        </span>
        {spark && <div className="h-7 w-16 shrink-0">{spark}</div>}
      </div>
      {sub && <div className="text-[11px] muted">{sub}</div>}
    </div>
  )
}

export function Tabs({
  tabs, active, onChange, className,
}: { tabs: { id: string; label: string; count?: number }[]; active: string; onChange: (id: string) => void; className?: string }) {
  return (
    <div className={cn('flex items-center gap-0.5 border-b hairline', className)}>
      {tabs.map(t => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            'relative -mb-px px-3 py-2 text-[12.5px] font-medium transition-colors',
            active === t.id ? 'text-[var(--c-text)]' : 'text-[var(--c-muted)] hover:text-[var(--c-text)]',
          )}
        >
          {t.label}
          {t.count !== undefined && <span className="num ml-1.5 text-[11px] faint">{t.count}</span>}
          {active === t.id && <span className="absolute inset-x-1 -bottom-px h-[2px] bg-[var(--c-accent)]" />}
        </button>
      ))}
    </div>
  )
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-10 text-center">
      <div className="text-[13px] font-medium">{title}</div>
      {hint && <div className="text-[11.5px] muted">{hint}</div>}
    </div>
  )
}

export function Meter({ value, max, tone = 'accent' }: { value: number; max: number; tone?: string }) {
  const pctVal = max ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="h-1.5 w-full overflow-hidden bg-[var(--c-surface-3)]" style={{ borderRadius: 999 }}>
      <div className="h-full" style={{ width: `${pctVal}%`, background: `var(--c-${tone})`, borderRadius: 999 }} />
    </div>
  )
}
