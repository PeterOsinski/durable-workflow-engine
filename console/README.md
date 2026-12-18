# Workflow console

An **optional** console for `durable-workflow-engine`. The API and the built UI
ship inside the package (`dist/console` + `dist/console-ui`), but nothing here is
on the import path or started by importing the engine.

This directory is the UI's source. To run the packaged console:
`npx durable-workflow-engine dwe-console`; to embed it in your own server see
[`../examples/console/embedded.ts`](../examples/console/embedded.ts).

Built with **IBM Carbon** (UIShell header, squared tiles, Carbon `DataTable` /
`Tag` / `Tabs` / `Search`, IBM Plex, 8px grid). Three screens: Overview,
Workflows (list + detail) and the detail's Trace tab.

## Screenshots

**Overview** — KPIs, daily throughput, terminal-state mix, per-workflow-type
breakdown, recent runs, duration profile.

![Dashboard](shots/b-dashboard.png)

**Workflow browser** — filters, paging, and the selected run with its steps.

![Browser](shots/b-browser.png)

**Workflow detail → Steps** — per step: logs, `data` payload diff, status
message, retries, timings, raw JSON.

![Workflow detail, per step](shots/b-detail.png)

**Workflow detail → Steps, data expanded** — input → output with added / changed
/ removed keys.

![Step data diff](shots/b-detail-open.png)

**Workflow detail → Data** — what the workflow was scheduled with and what it
finished with, plus the diff. Labelled **Final** once finished, **Current** while
running.

![Workflow data](shots/b-detail-data.png)

**Workflow detail → Data, finished run** — Final with a 2-key delta.

![Finished workflow](shots/b-finished.png)

**Workflow detail → Trace** — span waterfall and every workflow sharing the
trace.

![Trace tab](shots/b-detail-trace.png)

**Workflow state** — pause (drain/stop) or resume new work per workflow name.

![Workflow state](shots/b-state.png)

**Sign in** — shown when the API runs with `CONSOLE_PASSWORD`.

![Login](shots/b-login.png)

## Run it

```bash
cd console
npm install
npm run dev          # http://localhost:5177  (mock data — no database needed)
```

### Against the real database

The console reads through a small REST API (`src/console/server.ts` in the engine
package, served by `dist/console/cli.js`). Point it at the same Postgres the
worker writes to:

```bash
cd console
DATABASE_URL=postgres://user:pass@host:5432/db npm run api   # builds + :5181
npm run dev:live                                             # :5177 (Vite, proxies nothing — uses :5181)
```

Or from the repo root: `npm run console:api` and `npm run console:dev:live`.
The packaged UI detects a same-origin API, so `dwe-console` needs no
`VITE_API_BASE` at all.

Requires **Node ≥ 22.18** (native TypeScript type stripping). Without
`VITE_API_BASE` the console falls back to the mock dataset, so the UI works with
no database at all.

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

## REST API

Read-only except pause state, and schema-adaptive — it selects only the columns
that exist, because older databases predate additions such as `initial_data`.

| Endpoint | Purpose |
|---|---|
| `GET /api` | index of routes + whether auth is required |
| `GET /api/health` | database name/version + `authRequired` |
| `POST /api/login` · `POST /api/logout` | password → bearer token / revoke it |
| `GET /api/bootstrap` | paged workflow list + everything the dashboard needs |
| `GET /api/workflows/:id` | one workflow with its steps and logs |
| `GET /api/trace/:traceId` | every workflow sharing a trace, with steps |
| `GET /api/pending` | pending-run counts, overall and per workflow name |
| `POST /api/pending/purge` | delete pending runs (`{name?, olderThan?}`) and their steps |
| `GET /api/pauses` | paused workflow names + modes |
| `POST /api/pauses` · `DELETE /api/pauses/:name` | pause (drain/stop) / resume a workflow name |

`/api/bootstrap` query params: `from`, `to` (ISO), `limit` (≤2000), `offset`,
`status` (`pending|running|waiting|retry|completed|failed|aborted`), `name`
(substring, case-insensitive), `priority` (`high|normal|low`). Priority follows
the engine's map: `high ≥ 10`, `low ≤ 0`, `normal` otherwise.

The response carries everything the UI shows, aggregated **server-side over the
whole filtered range** — not over the page:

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

### URL parameters

```
http://localhost:5177/?view=dashboard
```

`view` accepts `dashboard`, `browser`, `detail`. The detail screen has three tabs —
**Steps**, **Trace** and **Data** — and everything is deep-linkable:
`?view=detail&tab=trace`, `?view=detail&tab=data`,
`?view=detail&tab=steps&stepview=table|per-step`, `?view=detail&id=wf-1000`.

### Regenerating screenshots

```bash
npm run shots        # mock dataset → console/shots/*.png (Playwright)
```

## Controls (pause / drain / resume · purge pending)

The **Workflow state** screen writes `paused_workflow_names.name + mode`, the
same table the engine's `pauseWorkflowName` / `resumeWorkflowName` use — the
worker re-reads it on its next poll, so a paused name stops being leased without
restarting anything.

