// What a page read costs, and whether reading again only what changed gives what a whole read gives, on a real headless
// Chrome and local pages: node extensions/browser/bench/reads.ts. CHROME names the browser; RUNS how many times each
// timed step runs (the median is reported).
//
// First read: a heavy page (a Hacker News-like thread of 600 comments, ~37,000 tree nodes). It reports the bytes
// Chrome sends for the tree, the bytes the Kothar Chrome extension sends once it trims it (agent.js trimTree, run here
// on Chrome's answer: this bench reaches Chrome's own endpoint, not the extension), what parsing each costs Kothar,
// what the kept tree holds, and the whole read's time through the tools.
//
// Reads again: pages with a big same-site iframe, a big cross-site iframe (another host, so Chrome gives it its own
// process and session) and open shadow roots with slots. Each is changed step by step in the page (text, new items, a
// box ticked, something hidden by its class, a slot's child added or moved, a new shadow root, focus inside one), and
// after each step the tools read it again; that read must match a whole read by a second, fresh connection, refs aside
// (each connection numbers its own). It counts the trees read whole and the bytes Chrome sent for each re-read.
//
// A huge page (HUGE rows, 8 tree nodes each; 0 for none): how long each read takes, and the longest it holds the event
// loop, which is every chat's (big-page.ts).
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import WebSocket from 'ws'
import { CdpClient } from '../client.ts'
import { AXCache, type AXNode, format, render, Refs } from '../snapshot.ts'
import { newTools as toolsAt, run, serve, startChrome } from './harness.ts'

const RUNS = Number(process.env.RUNS ?? 5)
const HUGE = Number(process.env.HUGE ?? 12_000)
// The extension's trim, where it has one (code from before 22 December 2026 doesn't).
const trimTree = ((await import('../chrome-extension/agent.js')) as { trimTree?: (result: unknown) => unknown }).trimTree

// Every DevTools call and the bytes of every message, by connection.
type Count = { calls: Map<string, number>; bytes: number }
const counts = new WeakMap<object, Count>()
const countOf = (client: object) => {
  let count = counts.get(client)
  if (!count) counts.set(client, (count = { calls: new Map(), bytes: 0 }))
  return count
}
// call is under both send and sendRaw.
const proto = CdpClient.prototype as unknown as { call: (...args: unknown[]) => Promise<unknown>; received: (data: string) => void }
const { call, received } = proto
proto.call = function (this: object, method: unknown, ...rest: unknown[]) {
  const calls = countOf(this).calls
  calls.set(String(method), (calls.get(String(method)) ?? 0) + 1)
  return call.call(this, method, ...rest)
}
proto.received = function (this: object, data: string) {
  countOf(this).bytes += data.length
  return received.call(this, data)
}
// The counts of every connection made since, summed.
const clients = new Set<object>()
const create = CdpClient.connect
CdpClient.connect = async (...args) => {
  const client = await create(...args)
  clients.add(client)
  return client
}
const total = () => {
  const out = { calls: new Map<string, number>(), bytes: 0 }
  for (const client of clients) {
    const count = countOf(client)
    out.bytes += count.bytes
    for (const [method, n] of count.calls) out.calls.set(method, (out.calls.get(method) ?? 0) + n)
  }
  return out
}

const html = (title: string, body: string, script = '') => `<!doctype html><html><head><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`
const comment = (i: number) =>
  `<tr class="athing comtr"><td><table><tr><td class="ind"><img src="s.gif" height="1" width="${(i % 5) * 40}"></td><td class="votelinks"><center><a id="up_${i}" href="vote?id=${i}&how=up"><div class="votearrow" title="upvote"></div></a></center></td><td class="default"><div><span class="comhead"><a href="user?id=u${i}" class="hnuser">user${i}</a> <span class="age"><a href="item?id=${i}">${i} hours ago</a></span> <span class="navs"> | <a href="#p">parent</a> | <a href="#n">next</a> <a class="togg" href="javascript:void(0)">[–]</a></span></span></div><br><div class="comment"><div class="commtext c00">This is comment number ${i} with <i>some</i> words about the topic, and a <a href="https://example.com/${i}">link</a>. Another sentence follows here to make it longer.<p>Second paragraph of comment ${i}, more words more words.</p></div><div class="reply"><p><font size="1"><u><a href="reply?id=${i}">reply</a></u></font></p></div></div></td></tr></table></td></tr>`
