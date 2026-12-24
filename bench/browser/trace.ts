// Where one Kothar Browser action's time goes: every DevTools call it makes, when it started (ms after the action
// began) and how long Chrome took to answer. The gaps between calls are Kothar waiting (for a quiet network, mostly).
//   node bench/browser/trace.ts [page path, default /real/hn when saved, else /docs]
// Bench only: it wraps CdpClient.send from outside, nothing in the product changes.
import { CdpClient } from '../../extensions/browser/client.ts'
import { newTools, run } from '../../extensions/browser/bench/harness.ts'
import { startChrome } from './chrome.ts'
import { realAvailable, servePages } from './pages.ts'

const heavy = process.argv[2] ?? (realAvailable().includes('/real/hn') ? '/real/hn' : '/docs')
let t0 = 0
const send = CdpClient.prototype.send
CdpClient.prototype.send = async function (this: CdpClient, method: string, ...rest: unknown[]) {
  const start = performance.now()
  try {
    return await (send as (...a: unknown[]) => Promise<unknown>).call(this, method, ...rest)
  } finally {
    console.log(`  +${(start - t0).toFixed(0).padStart(5)} ms  ${method.padEnd(34)} ${(performance.now() - start).toFixed(1)} ms`)
  }
} as typeof send

const { base, close } = await servePages()
const chrome = await startChrome()
const tools = newTools(async () => chrome.endpoint)
const step = async (label: string, work: () => Promise<unknown>) => {
  console.log(label)
  t0 = performance.now()
  const result = await work()
  console.log(`  = ${(performance.now() - t0).toFixed(0)} ms\n`)
  return String(result)
}
const refOf = (text: string, label: string) => /\[(e\d+)\]/.exec(text.split('\n').find((l) => l.includes(label)) ?? '')?.[1]

// Warm up Node's own fetch and WebSocket first: their first use in a process costs ~100–400 ms that a running Kothar
// has long paid.
await (await fetch(`${chrome.endpoint}/json/version`)).text()
await step('connect (first call)', () => run(tools, 'browser_tabs', { action: 'list' }))
await step('open /article', () => run(tools, 'browser_open', { url: `${base}/article` }))
const form = await step('open /form', () => run(tools, 'browser_open', { url: `${base}/form` }))
await step('type into "Full name"', () => run(tools, 'browser_type', { ref: refOf(form, 'textbox "Full name"'), text: 'Ada' }))
await step('click "Create account" (fetches 40 ms)', () => run(tools, 'browser_act', { action: 'click', ref: refOf(form, 'button "Create account"') }))
const page = await step(`open ${heavy}`, () => run(tools, 'browser_open', { url: `${base}${heavy}` }))
await step(`snapshot ${heavy}`, () => run(tools, 'browser_snapshot', {}))
const field = refOf(page, 'textbox') ?? refOf(page, 'searchbox') ?? refOf(page, 'combobox')
if (field) await step(`type on ${heavy}`, () => run(tools, 'browser_type', { ref: field, text: 'shoes' }))
await tools.stop()
await chrome.stop()
close()