| Control | Mode | Effect |
|---|---|---|
| Drain | `drain` | in-flight runs finish; no new runs of that name are leased |
| Stop | `stop` | in-flight runs are halted as well |
| Resume | — | deletes the row; leasing continues |

API: `GET /api/pauses`, `POST /api/pauses {name, mode}`, `DELETE /api/pauses/:name`.

### Purge pending

Runs that are still `pending` (never leased by a worker) can be deleted, per
workflow name or globally, behind a confirmation prompt that states the exact
count and that the action cannot be undone.

![Purge confirmation](shots/b-purge-confirm.png)

```http
GET  /api/pending                -> { count, total, byName }
POST /api/pending/purge {name?}   -> { deletedCount, count, byName }
```

Only `status = 'pending'` rows are deleted; their step rows cascade from
`workflow_instances`. Running, waiting and finished runs are untouched. The engine
equivalent is `manager.purgePendingWorkflows({ name?, olderThan?, limit? })` /
`manager.countPendingWorkflows(...)`.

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
| Mailbox: pagination | ✅ server-side, 25 per page |
| Mailbox: refresh | ✅ toolbar Refresh |
| Mailbox: bulk retry, schedule, clone | ⛔ mutations — out of scope (buttons disabled) |
| Detail: header badges, ids, timestamps, retries | ✅ label/value grid |
| Detail: Retry / Resume / Clone | ⛔ mutations — shown disabled |
| Detail: trace list | ✅ **Trace** tab: span waterfall + "Workflows in this trace" |
| Detail: unified log timeline | ✅ folded into the per-step view: workflow-level events panel + per-step log rows, with "Expand all data" |
| Detail: steps table + "Timeline / Per Step" toggle | ✅ Table / Per step — **Per step is the default**: two-column Step \| Logs, each step's own log rows, its `data` diff, status message, retries, timings and "Show raw JSON" |
| Detail: workflow-level events panel | ✅ "Workflow events" panel above the per-step list for logs not attached to a step |
| Detail: workflow instance data | ✅ **Data** tab: Initial (as scheduled) / Final (or Current while running) / Changes |
| Trace list: related workflows + total span | ✅ Trace tab (waterfall span + in-trace table) |
| Workflow State: pause/resume management | ✅ **Workflow state** screen: per-name Drain / Stop / Resume |
| — | ✅ **new**: span waterfall across a trace |

Two ai-core dashboard panels are intentionally absent because they are
product-specific, not engine data: **OCR capacity** and **notification events**.
Neither has a table in the engine schema.

## What `step.data` actually is

`step_instances.data` is not simply "the step's output":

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

At workflow level the row holds both bookends: `initial_data` (as scheduled) and
`data` (accumulated; never rewritten on completion, so it is final once
`finished_at` is set). The **Data** tab shows both plus the diff.

## Data

`src/lib/store.tsx` is the only data layer; the UI never talks to HTTP directly.

- **mock** (`VITE_API_BASE` unset): a deterministic dataset from `src/lib/mock.ts`,
  shaped exactly like the engine's `WorkflowInstance` / `StepInstance` /
  `WorkflowLogEntry`. No database, stable screenshots.
- **live** (`VITE_API_BASE` set): `GET /api/bootstrap` on range/filter/page
  changes, `GET /api/workflows/:id` when a run is opened, `GET /api/trace/:traceId`
  for the trace tab. Responses are cached per workflow, so switching runs is
  instant after the first load.

## Scripts

| Command | What |
|---|---|
| `npm run dev` | Vite dev server on :5177 (mock data) |
| `npm run api` | REST API on :5181 (TypeScript, no build step) |
| `npm run dev:live` | dev server wired to :5181 |
| `npm run typecheck` | `tsc --noEmit` over `src`, `scripts` and `server` |
| `npm run build` | production bundle |
| `npm run shots` | Playwright screenshots → `shots/` |

## Design notes

- Blocks live in `src/components` and `src/ui/kit.tsx`, restyled through semantic
  CSS variables (`--c-surface`, `--c-ok`, …) declared in `src/index.css`.
- Data-reading surfaces share one table definition (`.dtable`) and one spacing
  scale (`--pad-page`, `--pad-card`, `--row-h`, `--row-h-tight`).
- Dense tables use `table-layout: fixed` with explicit `colgroup` widths and
  ellipsis, so long workflow names and envelopes never push a column out of the
  card. Row content that matters (workflow name, id) is stacked, not squeezed
  inline.
- Carbon's stylesheet is imported into layer `carbon`, ordered
  `theme < base < components < carbon < utilities`. Unlayered, Carbon's element
  rules (`h1`, `p`, `table`) beat every Tailwind utility; layered *below* base,
  Tailwind's resets beat Carbon's own `button`/`input` styles. Keep that order.
- Charts are Recharts reading colours from the same CSS variables.
