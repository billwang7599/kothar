// Where the time of one Kothar page read goes, and what building the text inside the page instead would save:
//   node bench/browser/axcost.ts [--runs 7] [--pages synthetic|real|all]
// For each page (loaded once in a headless Chrome), it times, on a raw DevTools WebSocket:
//   - Accessibility.getFullAXTree: the round trip (Chrome builds the tree and serialises it, the bytes cross the socket)
//     and the size of the answer;
//   - JSON.parse of that answer in Node (what client.ts does with every message);
//   - Kothar's own render + format (snapshot.ts) on the parsed tree;
//   - the same Kothar read end to end through its tools (browser_snapshot), for reference;
//   - an in-page prototype: one Runtime.evaluate that walks the DOM, asks Chrome for each element's role and name
//     (computedRole/computedName, the same accessibility engine), and returns the finished lines. It's a rough stand-in
//     for "build the page text inside the page" (research item H3): it skips Kothar's trimming rules and refs, so its
//     text differs, but it pays the same tree work in Chrome and moves only the text.
// Bench only: nothing here ships.
import { format, render, Refs } from '../../extensions/browser/snapshot.ts'
import { newTools, run } from '../../extensions/browser/bench/harness.ts'
import { startChrome } from './chrome.ts'
import { REAL_PAGES, realAvailable, servePages } from './pages.ts'

const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 ? process.argv[at + 1]! : fallback
}
const RUNS = Number(arg('runs', '7'))
const WHICH = arg('pages', 'all')
const PAGES = [...(WHICH !== 'real' ? ['/article', '/docs', '/spa'] : []), ...(WHICH !== 'synthetic' ? realAvailable() : [])]
const MARKER: Record<string, string> = { '/spa': '600 items', ...Object.fromEntries(Object.entries(REAL_PAGES).map(([p, r]) => [p, r.marker])) }

const { base, close } = await servePages()
const chrome = await startChrome('kb-axcost-', ['--enable-blink-features=ComputedAccessibilityInfo'])

