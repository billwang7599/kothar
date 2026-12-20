// How long a typical 5-step browser task takes an agent's tool calls, on a real headless Chrome and local pages (no
// network, no model): node extensions/browser/bench/task.ts. The task: open a shop, type a search, click Go (which
// fetches), read the result, follow a link.
//
// ROUTE=direct (the default) goes the way Kothar reaches the user's Chrome with no extension: Chrome's DevToolsActivePort
// file in its user data folder, one connection, and the space's endpoint in front of it (direct.ts). ROUTE=plain drives
// Chrome's own endpoint with no Kothar in between, as before direct.ts. CHROME names the browser; RUNS how many times
// the task runs (medians are reported).
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CHROME, newTools, page as titled, ref, run, serve, startChrome, timings } from './harness.ts'

const RUNS = Number(process.env.RUNS ?? 7)
const ROUTE = process.env.ROUTE ?? 'direct'

const page = (body: string, script = '') => titled('Shop', body, script)
const PAGES: Record<string, string> = {
  '/shop': page(
    '<h1>Shop</h1><a href="/about">About us</a><input aria-label="Search"><button id="go">Go</button><p id="out"></p>',
    "go.onclick = async () => { const q = document.querySelector('input').value; await fetch('/api?q=' + q); out.textContent = 'Found 3 ' + q }",
  ),
  '/about': page('<h1>About us</h1><p>We sell shoes.</p>'),
}
const { base, close } = await serve(PAGES, (path, response) => {
  if (path !== '/api') return false
  setTimeout(() => response.writeHead(200).end('{}'), 50)
  return true
})

// Chrome writes DevToolsActivePort into its profile, which the direct route reads.
const chrome = await startChrome('kothar-task-bench-')
const { profile } = chrome

let endpointOf = async () => chrome.endpoint
let closeRoute = async () => {}
if (ROUTE === 'direct') {
  const { startDirect } = await import('../direct.ts')
  while (!existsSync(join(profile, 'DevToolsActivePort'))) await new Promise((resolve) => setImmediate(resolve))
  const direct = await startDirect({ stateFile: join(profile, 'kothar-direct.json'), installs: [{ name: 'Chrome', app: CHROME, dir: profile }] })
  if (!(await direct.connection(10_000))) throw new Error(`Couldn't connect: ${direct.state}`)
  endpointOf = async () => direct.cdpUrl('space')
  closeRoute = () => direct.close()
}

const { times, time, report } = timings()

const batched = process.env.BATCH === '1'
for (let i = 0; i < RUNS; i++) {
  // Warm: the connection is made once, as Kothar keeps it between calls.
  const tools = newTools(endpointOf)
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

report(`Route ${ROUTE}${batched ? ', batched' : ''}: median of ${RUNS} runs, ms`)

await closeRoute()
await chrome.stop()
close()
