import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it } from 'vitest'
import { until } from '@kothar/core/test-wait'
import { FORWARDED } from './chrome-extension/agent.js'
import { CdpClient } from './client.ts'
import { passesQuietEvents } from './index.ts'
import { AUTO_SETTING, BINDING, createQuiet, fileNameOf, freeName, isDownload, QUIET_SCRIPT } from './quiet.ts'
import { fakeBrowser, type Peer } from './test-cdp.ts'

const dirs: string[] = []
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-quiet-')))
  dirs.push(dir)
  return dir
}
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const h = (headers: Record<string, string>) => Object.entries(headers).map(([name, value]) => ({ name, value }))

it('tells a download from a page the way Chrome does: an attachment, or a type it would not show', () => {
  expect(isDownload(200, h({ 'Content-Disposition': 'attachment; filename="a.zip"', 'Content-Type': 'text/html' }))).toBe(true)
  expect(isDownload(200, h({ 'content-type': 'application/zip' }))).toBe(true)
  expect(isDownload(200, h({ 'content-type': 'application/octet-stream' }))).toBe(true)
  for (const shown of ['text/html; charset=utf-8', 'application/pdf', 'image/png', 'application/json', 'video/mp4', 'image/svg+xml']) {
    expect(isDownload(200, h({ 'content-type': shown }))).toBe(false)
  }
  // Redirects, errors and empty answers are the page's, not files.
  expect(isDownload(302, h({ 'content-type': 'application/zip' }))).toBe(false)
  expect(isDownload(404, h({ 'content-disposition': 'attachment' }))).toBe(false)
  expect(isDownload(204, h({ 'content-type': 'application/zip' }))).toBe(false)
  expect(isDownload(undefined, [])).toBe(false)
})

it('names a download safely: its own name, else the address, never a path or a hidden file', () => {
  expect(fileNameOf(h({ 'content-disposition': 'attachment; filename="report.zip"' }), 'https://x.test/get?id=1')).toBe('report.zip')
  expect(fileNameOf(h({ 'content-disposition': "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf" }), 'https://x.test/')).toBe('résumé.pdf')
  expect(fileNameOf([], 'https://x.test/files/data%20set.csv?sig=secret')).toBe('data set.csv')
  expect(fileNameOf(h({ 'content-disposition': 'attachment; filename="../../.ssh/id_rsa"' }), 'https://x.test/')).toBe('id_rsa')
  expect(fileNameOf(h({ 'content-disposition': 'attachment; filename=".bashrc"' }), 'https://x.test/')).toBe('bashrc')
  expect(fileNameOf([], 'blob:https://x.test/1234', 'chart.png')).toBe('chart.png')
  expect(fileNameOf([], 'data:')).toBe('download')
  const dir = tempDir()
  expect(freeName(dir, 'a.zip')).toBe('a.zip')
  writeFileSync(join(dir, 'a.zip'), '')
  writeFileSync(join(dir, 'a (1).zip'), '')
  expect(freeName(dir, 'a.zip')).toBe('a (2).zip')
})

it('its page script is plain JavaScript that Chrome can run, and reports through the binding', () => {
  expect(() => new Function(QUIET_SCRIPT)).not.toThrow()
  // What it turns down, and that it takes the binding away from the page's own scripts.
  for (const api of ['requestPermission', 'getCurrentPosition', 'getUserMedia', 'readText', 'beforeunload', `window.${BINDING}`]) {
    expect(QUIET_SCRIPT).toContain(api)
  }
})

it('the Kothar Chrome extension passes on what keeps a tab quiet, from the version that does', () => {
  for (const event of ['Fetch.requestPaused', 'Runtime.bindingCalled', 'Page.fileChooserOpened']) expect(FORWARDED.has(event)).toBe(true)
  expect(passesQuietEvents('1.6.0')).toBe(true)
  expect(passesQuietEvents('1.10.0')).toBe(true)
  expect(passesQuietEvents('2.0')).toBe(true)
  expect(passesQuietEvents('1.5.9')).toBe(false)
  expect(passesQuietEvents(undefined)).toBe(false)
})

// A tab on a fake browser, set up by createQuiet, with the test playing Chrome's part.
async function quietTab({ allow = true, intercept = true, noFolder = false } = {}) {
  const folder = noFolder ? undefined : tempDir()
  const bodies = new Map<string, string>()
  const browser = await fakeBrowser((method, params) => {
    if (method === 'Fetch.getResponseBody') return { body: Buffer.from(bodies.get(params.requestId) ?? '').toString('base64'), base64Encoded: true }
    return {}
  })
  cleanups.push(browser.close)
  const client = await CdpClient.connect(browser.endpoint)
  cleanups.push(() => client.close())
  let allowed = allow
  const quiet = createQuiet({ client, folder: () => folder, allowDownloads: () => allowed, intercept })
  cleanups.push(() => quiet.stop())
  await quiet.prepare('S1')
  const peer: Peer = browser.peer
  const sent = (method: string) => peer.calls.filter((c) => c.method === method)
  const paused = (requestId: string, url: string, headers: Record<string, string>, body = '', status = 200) => {
    bodies.set(requestId, body)
    peer.emit('Fetch.requestPaused', { requestId, request: { url }, resourceType: 'Document', responseStatusCode: status, responseHeaders: h(headers) }, 'S1')
  }
  const fromPage = (message: object) => peer.emit('Runtime.bindingCalled', { name: BINDING, payload: JSON.stringify(message), executionContextId: 1 }, 'S1')
  return { quiet, peer, sent, paused, fromPage, folder, setAllowed: (on: boolean) => (allowed = on) }
}

