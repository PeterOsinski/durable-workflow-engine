// Shapes mirror durable-workflow-engine's storage types (src/workflow.ts, src/log-writer.ts),
// so the console can be pointed at a real API without reshaping anything.

export type WorkflowStatus =
  | 'pending' | 'running' | 'completed' | 'failed' | 'retry' | 'aborted' | 'waiting'

export type StepStatus = WorkflowStatus

export interface WorkflowInstance {
  id: string
  name: string
  status: WorkflowStatus
  data: Record<string, unknown>
  initialData?: Record<string, unknown>
  statusMessages?: string
  retryCount: number
  retryDelayMs: number
  customId?: string
  executeAfter?: string
  traceId?: string
  priority?: number
  leasedUntil?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
}

export interface StepInstance {
  id: string
  workflowId: string
  stepName: string
  status: StepStatus
  data: Record<string, unknown>
  statusMessages?: string
  retryCount: number
  orderIndex: number
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
}

export interface WorkflowLogEntry {
  id: string
  workflowId: string
  stepId?: string
  workflowName: string
  stepName?: string
  timestamp: string
  level: 'info' | 'error' | 'warn' | 'debug'
  message: string
  source?: 'step' | 'system'
  data?: Record<string, unknown>
  event?: string
}

export interface Dataset {
  workflows: WorkflowInstance[]
  steps: StepInstance[]
  logs: WorkflowLogEntry[]
}

export interface ActivityPoint {
  day: string
  completed: number
  failed: number
  running: number
  waiting: number
  aborted: number
}

export const STATUS_ORDER: WorkflowStatus[] = [
  'running', 'waiting', 'pending', 'retry', 'completed', 'failed', 'aborted',
]

export const STATUS_TONE: Record<WorkflowStatus, string> = {
  completed: 'ok',
  running: 'info',
  waiting: 'warn',
  retry: 'warn',
  pending: 'neutral',
  failed: 'danger',
  aborted: 'muted',
}

export function durationOf(w: { startedAt?: string; finishedAt?: string; createdAt: string }): number | null {
  const start = w.startedAt ?? w.createdAt
  if (!w.finishedAt) return null
  return new Date(w.finishedAt).getTime() - new Date(start).getTime()
}

export function priorityLabel(p?: number): string {
  if (p === undefined || p === null) return 'normal'
  if (p >= 10) return 'high'
  if (p <= 0) return 'low'
  return 'normal'
}
