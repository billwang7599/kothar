// How long a typical 5-step browser task takes an agent's tool calls, on a real headless Chrome and local pages (no
// network, no model): node extensions/browser/bench/task.ts. The task: open a shop, type a search, click Go (which
// fetches), read the result, follow a link.
//
// ROUTE=direct (the default) goes the way Kothar reaches the user's Chrome with no extension: Chrome's DevToolsActivePort
// file in its user data folder, one connection, and the space's endpoint in front of it (direct.ts). ROUTE=plain drives
// Chrome's own endpoint with no Kothar in between, as before direct.ts. CHROME names the browser; RUNS how many times
// the task runs (medians are reported).
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionHost } from '@kothar/extension-api'
import { createBrowserTools } from '../tools.ts'

const CHROME = process.env.CHROME ?? 'google-chrome'
const RUNS = Number(process.env.RUNS ?? 7)
const ROUTE = process.env.ROUTE ?? 'direct'

const page = (body: string, script = '') =>
  `<!doctype html><html><head><title>Shop</title></head><body>${body}<script>${script}</script></body></html>`
const PAGES: Record<string, string> = {
  '/shop': page(
    '<h1>Shop</h1><a href="/about">About us</a><input aria-label="Search"><button id="go">Go</button><p id="out"></p>',
    "go.onclick = async () => { const q = document.querySelector('input').value; await fetch('/api?q=' + q); out.textContent = 'Found 3 ' + q }",
  ),
  '/about': page('<h1>About us</h1><p>We sell shoes.</p>'),
}
const server = createServer((request, response) => {
  const path = (request.url ?? '/').split('?')[0]!
  if (path === '/api') return void setTimeout(() => response.writeHead(200).end('{}'), 50)
  const html = PAGES[path]
  if (!html) return void response.writeHead(404).end()
  response.writeHead(200, { 'content-type': 'text/html' }).end(html)
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

// A headless Chrome on a profile that's thrown away. With --remote-debugging-port=0 it writes DevToolsActivePort into
// that folder, as Chrome does once the user turns on the Remote debugging switch.
const profile = mkdtempSync(join(tmpdir(), 'kothar-task-bench-'))
const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-sandbox', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const plainEndpoint = await new Promise<string>((resolve, reject) => {
  let said = ''
  chrome.stderr.on('data', (chunk) => {
    said += String(chunk)
    const found = /DevTools listening on ws:\/\/([^/]+)\//.exec(said)
    if (found) resolve(`http://${found[1]}`)
  })
  chrome.on('exit', () => reject(new Error(`Chrome exited: ${said}`)))
})

let endpointOf = async () => plainEndpoint
let closeRoute = async () => {}
if (ROUTE === 'direct') {
  const { startDirect } = await import('../direct.ts')
  while (!existsSync(join(profile, 'DevToolsActivePort'))) await new Promise((resolve) => setImmediate(resolve))
  const direct = await startDirect({ stateFile: join(profile, 'kothar-direct.json'), installs: [{ name: 'Chrome', app: CHROME, dir: profile }] })
  if (!(await direct.connection(10_000))) throw new Error(`Couldn't connect: ${direct.state}`)
  endpointOf = async () => direct.cdpUrl('space')
  closeRoute = () => direct.close()
}

type Tools = ReturnType<typeof createBrowserTools>
const host = { requestPermission: async () => ({ allow: true }) } as unknown as ExtensionHost
const call = { caller: { id: 'chat', name: 'Bench', engine: 'fake' }, values: {}, host } as unknown as Parameters<NonNullable<Tools['tools'][number]['run']>>[1]
const run = async (tools: Tools, name: string, input: Record<string, unknown>): Promise<unknown> => tools.tools.find((t) => t.name === name)!.run(input, call)
const ref = (text: unknown, label: string) => {
  const line = String(text).split('\n').find((l) => l.includes(label))
  const found = line && /\[(e\d+)\]/.exec(line)
  if (!found) throw new Error(`No ${label} in:\n${text}`)
  return found[1]!
}

const times: Record<string, number[]> = {}
const time = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
  const start = performance.now()
  const result = await work()
  ;(times[step] ??= []).push(performance.now() - start)
  return result
}

const batched = process.env.BATCH === '1'
for (let i = 0; i < RUNS; i++) {
  // Warm: the connection is made once, as Kothar keeps it between calls.
  const tools = createBrowserTools({ host: () => host, spaceIdOf: () => 'space', endpointOf, activity: () => {}, ready: () => true })
  await run(tools, 'browser_open', { url: `${base}/about` })
  const start = performance.now()
  const shop = await time('1 open', () => run(tools, 'browser_open', { url: `${base}/shop` }))
  let result: unknown
  if (batched) {
    // Steps 2–4 in one call: type, click, and read what changed.
    result = await time('2–4 type, click, read (one call)', () =>
      run(tools, 'browser_act', {
        steps: [
          { action: 'type', ref: ref(shop, 'textbox "Search"'), value: 'shoes' },
          { action: 'click', ref: ref(shop, 'button "Go"') },
        ],
      }),
    )
  } else {
    await time('2 type', () => run(tools, 'browser_type', { ref: ref(shop, 'textbox "Search"'), text: 'shoes' }))
    await time('3 click (fetches)', () => run(tools, 'browser_act', { action: 'click', ref: ref(shop, 'button "Go"') }))
    result = await time('4 read', () => run(tools, 'browser_find', { text: 'Found' }))
  }
  if (!String(result).includes('Found 3 shoes')) throw new Error(`The search didn't run:\n${result}`)
  await time('5 click a link (navigates)', () => run(tools, 'browser_act', { action: 'click', ref: ref(shop, 'link "About us"') }))
  ;(times['whole task'] ??= []).push(performance.now() - start)
  await tools.stop()
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!
console.log(`Route ${ROUTE}${batched ? ', batched' : ''}: median of ${RUNS} runs, ms`)
for (const [step, list] of Object.entries(times)) console.log(`${step.padEnd(34)} ${Math.round(median(list)).toString().padStart(6)}`)

await closeRoute()
const exited = new Promise((resolve) => chrome.once('exit', resolve))
chrome.kill()
await exited
server.close()
server.closeAllConnections()
rmSync(profile, { recursive: true, force: true })
