// How long each browser tool takes, on a real headless Chrome and local pages (no network, no model): node
// extensions/browser/bench/speed.ts. CHROME names the browser to run (any Chrome or Chromium); RUNS how many times
// each step runs (the median is reported). The tools drive Chrome's own DevTools endpoint here, as they drive the user's
// Chrome through the relay; the relay's own cost is measured apart, with the fake Chrome the relay tests use.
//
// The pages stand for what makes real sites slow: one that keeps polling (analytics, ads), one holding a request open
// (a long poll, a chat widget), one with a slow image (the load event late, the page usable at once), and one whose
// document streams in and never ends (no DOMContentLoaded). A page with console errors and a failed request times
// browser_console, browser_network and browser_find, and checks what they find.
import type { ServerResponse } from 'node:http'
import { newTools as toolsAt, page as titled, ref, run, serve, startChrome, timings } from './harness.ts'

const RUNS = Number(process.env.RUNS ?? 5)

const page = (body: string, script = '') => titled('Bench', body, script)
const FORM = '<h1>Shop</h1><a href="/plain">Home</a><input aria-label="Search"><button id="go">Go</button><p id="out"></p>'
const PAGES: Record<string, string> = {
  '/plain': page(FORM, "go.onclick = () => (out.textContent = 'Clicked')"),
  '/tracker': page(FORM, "setInterval(() => fetch('/beacon?' + Math.random()), 250)"),
  '/longpoll': page(FORM, "fetch('/hang')"),
  '/slowimg': page(`${FORM}<img src="/img" alt="Hero">`),
  '/xhr': page(FORM, "go.onclick = async () => { await fetch('/api'); out.textContent = 'Saved' }"),
  '/debug': page(FORM, "console.log('Booted', { n: 1 }); console.error('Cart failed'); fetch('/missing'); setTimeout(() => { throw new Error('Late boom') }, 0)"),
}

// The paths that don't answer at once with a page: true when it answered (or, for /hang, chose never to).
const special = (path: string, response: ServerResponse) => {
  switch (path) {
    case '/hang': // never answers, like a long poll
      return true
    case '/img':
      setTimeout(() => response.writeHead(200, { 'content-type': 'image/gif' }).end(), 3000)
      return true
    case '/api':
      setTimeout(() => response.writeHead(200).end('{}'), 100)
      return true
    case '/beacon':
      response.writeHead(204).end()
      return true
    case '/stream': {
      // The page arrives and keeps streaming: its document never ends.
      response.writeHead(200, { 'content-type': 'text/html' })
      response.write(`<!doctype html><html><head><title>Bench</title></head><body>${FORM}${' '.repeat(2048)}`)
      const more = setInterval(() => response.write('<p>tick</p>'), 200)
      response.on('close', () => clearInterval(more))
      return true
    }
    default:
      return false
  }
}
const { base, close } = await serve(PAGES, special)

const chrome = await startChrome('kothar-browser-bench-')
const newTools = () => toolsAt(async () => chrome.endpoint)
const { time, report } = timings()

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

report(`Median of ${RUNS} runs, ms:`)

await chrome.stop()
close()
