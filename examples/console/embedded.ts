/**
 * Embedded console: mount the API + UI inside an existing HTTP server, under
 * `/console`, reusing the application's own pg pool.
 *
 *   npx tsx examples/console/embedded.ts
 *   open http://localhost:3000/console
 *
 * `createConsoleHandler` returns true when it handled the request, so the host
 * keeps every other route.
 */
import { createServer } from 'node:http'
import { Pool } from 'pg'
import { createConsoleHandler } from 'durable-workflow-engine/console'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })

const consoleHandler = createConsoleHandler({
  pool,                    // reuse the app's pool instead of opening another
  basePath: '/console',    // everything under here is the console
  password: process.env.CONSOLE_PASSWORD,
})

const server = createServer(async (req, res) => {
  if (await consoleHandler(req, res)) return

  // The rest of your application.
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end('app is still here — console lives at /console\n')
})

server.listen(3000, () => {
  console.log('app:     http://localhost:3000')
  console.log('console: http://localhost:3000/console')
})