// A raw DevTools connection that keeps each answer's text, so its size and parse time can be measured apart.
const { webSocketDebuggerUrl } = (await (await fetch(`${chrome.endpoint}/json/version`)).json()) as { webSocketDebuggerUrl: string }
const ws = new WebSocket(webSocketDebuggerUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
let next = 1
const waiting = new Map<number, (raw: string) => void>()
const events = new Set<(m: any) => void>()
ws.addEventListener('message', (event) => {
  const raw = String(event.data)
  // The id is near the start of an answer: find it without parsing the whole message.
  const id = /^\{"id":(\d+)/.exec(raw)
  if (id && waiting.has(Number(id[1]))) {
    waiting.get(Number(id[1]))!(raw)
    waiting.delete(Number(id[1]))
  } else {
    const message = JSON.parse(raw)
    for (const e of events) e(message)
  }
})
const sendRaw = (method: string, params: object = {}, sessionId?: string) =>
  new Promise<string>((resolve) => {
    const id = next++
    waiting.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
  })
const send = async (method: string, params: object = {}, sessionId?: string) => {
  const message = JSON.parse(await sendRaw(method, params, sessionId))
  if (message.error) throw new Error(`${method}: ${message.error.message}`)
  return message.result
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!
const IN_PAGE = `(() => {
  const SKIP = new Set(['generic', 'none', 'presentation', ''])
  const out = []
  const walk = (el, depth) => {
    for (const child of el.children) {
      if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue
      const style = child.checkVisibility ? child.checkVisibility() : true
      if (!style) continue
      const role = child.computedRole || ''
      if (SKIP.has(role) || role === 'paragraph') {
        // Text straight inside a wrapper.
        let text = ''
        for (const node of child.childNodes) if (node.nodeType === 3) text += node.textContent
        text = text.trim().replace(/\\s+/g, ' ')
        if (text) out.push('  '.repeat(depth) + '- text: ' + text)
        walk(child, depth)
      } else {
        const name = (child.computedName || '').trim().replace(/\\s+/g, ' ')
        out.push('  '.repeat(depth) + '- ' + role + (name ? ' "' + name.slice(0, 300) + '"' : ''))
        if (!['link', 'button', 'heading', 'img'].includes(role)) walk(child, depth + 1)
      }
    }
  }
  walk(document.body, 0)
  return out.join('\\n')
})()`

const rows: string[] = []
const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
await send('Page.enable', {}, sessionId)
await send('Accessibility.enable', {}, sessionId)
const tools = newTools(async () => chrome.endpoint)
for (const path of PAGES) {
  const loaded = new Promise<void>((resolve) => {
    const on = (m: any) => m.sessionId === sessionId && m.method === 'Page.loadEventFired' && (events.delete(on), resolve())
    events.add(on)
  })
  await send('Page.navigate', { url: `${base}${path}` }, sessionId)
  await loaded
  if (MARKER[path]) {
    // An app: wait until its data has rendered.
    for (let i = 0; i < 100; i++) {
      const { result } = await send('Runtime.evaluate', { expression: `document.body.innerText.includes(${JSON.stringify(MARKER[path])})`, returnByValue: true }, sessionId)
      if (result.value) break
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  const { result: count } = await send('Runtime.evaluate', { expression: 'document.querySelectorAll("*").length', returnByValue: true }, sessionId)
  const ax: number[] = []
  const parse: number[] = []
  const renderMs: number[] = []
  const inPage: number[] = []
  let axBytes = 0
  let axNodes = 0
  let kotharChars = 0
  let inPageBytes = 0
  let inPageChars = 0
  for (let i = 0; i < RUNS; i++) {
    let t = performance.now()
    const raw = await sendRaw('Accessibility.getFullAXTree', {}, sessionId)
    ax.push(performance.now() - t)
    axBytes = Buffer.byteLength(raw)
    t = performance.now()
    const message = JSON.parse(raw)
    parse.push(performance.now() - t)
    const nodes = message.result.nodes
    axNodes = nodes.length
    t = performance.now()
    const text = format(render({ session: sessionId, nodes, children: new Map() }, { refs: new Refs() })).join('\n')
    renderMs.push(performance.now() - t)
    kotharChars = text.length
    t = performance.now()
    const rawText = await sendRaw('Runtime.evaluate', { expression: IN_PAGE, returnByValue: true }, sessionId)
    inPage.push(performance.now() - t)
    inPageBytes = Buffer.byteLength(rawText)
    inPageChars = String(JSON.parse(rawText).result?.result?.value ?? '').length
  }
  // Kothar's whole read through its tools, on its own connection to the same tab.
  const whole: number[] = []
  await run(tools, 'browser_open', { url: `${base}${path}` })
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now()
    await run(tools, 'browser_snapshot', {})
    whole.push(performance.now() - t)
  }
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(2)} MB`
  const row = `| ${path} | ${count.value.toLocaleString('en')} | ${axNodes.toLocaleString('en')} | ${mb(axBytes)} | ${median(ax).toFixed(0)} | ${median(parse).toFixed(1)} | ${median(renderMs).toFixed(1)} | ${median(whole).toFixed(0)} | ${kotharChars.toLocaleString('en')} | ${median(inPage).toFixed(0)} | ${(inPageBytes / 1024).toFixed(0)} KB | ${inPageChars.toLocaleString('en')} |`
  console.error(row)
  rows.push(row)
}
await tools.stop()
console.log(`Chrome ${chrome.endpoint}, ${RUNS} runs, medians, ms`)
console.log('')
console.log('| Page | DOM elements | AX nodes | AX answer | getFullAXTree round trip | JSON.parse | Kothar render+format | Kothar browser_snapshot (whole) | Kothar text chars (all parts) | In-page prototype | In-page answer | In-page text chars |')
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
for (const row of rows) console.log(row)
ws.close()
await chrome.stop()
close()
