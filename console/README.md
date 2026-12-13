# Workflow console

An **optional** read-only console for `durable-workflow-engine`. It is not part of
the published package (`files` in the root `package.json` only ships `dist`), and
nothing here is required to run workflows.

It mirrors the two screens that matter operationally from ai-core's `apps/ui`:

| Screen | What it mirrors |
|---|---|
| **Dashboard** | Tender/document status overview: KPI row, activity over a selectable date range, status breakdown, duration profile, recent runs table |
| **Workflow browser** | `WorkflowsMailbox.vue`: list + detail two-pane, status/name filters, pagination, per-run steps and logs |
| **Trace** | `WorkflowTraceList.vue` plus a waterfall: every workflow sharing a `traceId`, positioned on one time axis |

## Run it

```bash
cd console
npm install
npm run dev          # http://localhost:5177
```

Three layout variants are mounted side by side and switch with query params:

| Variant | Look | URL |
|---|---|---|
| **A** | shadcn / ReUI-style SaaS: light sidebar shell, KPI cards, stacked-area activity chart | `http://localhost:5177/?v=a&view=dashboard` |
| **B** | IBM Carbon: UIShell header, squared tiles, Carbon `DataTable`/`Tag`/`Tabs`, IBM Plex | `http://localhost:5177/?v=b&view=dashboard` |
| **C** | Command centre: dark, dense, three-pane, live feed, 90-day density heatmap | `http://localhost:5177/?v=c&view=dashboard` |

`view` accepts `dashboard`, `browser`, `detail`, `trace`.

Screenshots of every variant × view:

```bash
npm run shots        # writes console/shots/*.png via Playwright
```

## Data

Out of the box the console renders a deterministic mock dataset (`src/lib/mock.ts`)
whose shapes are the engine's own `WorkflowInstance`, `StepInstance` and
`WorkflowLogEntry` types — no database required, and screenshots are stable.

`src/lib/api.ts` is the seam for a live backend: set `VITE_API_BASE` and implement
the four read endpoints described there. The engine already exposes the reads:
`listWorkflows`, `getWorkflowInstancesByTraceId`, `getStepInstances` and the log
query store.

## Design notes

- All three variants share one set of blocks (`src/components`, `src/ui/kit.tsx`)
  and restyle them through semantic CSS variables (`--c-surface`, `--c-ok`, …)
  declared per variant in `src/index.css`. Variants differ in *layout*, not by
  duplicating components.
- Carbon's stylesheet is imported into a low-priority cascade layer. It is
  unlayered by default, and unlayered CSS outranks Tailwind's layered utilities,
  which silently breaks layout (element `h1`/`p`/`table` rules win). Keep the
  `@layer carbon` import.
- Charts are Recharts (the ReUI convention) reading their colours from the same
  CSS variables, so a variant's palette applies to charts for free.
