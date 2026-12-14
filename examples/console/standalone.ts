/**
 * Standalone console: the packaged process (API + built UI) started from code.
 *
 *   npx tsx examples/console/standalone.ts
 *   # or, from a project that installed the package:
 *   #   import { startConsole } from 'durable-workflow-engine/console'
 *
 * The CLI does the same thing: `npx durable-workflow-engine dwe-console`
 */
import { startConsole } from 'durable-workflow-engine/console'

async function main(): Promise<void> {
  const consoleServer = await startConsole({
    port: Number(process.env.PORT ?? 5181),
    connectionString: process.env.DATABASE_URL,
    password: process.env.CONSOLE_PASSWORD, // omit to leave the API open
    // uiDir defaults to the packaged UI (<package>/dist/console-ui)
  })

  console.log(`console: ${consoleServer.url}`)
  console.log(`api:     ${consoleServer.url}/api`)

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      void consoleServer.close().then(() => process.exit(0))
    })
  }
}

void main()
