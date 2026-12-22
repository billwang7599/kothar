// What the quiet tab does with "Leave site?" (the page's own script run on a stand-in) and with a PDF the tab opens.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, afterEach, expect, it } from 'vitest'
import { until } from '@kothar/core/test-wait'
import { CdpClient } from './client.ts'
import { BINDING, createQuiet, isDownload, isPdf, QUIET_SCRIPT } from './quiet.ts'
import { fakeBrowser } from './test-cdp.ts'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const h = (headers: Record<string, string>) => Object.entries(headers).map(([name, value]) => ({ name, value }))

// QUIET_SCRIPT on a bare window: its listeners, what it sends through the binding, and leaving the page.
function windowWithScript() {
  const sent: { t: string }[] = []
  const listeners: { type: string; listener: (event: unknown) => void }[] = []
  const window: Record<string, unknown> = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners.push({ type, listener })
    },
    removeEventListener(type: string, listener: unknown) {
      const at = listeners.findIndex((l) => l.type === type && l.listener === listener)
      if (at >= 0) listeners.splice(at, 1)
    },
    navigator: {},
    document: { addEventListener() {} },
    HTMLAnchorElement: class {},
    EventTarget: class {},
    setTimeout,
    [BINDING]: (payload: string) => sent.push(JSON.parse(payload)),
  }
  window.window = window
  runInNewContext(QUIET_SCRIPT, window)
  // Leaving: Chrome fires beforeunload at every listener on the window, in order, until one stops it.
  const leave = () => {
    let stopped = false
    let prevented = false
    const event = { type: 'beforeunload', stopImmediatePropagation: () => (stopped = true), preventDefault: () => (prevented = true), returnValue: '' }
    for (const { type, listener } of [...listeners]) {
      if (type !== 'beforeunload' || stopped) continue
      listener(event)
    }
    // Chrome would ask the user if the real event was held back.
    return { asked: prevented || !!event.returnValue }
  }
  return { window, run: (code: string) => runInNewContext(code, window), leave, sent, listeners }
}

it("never lets the page ask to stay, runs its leaving code on a stand-in, and tells only when it asked", () => {
  const w = windowWithScript()
  w.run(`saved = 0; addEventListener('beforeunload', () => { saved++ })`)
  expect(w.leave()).toEqual({ asked: false })
  expect(w.window.saved).toBe(1)
  expect(w.sent).toEqual([])

  // The page asks in each of the ways a page can: preventDefault, returnValue, an onbeforeunload that returns text.
  for (const ask of [
    `addEventListener('beforeunload', (e) => e.preventDefault())`,
    `window.addEventListener('beforeunload', (e) => { e.returnValue = 'Unsaved changes' })`,
    `onbeforeunload = () => 'Unsaved changes'`,
  ]) {
    const page = windowWithScript()
    page.run(ask)
    expect(page.leave()).toEqual({ asked: false })
    expect(page.sent).toEqual([{ t: 'left' }])
    // Only Kothar's own listener is on the real window.
    expect(page.listeners.filter((l) => l.type === 'beforeunload')).toHaveLength(1)
  }

  // A listener the page takes away again doesn't count; other events go to the window as before.
  const removed = windowWithScript()
  removed.run(`const ask = (e) => e.preventDefault(); addEventListener('beforeunload', ask); removeEventListener('beforeunload', ask); addEventListener('load', () => {})`)
  removed.leave()
  expect(removed.sent).toEqual([])
  expect(removed.listeners.map((l) => l.type)).toEqual(['beforeunload', 'load'])
})

it('tells a PDF apart from a download and from a page', () => {
  expect(isPdf(200, h({ 'content-type': 'application/pdf' }))).toBe(true)
  expect(isPdf(200, h({ 'Content-Type': 'application/x-pdf; charset=binary' }))).toBe(true)
  expect(isPdf(200, h({ 'content-type': 'text/html' }))).toBe(false)
  expect(isPdf(404, h({ 'content-type': 'application/pdf' }))).toBe(false)
  expect(isPdf(undefined, [])).toBe(false)
  // An attached PDF was a download already.
  expect(isDownload(200, h({ 'content-type': 'application/pdf', 'content-disposition': 'attachment' }))).toBe(true)
})

async function quietTab() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-quiet-leave-')))
  dirs.push(folder)
  const browser = await fakeBrowser((method) => {
    if (method === 'Fetch.getResponseBody') return { body: Buffer.from('%PDF-1.4 report').toString('base64'), base64Encoded: true }
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'MAIN' } } }
    return {}
  })
  cleanups.push(browser.close)
  const client = await CdpClient.connect(browser.endpoint)
  cleanups.push(() => client.close())
  const quiet = createQuiet({ client, folder: () => folder, allowDownloads: () => true, intercept: true })
  cleanups.push(() => quiet.stop())
  await quiet.prepare('S1')
  const sent = (method: string) => browser.peer.calls.filter((c) => c.method === method)
  const paused = (requestId: string, url: string, frameId: string) =>
    browser.peer.emit('Fetch.requestPaused', { requestId, frameId, request: { url }, resourceType: 'Document', responseStatusCode: 200, responseHeaders: h({ 'content-type': 'application/pdf' }) }, 'S1')
  return { quiet, sent, paused, folder, peer: browser.peer }
}

it('saves a PDF the tab opens as a download, named .pdf, and leaves one inside a frame of the page alone', async () => {
  const t = await quietTab()
  t.paused('R1', 'https://bank.test/statement?id=7&sig=secret', 'MAIN')
  await until(() => t.sent('Fetch.failRequest').length === 1)
  await t.quiet.settled('S1')
  expect(readFileSync(join(t.folder, 'statement.pdf'), 'utf8')).toBe('%PDF-1.4 report')
  expect(t.quiet.notes('S1')).toEqual([`Downloaded statement.pdf from https://bank.test/statement: saved to ${join(t.folder, 'statement.pdf')} (15 bytes).`])

  t.paused('R2', 'https://bank.test/embedded.pdf', 'FRAME')
  await until(() => t.sent('Fetch.continueResponse').length === 1)
  expect(t.sent('Fetch.continueResponse')[0]).toMatchObject({ params: { requestId: 'R2' }, sessionId: 'S1' })
  expect(t.sent('Fetch.failRequest')).toHaveLength(1)
  expect(t.quiet.notes('S1')).toEqual([])
})

it('tells the agent the page was left although it asked to stay', async () => {
  const t = await quietTab()
  t.peer.emit('Runtime.bindingCalled', { name: BINDING, payload: JSON.stringify({ t: 'left' }), executionContextId: 1 }, 'S1')
  await until(() => t.quiet.notes('S1').some((n) => n.startsWith('The page asked to confirm leaving')))
})