it("sets a tab up on its own session only: focus without coming forward, no file picker, the page script, downloads off the response", async () => {
  const t = await quietTab()
  expect(t.sent('Emulation.setFocusEmulationEnabled')).toEqual([{ method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true }, sessionId: 'S1' }])
  expect(t.sent('Page.setInterceptFileChooserDialog')[0]).toMatchObject({ params: { enabled: true, cancel: true }, sessionId: 'S1' })
  expect(t.sent('Runtime.addBinding')[0]).toMatchObject({ params: { name: BINDING }, sessionId: 'S1' })
  expect(t.sent('Page.addScriptToEvaluateOnNewDocument')[0]).toMatchObject({ params: { source: QUIET_SCRIPT, runImmediately: true }, sessionId: 'S1' })
  expect(t.sent('Fetch.enable')).toEqual([
    { method: 'Fetch.enable', params: { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }, { urlPattern: 'file:*', requestStage: 'Request' }] }, sessionId: 'S1' },
  ])
  // Nothing browser-wide, which would reach the user's own tabs, and nothing brought forward.
  expect(t.peer.calls.filter((c) => !c.sessionId)).toEqual([])
  expect(t.peer.calls.some((c) => /^Browser\.|activateTarget|bringToFront/.test(c.method))).toBe(false)
  // Once per tab.
  await t.quiet.prepare('S1')
  expect(t.sent('Emulation.setFocusEmulationEnabled')).toHaveLength(1)
})

it("doesn't intercept on a connection that wouldn't pass the paused request on (an older Chrome extension)", async () => {
  const t = await quietTab({ intercept: false })
  expect(t.sent('Fetch.enable')).toEqual([])
  expect(t.sent('Emulation.setFocusEmulationEnabled')).toHaveLength(1)
})

it("lets a page's own response through at once, and saves a download in the space's folder instead of Chrome's", async () => {
  const t = await quietTab()
  t.paused('R1', 'https://shop.test/', { 'content-type': 'text/html' })
  await until(() => t.sent('Fetch.continueResponse').length === 1)
  expect(t.sent('Fetch.continueResponse')[0]).toMatchObject({ params: { requestId: 'R1' }, sessionId: 'S1' })

  t.paused('R2', 'https://shop.test/export?token=secret', { 'content-disposition': 'attachment; filename="orders.csv"' }, 'id,total\n1,9\n')
  await until(() => t.sent('Fetch.failRequest').length === 1)
  await t.quiet.settled('S1')
  expect(readFileSync(join(t.folder!, 'orders.csv'), 'utf8')).toBe('id,total\n1,9\n')
  // The navigation is called off, so the tab stays on its page with no error page and Chrome shows no download.
  expect(t.sent('Fetch.failRequest')).toEqual([{ method: 'Fetch.failRequest', params: { requestId: 'R2', errorReason: 'Aborted' }, sessionId: 'S1' }])
  const notes = t.quiet.notes('S1')
  expect(notes).toEqual([`Downloaded orders.csv from https://shop.test/export: saved to ${join(t.folder!, 'orders.csv')} (13 bytes).`])
  // Told once; the signed link's secret never shows.
  expect(t.quiet.notes('S1')).toEqual([])
  expect(notes.join()).not.toContain('secret')

  // The same name again keeps both.
  t.paused('R3', 'https://shop.test/export', { 'content-disposition': 'attachment; filename="orders.csv"' }, 'again')
  await until(() => t.sent('Fetch.failRequest').length === 2)
  expect(readdirSync(t.folder!).sort()).toEqual(['orders (1).csv', 'orders.csv'])
})

it('with downloads off, turns a download down and says where to turn them on, saving nothing', async () => {
  const t = await quietTab({ allow: false })
  t.paused('R1', 'https://shop.test/a.zip', { 'content-type': 'application/zip' }, 'zip')
  await until(() => t.sent('Fetch.failRequest').length === 1)
  expect(readdirSync(t.folder!)).toEqual([])
  expect(t.sent('Fetch.getResponseBody')).toEqual([])
  expect(t.sent('Fetch.failRequest')).toHaveLength(1)
  expect(t.quiet.notes('S1')).toEqual(["A download (a.zip) was turned down: downloads are off in Kothar's Settings → Browser. Ask the user if you need it."])
})