// A list long enough that its document's tree is kept (over 1,500 nodes), a box to tick, and a menu shown by a class.
const LIST = (name: string) =>
  `<h1>${name}</h1><label><input type="checkbox" id="box"> Remember me</label><style>.shut{display:none}</style><nav id="menu" class="shut"><a href="/m1">Menu one</a></nav><ul id="list">${Array.from({ length: 400 }, (_, i) => `<li><a href="/item/${i}">${name} item ${i}</a> <span id="t${i}">note ${i}</span></li>`).join('')}</ul>`
const SHADOW = `<h1>Cards</h1><div id="cards">${Array.from({ length: 300 }, (_, i) => `<x-card id="c${i}"><span>light ${i}</span></x-card>`).join('')}</div><div id="late"><b>later host</b></div>`
const SHADOW_SCRIPT = `for (const el of document.querySelectorAll('x-card')) el.attachShadow({ mode: 'open' }).innerHTML = '<section><h3>Card ' + el.id + '</h3><button>Open ' + el.id + '</button><slot></slot><slot name="extra"></slot><p class="tail">tail</p></section>'`

const { base, close } = await serve({
  '/hn': html('HN', `<table>${Array.from({ length: 600 }, (_, i) => comment(i)).join('')}</table>`),
  '/inner': html('Inner', LIST('Inner')),
  '/huge': html('Huge', `<h1>Huge</h1><ul>${Array.from({ length: HUGE }, (_, i) => `<li><a href="/i/${i}">Item ${i}</a> <span>note ${i}</span> <button id="b${i}">Buy ${i}</button></li>`).join('')}</ul><p id="end">The end</p>`),
  '/shadow': html('Shadow', SHADOW, SHADOW_SCRIPT),
})
const port = new URL(base).port
// Another host for the same server: another site, so Chrome puts the frame in its own process.
const other = `http://localhost:${port}`
const { base: framesBase, close: closeFrames } = await serve({
  '/frames': html('Frames', `<h1>Top</h1><iframe id="same" title="Same" src="/inner" width="600" height="400"></iframe><iframe id="cross" title="Cross" src="${other}/inner" width="600" height="400"></iframe>`),
  '/inner': html('Inner', LIST('Inner')),
})
// Its first iframe is from its own origin (in its process, through its session); its second, from another site, and
// off screen, so Chrome doesn't draw it: a re-read that needs Accessibility.queryAXTree there mustn't wait on it.
const FRAMES = `${framesBase}/frames`

const chrome = await startChrome('kothar-browser-reads-')
const tools = () => toolsAt(async () => chrome.endpoint)
const strip = (text: unknown) => String(text).replace(/\[e\d+\]/g, '[ref]')

