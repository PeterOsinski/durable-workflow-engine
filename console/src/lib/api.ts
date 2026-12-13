/**
 * Data seam for the console.
 *
 * Today the console renders from `mock.ts` (deterministic, no database needed) so
 * the three layout variants can be reviewed side by side. The shapes returned here
 * are exactly durable-workflow-engine's storage types, so switching to a live
 * backend is an implementation swap, not a UI rewrite.
 *
 * Wiring a real backend (next step):
 *   1. run a small read-only HTTP service next to the engine that exposes
 *        GET /api/stats?from&to
 *        GET /api/workflows?status&name&from&to&limit&offset
 *        GET /api/workflows/:id            (instance + steps + logs)
 *        GET /api/traces/:traceId          (all workflows sharing a trace)
 *   2. set VITE_API_BASE=http://localhost:PORT when starting the console
 *   3. implement `fetchDataset` below against those endpoints
 *
 * The engine already exposes the needed reads on WorkflowStorage:
 *   listWorkflows(options), getWorkflowInstancesByTraceId(traceId),
 *   getStepInstances(workflowId), and the log writer's query store.
 */
import { buildDataset } from './mock'
import type { Dataset } from './types'

export const API_BASE = import.meta.env.VITE_API_BASE as string | undefined
export const USE_MOCK = !API_BASE

export async function fetchDataset(): Promise<Dataset> {
  if (!API_BASE) return buildDataset()

  // Placeholder for the live adapter; kept explicit so the shape stays honest.
  const [workflows, steps, logs] = await Promise.all([
    fetch(`${API_BASE}/workflows?limit=500`).then(r => r.json()),
    fetch(`${API_BASE}/steps?limit=2000`).then(r => r.json()),
    fetch(`${API_BASE}/logs?limit=2000`).then(r => r.json()),
  ])
  return { workflows, steps, logs }
}
