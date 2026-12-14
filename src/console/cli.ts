/**
 * `dwe-console` — start the console (REST API + built UI) as a standalone process.
 *
 *   DATABASE_URL=postgres://… npx durable-workflow-engine dwe-console
 *   PORT=5181 CONSOLE_PASSWORD=… npx durable-workflow-engine dwe-console
 */
import { startConsole } from './server'

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? 5181)
  const { url } = await startConsole({
    port,
    password: process.env.CONSOLE_PASSWORD,
    connectionString: process.env.DATABASE_URL,
    basePath: process.env.CONSOLE_BASE_PATH,
    log: message => console.log(message),
  })
  console.log(`[console] listening on ${url}`)
  console.log(`[console] api  ${url}/api`)
  if (process.env.CONSOLE_PASSWORD) console.log('[console] password gate enabled')
}

main().catch(err => {
  console.error('[console] failed to start:', err)
  process.exit(1)
})
