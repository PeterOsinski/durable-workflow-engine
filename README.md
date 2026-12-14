# durable-workflow-engine

Durable, Postgres-backed workflow engine. Define multi-step workflows as plain
TypeScript, run them in a worker, and get retries, leases, heartbeats, waits,
pause/resume, abort and audit logs without writing a state machine yourself.

- **No dependencies of its own.** Host capabilities arrive through four small
  interfaces; the database driver is a structural port, so the package does not
  link against `pg`, an HTTP client, or a logger.
- **Host owns the infrastructure.** You supply the pool, the logger, the HTTP
  client and the metrics collector. Nothing is instantiated behind your back.
- **Typed end to end.** Workflows are generic over *your* registry, so
  `ctx.scheduleWorkflow('invoice:send', …)` is checked against your own workflow
  names and data shapes.
- **Boundary is enforced.** A guard test fails the build if a shipped file
  imports anything outside the package.

## Console (optional)

`console/` is an optional, read-only ops UI that mirrors the two ai-core screens
this engine is operated from — the **dashboard** and the **workflow browser** —
and adds an activity-chart date range plus a **trace waterfall** for a single
workflow.

It is not part of the published package and is not needed to run workflows.
Built with IBM Carbon, with a read-only TypeScript REST API that serves all of
the data it shows.

![Workflow console](console/shots/b-dashboard.png)

```bash
cd console && npm install && npm run dev          # http://localhost:5177  (mock data)

# against the engine's database
DATABASE_URL=postgres://user:pass@host:5432/db npm run api   # :5181
npm run dev:live                                             # :5177
```

See [`console/README.md`](./console/README.md) for screenshots of every screen,
the API surface, and the feature-by-feature parity table against ai-core's
`apps/ui`.

## Install

```bash
npm install durable-workflow-engine zod
npm install pg          # only if you use the Postgres storage
```

`zod` is a peer dependency: your workflow data schemas come from it, and both
sides must share one copy.

## Concepts

| Piece | Role |
|---|---|
| `Workflow` | A named, ordered list of steps plus a data schema |
| `WorkflowManager` | Registry of definitions; schedules workflows |
| `WorkflowWorker` | The loop that leases and executes ready work |
| `WorkflowStorage` | Where state lives — `PsqlWorkflowStorage` or `MockWorkflowStorage` |
| `WaitMonitor` | Drives workflows blocked on time delays / external callbacks |

## Quick start

```ts
import { z } from 'zod';
import {
    BasicWorkflowData, CreateWorkflow, PsqlWorkflowStorage, WorkflowManager, WorkflowWorker,
    NoopLogger, NoopMetricsCollector, type Workflow, type ILogger,
} from 'durable-workflow-engine';
import { Pool } from 'pg';

// 1. Describe your workflow data with zod.
const InvoiceData = z.object({ invoiceId: z.string(), sent: z.boolean().optional() });

// 2. Declare a registry: workflow name -> its deps/data types.
type Registry = {
    'invoice:send': Workflow<{ mailer: Mailer }, z.infer<typeof InvoiceData>, Registry>;
};

// 3. Define the workflow. `deps` is whatever the steps need.
const sendInvoice = CreateWorkflow<{ mailer: Mailer }, z.infer<typeof InvoiceData>, Registry>(
    { mailer },
    new BasicWorkflowData(InvoiceData),
);

sendInvoice.setSteps([
    {
        name: 'send',
        async execute(ctx) {
            const { invoiceId } = ctx.getData();
            await ctx.getDeps().mailer.send(invoiceId);
            await ctx.setData({ sent: true });
            await ctx.complete('invoice sent');
        },
    },
]);

// 4. Wire it up. Infrastructure is yours.
const logger: ILogger = new NoopLogger();          // or your own logger
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const storage = new PsqlWorkflowStorage(pool, logger);
const manager = new WorkflowManager<Registry>(storage, { logger });
manager.registerWorkflow('invoice:send', sendInvoice);

const worker = new WorkflowWorker(
    storage,
    manager,
    { concurrency: 5 },
    { logger, httpClient: myHttpClient },          // deps the engine may need
    undefined,                                      // rateLimiter
    undefined,                                      // tracer
    undefined,                                      // logWriter
    undefined,                                      // groupManager
    new NoopMetricsCollector(),
);   // note: the registry type lives on WorkflowManager, not the worker

await manager.scheduleWorkflow('invoice:send', { invoiceId: 'inv_123' });
await worker.runLoop();                             // call stop() to shut down
```

