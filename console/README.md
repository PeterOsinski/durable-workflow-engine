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
npm run dev          # http://localhost:5177  (mock data)
```

### Against the real database

The console reads through a small read-only API (`server/index.mjs`). Point it at
the same Postgres the worker writes to:

```bash
cd console
DATABASE_URL=postgres://user:pass@host:5432/db npm run api   # :5181
npm run dev:live                                             # :5177, VITE_API_BASE=:5181
```

Without `VITE_API_BASE` the console falls back to the mock dataset, so the UI
works with no database at all.

The API is read-only by design and adapts to schema version — it selects only the
columns that exist, because older databases predate additions such as
`initial_data`. It serves:

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | database name + version |
| `GET /api/bootstrap?from&to&limit&status&name` | workflows, their steps/logs, server-side stats and daily activity; also returns the database's own `{min,max}` data range |
| `GET /api/workflows/:id` | one workflow with its steps and logs |
| `GET /api/trace/:traceId` | every workflow sharing a trace, with steps |

In live mode the date range initialises to the **last 30 days of data in that
database**, not of wall-clock time — a database whose newest row is months old
still opens on a populated screen.

Two layout variants switch with query params:

| Variant | Look | URL |
|---|---|---|
| **A** | shadcn / ReUI-style SaaS: light sidebar shell, KPI cards, stacked-area activity chart | `http://localhost:5177/?v=a&view=dashboard` |
| **B** | IBM Carbon: UIShell header, squared tiles, Carbon `DataTable`/`Tag`/`Tabs`, IBM Plex | `http://localhost:5177/?v=b&view=dashboard` |

`view` accepts `dashboard`, `browser`, `detail`, `trace`. Detail tabs are
deep-linkable: `?view=detail&tab=logs|data|trace`.

Screenshots of every variant × view:

```bash
npm run shots        # writes console/shots/*.png via Playwright
```

## Data

`src/lib/store.tsx` is the only data layer; the UI never talks to HTTP directly.

- **mock** (`VITE_API_BASE` unset): a deterministic dataset from `src/lib/mock.ts`,
  shaped exactly like the engine's `WorkflowInstance` / `StepInstance` /
  `WorkflowLogEntry`. No database, stable screenshots.
- **live** (`VITE_API_BASE` set): `GET /api/bootstrap` on range/filter changes,
  `GET /api/workflows/:id` when a run is opened, `GET /api/trace/:traceId` for the
  trace view. Responses are cached per workflow, so switching runs is instant
  after the first load.

Both modes feed the same UI; the header shows which one is active (`live` / `mock`).

## Design notes

- Both variants share one set of blocks (`src/components`, `src/ui/kit.tsx`) and
  restyle them through semantic CSS variables (`--c-surface`, `--c-ok`, …)
  declared per variant in `src/index.css`. Variants differ in *layout*, not by
  duplicating components.
- Data-reading surfaces share one table definition (`.dtable`) and one spacing
  scale (`--pad-page`, `--pad-card`, `--row-h`, `--row-h-tight`), so A and B stay
  visually consistent while each keeps its own density.
- Dense tables use `table-layout: fixed` with explicit `colgroup` widths and
  ellipsis, so long workflow names and envelopes never push a column out of the
  card. Row content that matters (workflow name, id) is stacked, not squeezed
  inline.
- Carbon's stylesheet is imported into a low-priority cascade layer. It is
  unlayered by default, and unlayered CSS outranks Tailwind's layered utilities,
  which silently breaks layout (element `h1`/`p`/`table` rules win). Keep the
  `@layer carbon` import.
- Charts are Recharts (the ReUI convention) reading their colours from the same
  CSS variables, so a variant's palette applies to charts for free.
