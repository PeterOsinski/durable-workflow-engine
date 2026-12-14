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

### Password gate (optional)

Start the API with `CONSOLE_PASSWORD` to require a sign-in:

```bash
CONSOLE_PASSWORD=… npm run api    # server now returns 401 without a token
npm run dev:live
```

The browser opens on a password screen; a correct password returns a bearer
token (12h, in memory on the server, in `sessionStorage` on the client) that every
data route requires. **Sign out** clears it. Leave `CONSOLE_PASSWORD` unset and the
API stays open — the gate is opt-in like the console itself.

The password check lives on the server (`POST /api/login`), not in the bundle;
the client screen only collects it. Rate limiting is a fixed 350ms delay on a
wrong password; tokens are per-server-process, so a restart signs everyone out.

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
| `GET /api` | index of routes + whether auth is required |
| `GET /api/health` | database name/version + `authRequired` |
| `POST /api/login` · `POST /api/logout` | password → bearer token / revoke it |
| `GET /api/bootstrap` | paged workflow list + everything the dashboard needs |
| `GET /api/workflows/:id` | one workflow with its steps and logs |
| `GET /api/trace/:traceId` | every workflow sharing a trace, with steps |

`/api/bootstrap` query params: `from`, `to` (ISO), `limit` (≤2000), `offset`,
`status` (`pending|running|waiting|retry|completed|failed|aborted`), `name`
(substring, case-insensitive), `priority` (`high|normal|low`). Priority follows
the engine's map: `high ≥ 10`, `low ≤ 0`, `normal` otherwise.

Response carries everything the UI shows, aggregated **server-side over the whole
filtered range** — not over the page:

- `workflows` (the page), `steps`, `logs` for those rows
- `total` — matching rows, so the list can be paged correctly
- `stats` — runs, status counts, success rate, p50/p95, active, previous-period delta
- `activity` — daily status counts for the chart
- `types` — per-workflow-type runs/completed/failed/success/avg/max
- `durationBuckets` — `<1m … >1h` histogram
- `workflowNames` — every distinct name in the database (the filter dropdown is
  not limited to the current page)
- `range` — the database's own `{min, max}` so the date picker opens on real data

In live mode the date range initialises to the **last 30 days of data in that
database**, not of wall-clock time — a database whose newest row is months old
still opens on a populated screen.

The console is the **IBM Carbon** variant: UIShell header, squared tiles, Carbon
`DataTable` / `Tag` / `Tabs` / `Search`, IBM Plex, 8px grid.

```
http://localhost:5177/?view=dashboard
```

`view` accepts `dashboard`, `browser`, `detail`. The detail screen has three tabs —
**Steps**, **Trace** and **Data** — and everything is deep-linkable:
`?view=detail&tab=trace`, `?view=detail&tab=data`,
`?view=detail&tab=steps&stepview=table|per-step`, `?view=detail&id=wf-1000`.

Screenshots of every variant × view:

```bash
npm run shots        # writes console/shots/*.png via Playwright
```

## Parity with the ai-core UI

This console is a rewrite of the read side of `apps/ui`. Everything that screen
shows is here, except the actions — the console has no write path, so mutation
controls appear disabled rather than silently doing nothing.

| ai-core `apps/ui` | Console |
|---|---|
| Dashboard: date presets, custom range, Apply | ✅ same controls |
| Dashboard: "Last updated" + auto-refresh | ✅ plus manual Refresh |
| Dashboard: status overview | ✅ KPI tiles (runs, success, avg, active) |
| Dashboard: workflow status breakdown table | ✅ "Workflow types" (runs / completed / failed / success / avg / max) |
| Dashboard: per-day activity | ✅ "Daily throughput" stacked bars (**new**) |
| Dashboard: duration profile | ✅ duration histogram |
| Mailbox: workflow-name dropdown, status filter | ✅ name dropdown + status + free-text search |
| Mailbox: sort / priority / date filters | ✅ click-to-sort, priority dropdown, date range |
| Mailbox: pagination | ✅ page footer |
| Mailbox: refresh | ✅ toolbar Refresh |
| Mailbox: bulk retry, schedule, clone | ⛔ mutations — out of scope (buttons disabled) |
| Detail: header badges, ids, timestamps, retries | ✅ label/value grid |
| Detail: Retry / Resume / Clone | ⛔ mutations — shown disabled |
| Detail: trace list | ✅ **Trace** tab: span waterfall + "Workflows in this trace" |
| Detail: unified log timeline | ✅ folded into the per-step view: workflow-level events panel + per-step log rows, with "Expand all data" |
| Detail: steps table + "Timeline / Per Step" toggle | ✅ Table / Per step — **Per step is the default**: two-column Step \| Logs, each step's own log rows, its `data` payload (size, bounded scroll, copy), its status message, retries, started/finished/elapsed, and "Show raw JSON" |
| Detail: workflow-level events panel | ✅ "Workflow events" panel above the per-step list for logs not attached to a step |
| Detail: workflow instance data | ✅ **Data** tab: Initial (as scheduled) / Final (or Current while running) / Changes, mirroring the per-step diff |
| Trace list: related workflows + total span | ✅ Trace tab (waterfall span + in-trace table) |
| Workflow State: pause/resume management | ⛔ mutations — engine has pause rows; management is out of scope |
| — | ✅ **new**: span waterfall across a trace |

Two ai-core dashboard panels are intentionally absent because they are
product-specific, not engine data: **OCR capacity** and **notification events**.
Neither has a table in the engine schema.

## What `step.data` actually is

The workflow row itself holds two bookends: `initial_data` (written at schedule
time) and `data` (the accumulated object). `data` is never rewritten on
completion, so once `finished_at` is set it is the final result; while running it
is the current state. The **Data** tab shows both plus the diff, and labels the
right side Final or Current accordingly.


Reading the engine source matters here, because `step_instances.data` is not
simply "the step's output":

- at schedule time every step row is inserted with `data = initialData`
  (`manager.ts` → `storage.scheduleWorkflowWithSteps`)
- when a step runs, the worker's `data` starts as `wfInstance.data`
- `ctx.setData(partial)` **merges** the partial into that object and writes the
  whole accumulated object onto the workflow *and* the current step
  (`worker.ts`)
- a step that never calls `setData` therefore keeps the value it was **seeded
  with at schedule time** — which may be older than the current state

So the console never shows a single blob labelled "data". Per step it shows:

- **input** — the previous step's recorded snapshot (or `initialData` for the
  first step)
- **output** — this step's recorded snapshot
- **changes** — `+ added` / `~ changed` / `− removed` keys between them

Two honesty guards, because the data can be incomplete:

- **no `initial_data` column** (older databases): the first step shows
  "input not recorded" and removals are not claimed — a snapshot missing keys
  may just be the schedule-time seed.
- a step whose snapshot still equals the seed is labelled **"no data written"**
  rather than being shown as a change.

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
  scale (`--pad-page`, `--pad-card`, `--row-h`, `--row-h-tight`).
- Three screens: **Overview**, **Workflows** (list + detail), and the detail's
  **Trace** tab. There is no separate traces screen — trace information lives in
  the workflow it belongs to.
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