// In-page changes, by target: the page's own document (main), or a frame's.
const targets = async () => (await (await fetch(`${chrome.endpoint}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[]
const evalIn = async (wsUrl: string, expression: string) => {
  const ws = new WebSocket(wsUrl, { perMessageDeflate: false })
  await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)))
  const answer = new Promise<{ result?: { exceptionDetails?: unknown } }>((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))))
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true } }))
  const reply = await answer
  ws.close()
  if (reply.result?.exceptionDetails) throw new Error(`The change threw: ${JSON.stringify(reply.result.exceptionDetails)}`)
}
const page = async (path: string) => (await targets()).find((t) => t.type === 'page' && t.url.endsWith(path))!.webSocketDebuggerUrl
const frame = async (prefix: string) => (await targets()).find((t) => t.type === 'iframe' && t.url.startsWith(prefix))!.webSocketDebuggerUrl

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!

// ---- First read of a heavy page.
{
  const direct = await CdpClient.connect(chrome.endpoint, { connectMs: 60_000, callMs: 120_000 })
  const { targetId } = await direct.send<{ targetId: string }>('Target.createTarget', { url: `${base}/hn` })
  const { sessionId } = await direct.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const raw = await direct.sendRaw('Accessibility.getFullAXTree', {}, sessionId)
  const full = JSON.parse(raw.json) as { nodes: AXNode[] }
  const trimmed = trimTree ? JSON.stringify(trimTree(JSON.parse(raw.json))) : raw.json
  const same = format(render({ session: '', nodes: full.nodes }, { refs: new Refs() })).join('\n') === format(render({ session: '', nodes: (JSON.parse(trimmed) as { nodes: AXNode[] }).nodes }, { refs: new Refs() })).join('\n')
  const times = (work: () => unknown) => median(Array.from({ length: RUNS }, () => ((t) => (work(), performance.now() - t))(performance.now())))
  const heap = (make: () => unknown) => {
    globalThis.gc?.()
    const before = process.memoryUsage().heapUsed
    const kept = make()
    globalThis.gc?.()
    const after = process.memoryUsage().heapUsed
    void kept
    return after - before
  }
  const kept = (json: string) => {
    const cache = new AXCache((JSON.parse(json) as { nodes: AXNode[] }).nodes)
    cache.lean()
    // Indexed, as on its first use.
    void cache.size
    return cache
  }
  console.log(`First read of a heavy page (${full.nodes.length.toLocaleString()} nodes):`)
  console.log(`  tree from Chrome            ${(raw.json.length / 1e6).toFixed(2)} MB`)
  console.log(`  tree from the extension     ${(trimmed.length / 1e6).toFixed(2)} MB (trimmed; same page text: ${same})`)
  if (trimTree) console.log(`  trim in the extension       ${times(() => JSON.stringify(trimTree(JSON.parse(raw.json)))).toFixed(1)} ms with its stringify (parse included), against ${times(() => JSON.stringify(JSON.parse(raw.json))).toFixed(1)} ms untrimmed`)
  console.log(`  Kothar parsing it           ${times(() => JSON.parse(raw.json)).toFixed(1)} ms untrimmed, ${times(() => JSON.parse(trimmed)).toFixed(1)} ms trimmed`)
  if (globalThis.gc) {
    console.log(`  parsed, held                ${(heap(() => JSON.parse(raw.json)) / 1e6).toFixed(1)} MB untrimmed, ${(heap(() => JSON.parse(trimmed)) / 1e6).toFixed(1)} MB trimmed`)
    console.log(`  kept tree (lean)            ${(heap(() => kept(raw.json)) / 1e6).toFixed(1)} MB from Chrome's, ${(heap(() => kept(trimmed)) / 1e6).toFixed(1)} MB from the extension's`)
  } else console.log('  (run with node --expose-gc for the memory numbers)')
  await direct.send('Target.closeTarget', { targetId })
  direct.close()
  const reads: number[] = []
  for (let i = 0; i < RUNS; i++) {
    const t = tools()
    await run(t, 'browser_open', { url: `${base}/hn` })
    const start = performance.now()
    await run(t, 'browser_snapshot', {})
    reads.push(performance.now() - start)
    await t.stop()
  }
  console.log(`  whole read (snapshot)       ${median(reads).toFixed(0)} ms`)
}

// ---- A huge page.
if (HUGE) {
  const t = tools()
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  console.log(`Huge page (${HUGE.toLocaleString()} rows):`)
  const step = async (what: string, name: string, input: Record<string, unknown>) => {
    delay.reset()
    const start = performance.now()
    const text = await run(t, name, input).catch((error) => `failed: ${error}`)
    const took = performance.now() - start
    // One turn more, so a hold at the very end is counted.
    await new Promise((resolve) => setTimeout(resolve, 20))
    console.log(`  ${what.padEnd(27)} ${took.toFixed(0)} ms, held ${(delay.max / 1e6).toFixed(0)} ms${/Cut after/.test(String(text)) ? ', cut' : ''}${/^failed/.test(String(text)) ? `, ${text}` : ''}`)
  }
  await step('open', 'browser_open', { url: `${base}/huge` })
  await step('snapshot', 'browser_snapshot', {})
  await step('click a button, changes', 'browser_act', { action: 'click', selector: '#b3' })
  await step('snapshot, on screen', 'browser_snapshot', { viewport: true })
  await step('snapshot, the last element', 'browser_snapshot', { selector: '#end' })
  await step('find', 'browser_find', { text: 'Item 30' })
  await t.stop()
}

// ---- Reads again, against whole reads.
type Step = [string, () => Promise<void>]
const check = async (name: string, url: string, steps: Step[]) => {
  const reader = tools()
  await run(reader, 'browser_open', { url })
  await run(reader, 'browser_snapshot', {})
  // The read after the first is the one TRACK's watching (started on the first) is counted from.
  await run(reader, 'browser_snapshot', {})
  let failed = 0
  const bytes: number[] = []
  const times: number[] = []
  let whole = 0
  let part = 0
  const calls = (method: string) => total().calls.get(method) ?? 0
  const parts = () => calls('Accessibility.queryAXTree') + calls('Accessibility.getPartialAXTree')
  for (const [what, change] of steps) {
    await change()
    const at = total().bytes
    const [wholeAt, partAt] = [calls('Accessibility.getFullAXTree'), parts()]
    const start = performance.now()
    const again = strip(await run(reader, 'browser_snapshot', {}))
    times.push(performance.now() - start)
    bytes.push(total().bytes - at)
    whole += calls('Accessibility.getFullAXTree') - wholeAt
    part += parts() - partAt
    if (process.env.VERBOSE) console.error(`  ${what}: ${times.at(-1)!.toFixed(0)} ms, ${calls('Accessibility.getFullAXTree') - wholeAt} whole, ${parts() - partAt} parts, ${((total().bytes - at) / 1e3).toFixed(0)} KB`)
    const fresh = tools()
    const read = strip(await run(fresh, 'browser_snapshot', {}))
    await fresh.stop()
    if (again !== read) {
      failed++
      const a = again.split('\n')
      const b = read.split('\n')
      const at = a.findIndex((line, i) => line !== b[i])
      console.log(`  ${what}: DIFFERS at line ${at}:\n    read again: ${a[at]}\n    whole:      ${b[at]}`)
    }
  }
  console.log(
    `${name}: ${steps.length - failed}/${steps.length} reads match a whole read; the re-reads read ${whole} documents' trees whole and ${part} parts; ` +
      `re-read median ${median(times).toFixed(0)} ms, ${(median(bytes) / 1e3).toFixed(0)} KB from Chrome (total ${(bytes.reduce((a, b) => a + b, 0) / 1e3).toFixed(0)} KB)`,
  )
  await reader.stop()
  return failed
}

let failed = 0
const main = async () => page('/frames')
const same = async () => main()
failed += await check('Frames (same-site and cross-site)', FRAMES, [
  ['same-site frame: text', async () => evalIn(await same(), `document.getElementById('same').contentDocument.getElementById('t3').textContent = 'changed note'`)],
  ['same-site frame: items added', async () => evalIn(await same(), `{ const d = document.getElementById('same').contentDocument; for (let i = 0; i < 3; i++) { const li = d.createElement('li'); li.innerHTML = '<a href="/new/' + i + '">New ' + i + '</a>'; d.getElementById('list').prepend(li) } }`)],
  ['same-site frame: box ticked', async () => evalIn(await same(), `document.getElementById('same').contentDocument.getElementById('box').click()`)],
  ['same-site frame: menu shown by class', async () => evalIn(await same(), `document.getElementById('same').contentDocument.getElementById('menu').className = ''`)],
  ['cross-site frame: text', async () => evalIn(await frame(other), `document.getElementById('t5').textContent = 'cross note'`)],
  ['cross-site frame: items removed', async () => evalIn(await frame(other), `for (let i = 0; i < 4; i++) document.getElementById('list').firstElementChild.remove()`)],
  ['cross-site frame: box ticked', async () => evalIn(await frame(other), `document.getElementById('box').click()`)],
  ['cross-site frame: menu shown by class', async () => evalIn(await frame(other), `document.getElementById('menu').className = ''`)],
  ['top page: heading text', async () => evalIn(await main(), `document.querySelector('h1').textContent = 'Top, changed'`)],
  ['nothing', async () => {}],
])
const shadow = async () => page('/shadow')
failed += await check('Shadow DOM (open roots, slots)', `${base}/shadow`, [
  ['text in a shadow root', async () => evalIn(await shadow(), `document.getElementById('c4').shadowRoot.querySelector('h3').textContent = 'Card four, changed'`)],
  ['button added in a shadow root', async () => evalIn(await shadow(), `{ const b = document.createElement('button'); b.textContent = 'Added'; document.getElementById('c7').shadowRoot.querySelector('section').append(b) }`)],
  ['light child added (slotted)', async () => evalIn(await shadow(), `{ const s = document.createElement('span'); s.textContent = 'new light'; document.getElementById('c9').append(s) }`)],
  ['light child moved to another slot', async () => evalIn(await shadow(), `document.getElementById('c11').firstElementChild.slot = 'extra'`)],
  ['hidden in a shadow root by its class', async () => evalIn(await shadow(), `{ const r = document.getElementById('c13').shadowRoot; const st = document.createElement('style'); st.textContent = '.gone{display:none}'; r.append(st); r.querySelector('.tail').className = 'tail gone' }`)],
  ['a new shadow root', async () => evalIn(await shadow(), `document.getElementById('late').attachShadow({ mode: 'open' }).innerHTML = '<h2>Late shadow</h2><button>Late button</button>'`)],
  ['focus inside a shadow root', async () => evalIn(await shadow(), `document.getElementById('c2').shadowRoot.querySelector('button').focus()`)],
  ['light text changed', async () => evalIn(await shadow(), `document.getElementById('c20').firstElementChild.textContent = 'light twenty, changed'`)],
  ['nothing', async () => {}],
])

await chrome.stop()
close()
closeFrames()
if (failed) {
  console.log(`${failed} reads differ from a whole read`)
  process.exitCode = 1
}
