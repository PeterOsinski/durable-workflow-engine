import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'

const base = process.env.BASE ?? 'http://localhost:5177'
const out = process.env.OUT ?? 'shots'
mkdirSync(out, { recursive: true })

const variants = ['b']
const views = (process.env.VIEWS?.split(',') ?? ['dashboard', 'browser', 'detail', 'detail-open', 'detail:table', 'detail:trace', 'detail:data', 'finished'])

// Prefer the locally installed Chrome so no browser download is needed.
let browser
try {
  browser = await chromium.launch({ channel: 'chrome' })
} catch {
  browser = await chromium.launch()
}
const page = await browser.newPage({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 1.5,
})
const problems = []
page.on('console', (m) => { if (m.type() === 'error') problems.push(`[console] ${m.text()}`) })
page.on('pageerror', (e) => problems.push(`[pageerror] ${String(e)}`))

let n = 0
for (const v of variants) {
  for (const view of views) {
    const [viewName, tab] = view.split(':')
    // detail = per-step view (the default), detail-open expands the first step's
    // data payload, detail:table is the flat steps table, detail:trace the trace tab.
    const url = view === 'detail'
      ? `${base}/?view=detail`
      : view === 'detail-open'
        ? `${base}/?view=detail`
        : view === 'detail:table'
          ? `${base}/?view=detail&tab=steps&stepview=table`
          : view === 'finished'
        // wf-0001 is a completed run in the deterministic mock dataset: proves the
        // Final label and the workflow-level diff against initialData.
        ? `${base}/?view=detail&tab=data&id=wf-0001`
        : tab
            ? `${base}/?view=${viewName}&tab=${tab}`
            : `${base}/?view=${viewName}`
    await page.goto(url, { waitUntil: 'networkidle' })
    await page.waitForTimeout(1100)
    // When the API runs with CONSOLE_PASSWORD the first load lands on the gate.
    if (await page.getByText('Sign in to the read-only workflow console.').count()) {
      await page.getByLabel('Password').fill(process.env.PASSWORD ?? 'demo')
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForTimeout(1400)
    }
    if (view === 'detail-open') {
      const toggles = page.getByText(/Show data/)
      if (await toggles.count()) { await toggles.nth(1).click(); await page.waitForTimeout(400) }
    }
    const nodes = await page.locator('#app-root *').count()
    const file = `${out}/${v}-${view.replace(':', '-')}.png`
    await page.screenshot({ path: file })
    console.log(`v${v} ${view.padEnd(9)} nodes=${String(nodes).padStart(4)} -> ${file}`)
    n++
  }
}
await browser.close()
if (problems.length) {
  console.log(`\n${problems.length} runtime problem(s):`)
  for (const p of [...new Set(problems)].slice(0, 12)) console.log('  ' + p)
  process.exitCode = 1
} else {
  console.log(`\nno runtime errors across ${n} renders`)
}