## The four ports

Everything the engine needs from a host is an interface. Implement them, or
satisfy them structurally with libraries you already use.

| Port | Satisfied by |
|---|---|
| `ILogger` | your logger class — the shape of `console`-ish `info/error/warn/debug/fatal` + `clone` |
| `HttpClient` | an undici/axios-style wrapper (`request`) |
| `MetricsCollector` | your metrics client (`increment`, `timing`, `prefixed`) |
| `DbPool` | a `pg.Pool` (only `query` and `connect` are used) |

The engine ships `NoopLogger`, `NoopMetricsCollector` and `MemoryLogger` so you
can run it — and test against it — without implementing anything.

### Hook into step execution

Need telemetry, tenancy or tracing attached to every step? Use the worker's
`withStepContext` option instead of teaching the engine about your domain:

```ts
new WorkflowWorker(storage, manager, {
    concurrency: 20,
    withStepContext: (ctx, run) => myTracer.run({ ...ctx }, run),
    stepContextExtractor: (info) => ({ companyId: lookup(info.workflowId) }),
}, deps);
```

Inside a step, ambient execution info is available from
`stepExecutionContext` (async local storage), populated by the engine.

## Steps API

Each step receives a context:

```ts
{
    workflowId,
    logger,                                   // { logger: ILogger }
    getDeps(), getData(), setData(partial),   // data is immutable; setData merges
    complete(msg, data?), error(msg, data?), abort(msg, data?),
    assert(truthy, message),
    scheduleWorkflow(name, data, options?),   // typed against your registry
    findWorkflow(id?, customId?),
    waitFor(type, id, options),               // 'time-delay' | 'external-api' | 'user-input' | 'workflow-group'
    createWorkflowGroup(name?), addWorkflowToGroup(groupId, workflowId),
    once(fn, { name, key? }),                 // run at most once, deduped across retries
}
```

- **Retries** are automatic; `maxRetries` and `retryDelayMs` live on the
  definition, and `executeTransaction`-style steps are safe because `once()`
  caches results.
- **Waits** suspend the workflow instead of holding a worker slot.
- **Aborts** unwind remaining steps and fire the definition's
  `terminationCallback`.

## Testing

```ts
import { createMockStepContext } from 'durable-workflow-engine/testing';
```

`createMockStepContext` gives you a step context with captured data changes,
scheduled workflows and `once()` results — no database, no worker. It has no
test-runner dependency; pass your own spy when you want to assert on logging.

For storage-level tests, `MockWorkflowStorage` implements the full
`WorkflowStorage` contract in memory.

## Database

The Postgres storage creates its own schema on first use (`CREATE TABLE IF NOT
EXISTS` plus idempotent `ADD COLUMN IF NOT EXISTS`). Tables:
`workflow_instances`, `step_instances`, `workflow_groups`, `workflow_group_members`,
`time_delays`, `wait_states`, `paused_workflow_names`, `step_once_results` and
`workflow_logs`.

Migration policy is **additive only**. That is safe while one application owns
the database — add a version table and a startup check before pointing a second
application at it.

## Layout

| Entry point | Contents |
|---|---|
| `durable-workflow-engine` | everything public |
| `durable-workflow-engine/testing` | `createMockStepContext`, test helpers |

Deep imports are blocked by the package `exports` map on purpose: the boundary
is what keeps this engine reusable.