it('saves a file the page made, sent in parts, and says once per page what it turned down', async () => {
  const t = await quietTab()
  t.fromPage({ t: 'denied', kind: 'notifications' })
  t.fromPage({ t: 'denied', kind: 'notifications' })
  t.fromPage({ t: 'denied', kind: 'location' })
  t.fromPage({ t: 'file', id: 'f1', name: 'chart.png', url: 'blob:https://shop.test/1' })
  t.fromPage({ t: 'part', id: 'f1', data: Buffer.from('ab').toString('base64'), last: false })
  t.fromPage({ t: 'part', id: 'f1', data: Buffer.from('cd').toString('base64'), last: true })
  await until(() => existsSync(join(t.folder!, 'chart.png')))
  await t.quiet.settled('S1')
  expect(readFileSync(join(t.folder!, 'chart.png'), 'utf8')).toBe('abcd')
  expect(t.quiet.notes('S1')).toEqual([
    'The page asked for notifications; Kothar turned it down without showing the user a prompt.',
    'The page asked for location; Kothar turned it down without showing the user a prompt.',
    `Downloaded chart.png from a file the page made: saved to ${join(t.folder!, 'chart.png')} (4 bytes).`,
  ])
  // A new page gets the binding again (Chrome drops it), and may ask again, and the agent hears it again.
  t.peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://shop.test/2' } }, 'S1')
  await until(() => t.sent('Runtime.addBinding').length === 2)
  t.fromPage({ t: 'denied', kind: 'notifications' })
  await until(() => t.quiet.notes('S1').length === 1)
})

it("steps aside on a tab where the agent intercepts requests itself, and ignores other sessions' events", async () => {
  const t = await quietTab()
  t.peer.emit('Fetch.requestPaused', { requestId: 'X', request: { url: 'https://a.test/' }, responseStatusCode: 200, responseHeaders: [] }, 'OTHER')
  t.quiet.release('S1')(true)
  t.paused('R1', 'https://shop.test/a.zip', { 'content-type': 'application/zip' })
  // A later call shows nothing was sent for either.
  t.fromPage({ t: 'denied', kind: 'camera' })
  await until(() => t.quiet.notes('S1').length === 1)
  expect(t.sent('Fetch.continueResponse')).toEqual([])
  expect(t.sent('Fetch.getResponseBody')).toEqual([])
  expect(t.sent('Fetch.failRequest')).toEqual([])
})

it("takes the tab back when the agent's own command failed, with what was paused meanwhile", async () => {
  const t = await quietTab()
  const settle = t.quiet.release('S1')
  t.paused('R1', 'https://shop.test/', { 'content-type': 'text/html' })
  t.fromPage({ t: 'denied', kind: 'camera' })
  await until(() => t.quiet.notes('S1').length === 1)
  expect(t.quiet.guards('S1')).toBe(false)
  expect(t.sent('Fetch.continueResponse')).toEqual([])
  settle(false)
  await until(() => t.sent('Fetch.continueResponse').length === 1)
  expect(t.sent('Fetch.enable')).toHaveLength(2)
  expect(t.sent('Fetch.enable')[1]!.params).toEqual(t.sent('Fetch.enable')[0]!.params)
  expect(t.quiet.guards('S1')).toBe(true)
  // Once the agent has it, a later command of its own that fails leaves it the agent's.
  t.quiet.release('S1')(true)
  t.quiet.release('S1')(false)
  expect(t.quiet.guards('S1')).toBe(false)
  // A tab that isn't Kothar's to answer for (a frame's session) is left alone.
  t.quiet.release('OTHER')(false)
  await t.quiet.prepare('S2')
  expect(t.sent('Fetch.enable').map((c) => c.sessionId)).toEqual(['S1', 'S1', 'S2'])
})

it('says a picker was kept from showing, with how to fill a file field instead', async () => {
  const t = await quietTab()
  t.peer.emit('Page.fileChooserOpened', { frameId: 'T1', mode: 'selectSingle', backendNodeId: 9 }, 'S1')
  await until(() => {
    const notes = t.quiet.notes('S1')
    return notes.length === 1 && notes[0]!.includes('action upload')
  })
})

it("forgets a tab once it's gone: nothing kept for its session, and a note it never heard goes with it", async () => {
  const t = await quietTab()
  t.peer.emit('Page.fileChooserOpened', { frameId: 'T1', mode: 'selectSingle', backendNodeId: 9 }, 'S1')
  // A frame's session going (an event on the tab's own session) isn't the tab going.
  t.peer.emit('Target.detachedFromTarget', { sessionId: 'C1' }, 'S1')
  t.peer.emit('Target.detachedFromTarget', { sessionId: 'S1', targetId: 'T1' })
  // Set up afresh if it were ever asked again: it was forgotten.
  await until(async () => {
    await t.quiet.prepare('S1')
    return t.sent('Emulation.setFocusEmulationEnabled').length === 2
  })
  expect(t.quiet.notes('S1')).toEqual([])
})

it('turns a download down when the chat has no space folder to keep it in', async () => {
  const t = await quietTab({ noFolder: true })
  t.paused('R1', 'https://shop.test/a.zip', { 'content-type': 'application/zip' }, 'zip')
  await until(() => t.sent('Fetch.failRequest').length === 1)
  expect(t.quiet.notes('S1')).toEqual(['A download (a.zip) was turned down: this chat has no space folder to save it in.'])
})

it('is the setting Settings → Browser shows', () => {
  expect(AUTO_SETTING).toBe('autoPermissions')
})
