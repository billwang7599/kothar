// How long each browser tool takes, on a real headless Chrome and local pages (no network, no model): node
// extensions/browser/bench/speed.ts. CHROME names the browser to run (any Chrome or Chromium); RUNS how many times
// each step runs (the median is reported). The tools drive Chrome's own DevTools endpoint here, as they drive the user's
// Chrome through the relay; the relay's own cost is measured apart, with the fake Chrome the relay tests use.
//
// The pages stand for what makes real sites slow: one that keeps polling (analytics, ads), one holding a request open
// (a long poll, a chat widget), one with a slow image (the load event late, the page usable at once), and one whose
// document streams in and never ends (no DOMContentLoaded). A page with console errors and a failed request times
// browser_console, browser_network and browser_find, and checks what they find.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionHost } from '@kothar/extension-api'
import { createBrowserTools } from '../tools.ts'

const CHROME = process.env.CHROME ?? 'google-chrome'
const RUNS = Number(process.env.RUNS ?? 5)

const page = (body: string, script = '') =>
  `<!doctype html><html><head><title>Bench</title></head><body>${body}<script>${script}</script></body></html>`
const FORM = '<h1>Shop</h1><a href="/plain">Home</a><input aria-label="Search"><button id="go">Go</button><p id="out"></p>'
const PAGES: Record<string, string> = {
  '/plain': page(FORM, "go.onclick = () => (out.textContent = 'Clicked')"),
  '/tracker': page(FORM, "setInterval(() => fetch('/beacon?' + Math.random()), 250)"),
  '/longpoll': page(FORM, "fetch('/hang')"),
  '/slowimg': page(`${FORM}<img src="/img" alt="Hero">`),
  '/xhr': page(FORM, "go.onclick = async () => { await fetch('/api'); out.textContent = 'Saved' }"),
  '/debug': page(FORM, "console.log('Booted', { n: 1 }); console.error('Cart failed'); fetch('/missing'); setTimeout(() => { throw new Error('Late boom') }, 0)"),
}

const server = createServer((request, response) => {
  const path = (request.url ?? '/').split('?')[0]!
  if (path === '/hang') return // never answers, like a long poll
  if (path === '/img') return void setTimeout(() => response.writeHead(200, { 'content-type': 'image/gif' }).end(), 3000)
  if (path === '/api') return void setTimeout(() => response.writeHead(200).end('{}'), 100)
  if (path === '/beacon') return void response.writeHead(204).end()
  if (path === '/stream') {
    // The page arrives and keeps streaming: its document never ends.
    response.writeHead(200, { 'content-type': 'text/html' })
    response.write(`<!doctype html><html><head><title>Bench</title></head><body>${FORM}${' '.repeat(2048)}`)
    const more = setInterval(() => response.write('<p>tick</p>'), 200)
    response.on('close', () => clearInterval(more))
    return
  }
  const html = PAGES[path]
  if (!html) return void response.writeHead(404).end()
  response.writeHead(200, { 'content-type': 'text/html' }).end(html)
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`

// A headless Chrome of its own, on a profile that's thrown away.
const profile = mkdtempSync(join(tmpdir(), 'kothar-browser-bench-'))
const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-sandbox', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const endpoint = await new Promise<string>((resolve, reject) => {
  let said = ''
  chrome.stderr.on('data', (chunk) => {
    said += String(chunk)
    const found = /DevTools listening on ws:\/\/([^/]+)\//.exec(said)
    if (found) resolve(`http://${found[1]}`)
  })
  chrome.on('exit', () => reject(new Error(`Chrome exited: ${said}`)))
})

type Tools = ReturnType<typeof createBrowserTools>
const host = { requestPermission: async () => ({ allow: true }) } as unknown as ExtensionHost
const call = { caller: { id: 'chat', name: 'Bench', engine: 'fake' }, values: {}, host } as unknown as Parameters<NonNullable<Tools['tools'][number]['run']>>[1]
const newTools = () =>
  createBrowserTools({ host: () => host, spaceIdOf: () => 'space', endpointOf: async () => endpoint, activity: () => {}, ready: () => true })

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
  const took = performance.now() - start
  ;(times[step] ??= []).push(took)
  if (process.env.VERBOSE) console.error(`${step}: ${Math.round(took)} ms`)
  return result
}

for (let i = 0; i < RUNS; i++) {
  // A fresh connection each run, as after Kothar starts: the first call connects.
  const tools = newTools()
  await time('first open (connects)', () => run(tools, 'browser_open', { url: `${base}/plain` }))
  await time('open: plain page', () => run(tools, 'browser_open', { url: `${base}/plain` }))
  await time('open: page that keeps polling', () => run(tools, 'browser_open', { url: `${base}/tracker` }))
  await time('open: page with a long poll', () => run(tools, 'browser_open', { url: `${base}/longpoll` }))
  await time('open: page with a slow image', () => run(tools, 'browser_open', { url: `${base}/slowimg` }))
  const text = await time('open: plain page, again', () => run(tools, 'browser_open', { url: `${base}/plain` }))
  await time('snapshot', () => run(tools, 'browser_snapshot', {}))
  await time('act: click, page changes', () => run(tools, 'browser_act', { action: 'click', ref: ref(text, 'button "Go"') }))
  await time('type', () => run(tools, 'browser_type', { ref: ref(text, 'textbox "Search"'), text: 'shoes' }))
  const xhr = await run(tools, 'browser_open', { url: `${base}/xhr` })
  await time('act: click that fetches', () => run(tools, 'browser_act', { action: 'click', ref: ref(xhr, 'button "Go"') }))
  await time('act: click a link (navigates)', () => run(tools, 'browser_act', { action: 'click', ref: ref(xhr, 'link "Home"') }))
  await time('screenshot', () => run(tools, 'browser_screenshot', {}))
  await time('open: page that streams in', () => run(tools, 'browser_open', { url: `${base}/stream` }))
  // The tools from 18 December 2026; skipped on code from before them.
  if (tools.tools.some((t) => t.name === 'browser_console')) {
    await run(tools, 'browser_open', { url: `${base}/debug` })
    const logged = String(await time('console (first ask)', () => run(tools, 'browser_console', {})))
    const requests = String(await time('network (first ask)', () => run(tools, 'browser_network', {})))
    const found = String(await time('find', () => run(tools, 'browser_find', { text: 'search' })))
    if (i === 0) for (const [what, text] of [['console', logged], ['network', requests], ['find', found]]) console.error(`--- ${what}\n${text}`)
  }
  await tools.stop()
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!
console.log(`Median of ${RUNS} runs, ms:`)
for (const [step, list] of Object.entries(times)) console.log(`${step.padEnd(34)} ${Math.round(median(list)).toString().padStart(6)}`)

const exited = new Promise((resolve) => chrome.once('exit', resolve))
chrome.kill()
await exited
server.close()
server.closeAllConnections()
rmSync(profile, { recursive: true, force: true })
