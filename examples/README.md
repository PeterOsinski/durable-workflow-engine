# Examples

Runnable examples for the engine, its console, and the workflow shapes ai-core
uses in production.

Run any of them with Node ≥ 22 (TypeScript type stripping):

```bash
DATABASE_URL=postgres://user:pass@localhost:5432/workflows \
  node --experimental-strip-types examples/workflows/wait-group-fanout.ts
```

`tsc -p tsconfig.examples.json` typechecks every file here against the real API.

## Console

| File | What it shows |
|---|---|
| [`console/standalone.ts`](console/standalone.ts) | Start the console (REST API + built UI) as its own process with `startConsole()` |
| [`console/embedded.ts`](console/embedded.ts) | Mount the console inside your own HTTP server under `/console`, reusing your pool |

The packaged CLI is the shortest path to the first one:

```bash
DATABASE_URL=… npx durable-workflow-engine dwe-console   # http://localhost:5181
```

## Workflows

| File | Pattern | Inspired by |
|---|---|---|
| [`workflows/wait-group-fanout.ts`](workflows/wait-group-fanout.ts) | Orchestrator schedules children, joins them in a **workflow group**, waits for the group | ai-core's `document-processing:0-0-process-file-orchestrator` (OCR → index → summarise) |
| [`workflows/rate-limited-enrichment.ts`](workflows/rate-limited-enrichment.ts) | **Rate limiting** with `InMemoryRateLimiter` (2 concurrent per type, 10 overall) | ai-core's OCR capacity and LLM-backed enrichment |
| [`workflows/approval-gate.ts`](workflows/approval-gate.ts) | **Human-in-the-loop**: `waitFor('user-input')`, resumed over HTTP | ai-core's "questions to the tender author" flow |

Each file wires storage, manager, worker and (where needed) `WaitMonitor` /
`WorkflowGroupManager`, so it works as a template rather than a snippet.
