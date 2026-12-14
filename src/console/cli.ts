/**
 * `dwe-console` — start the console (REST API + built UI) as a standalone process.
 *
 *   DATABASE_URL=postgres://… npx durable-workflow-engine dwe-console
 *   PORT=5181 CONSOLE_PASSWORD=… npx durable-workflow-engine dwe-console
 */
async function main(): Promise<void> {
  let startConsole: typeof import('./server').startConsole
  try {
    ({ startConsole } = await import('./server'))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message.includes("Cannot find module 'pg'")) {
      console.error('[console] pg is required for the console API: npm install pg')
      process.exit(1)
    }
    throw err
  }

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
