/**
 * Drives the password gate end to end: login screen -> sign in -> dashboard ->
 * sign out -> login screen. Run against an API started with CONSOLE_PASSWORD.
 *   PASSWORD=demo node scripts/shoot-auth.mjs
 */
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'

const base = process.env.BASE ?? 'http://localhost:5177'
const out = process.env.OUT ?? 'shots'
const password = process.env.PASSWORD ?? 'demo'
mkdirSync(out, { recursive: true })

let browser
try { browser = await chromium.launch({ channel: 'chrome' }) } catch { browser = await chromium.launch() }

const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 })
const problems = []
page.on('console', m => { if (m.type() === 'error') problems.push(`[console] ${m.text()}`) })
page.on('pageerror', e => problems.push(`[pageerror] ${String(e)}`))

await page.goto(`${base}/?view=dashboard`, { waitUntil: 'networkidle' })
await page.waitForTimeout(700)
console.log('login screen visible:', await page.getByText('Sign in to the read-only workflow console.').count() > 0)
await page.screenshot({ path: `${out}/b-login.png`, fullPage: false })

await page.getByLabel('Password').fill(password)
await page.getByRole('button', { name: 'Sign in' }).click()
await page.waitForTimeout(1800)
const signedIn = await page.getByText('Workflow operations').count() > 0
console.log('signed in:', signedIn)
await page.screenshot({ path: `${out}/b-after-login.png`, fullPage: false })

console.log('sign out visible:', await page.getByRole('button', { name: 'Sign out' }).count() > 0)
await page.getByRole('button', { name: 'Sign out' }).click()
await page.waitForTimeout(900)
console.log('back at login:', await page.getByText('Sign in to the read-only workflow console.').count() > 0)
await page.screenshot({ path: `${out}/b-logged-out.png`, fullPage: false })

console.log(problems.length ? problems.join('\n') : 'no runtime errors')
await browser.close()
