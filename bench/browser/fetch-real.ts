// Saves local copies of heavy real pages for the bench: node bench/browser/fetch-real.ts (CHROME: a Chrome or Chromium to
// render them with; it runs headless on a throwaway profile). Each page is opened, scrolled to the bottom so lazy parts
// load, and saved as its rendered DOM with scripts, iframes and preloads removed and its stylesheets inlined, so it
// shows the same with no network. The copies go to bench/browser/real/ (not committed: they're other sites' pages);
// real/manifest.json records where and when each came from, its size and hash.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CHROME = process.env.CHROME ?? 'google-chrome'
export const REAL = [
  { name: 'hn', note: 'Hacker News comment thread (544 comments)', url: 'https://news.ycombinator.com/item?id=50982847' },
  { name: 'github-pr', note: 'GitHub pull request with 208 comments, conversation tab (logged out)', url: 'https://github.com/microsoft/TypeScript/pull/40336' },
  { name: 'python-docs', note: 'Python docs: Built-in Types (one long reference page)', url: 'https://docs.python.org/3/library/stdtypes.html' },
  { name: 'ikea-grid', note: 'IKEA US chairs category: product grid', url: 'https://www.ikea.com/us/en/cat/chairs-fu002/' },
]
const dir = join(import.meta.dirname, 'real')
mkdirSync(dir, { recursive: true })

const profile = mkdtempSync(join(tmpdir(), 'kb-fetch-'))
const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-sandbox', '--window-size=1280,800', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const wsUrl = await new Promise<string>((resolve, reject) => {
  let said = ''
  chrome.stderr!.on('data', (c) => {
    said += String(c)
    const found = /DevTools listening on (ws:\/\/\S+)/.exec(said)
    if (found) resolve(found[1]!)
  })
  chrome.on('exit', () => reject(new Error(said)))
})

const ws = new WebSocket(wsUrl)
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }))
let next = 1
const waiting = new Map<number, (m: any) => void>()
const listeners = new Set<(m: any) => void>()
ws.addEventListener('message', (event) => {
  const message = JSON.parse(String(event.data))
  if (message.id && waiting.has(message.id)) {
    waiting.get(message.id)!(message)
    waiting.delete(message.id)
  } else for (const l of listeners) l(message)
})
const send = (method: string, params: object = {}, sessionId?: string): Promise<any> =>
  new Promise((resolve, reject) => {
    const id = next++
    waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)))
    ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
  })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const manifest: Record<string, unknown>[] = []
for (const page of REAL) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  await send('Page.enable', {}, sessionId)
  await send('Network.enable', {}, sessionId)
  const sheets = new Map<string, string>()
  const onMessage = (m: any) => {
    if (m.sessionId === sessionId && m.method === 'Network.responseReceived' && m.params.type === 'Stylesheet') sheets.set(m.params.response.url, m.params.requestId)
  }
  listeners.add(onMessage)
  const loaded = new Promise<void>((resolve) => {
    const on = (m: any) => {
      if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') {
        listeners.delete(on)
        resolve()
      }
    }
    listeners.add(on)
  })
  await send('Page.navigate', { url: page.url }, sessionId)
  await Promise.race([loaded, sleep(30_000)])
  // Scroll down in steps so lazy parts load, then back to the top.
  for (let i = 0; i < 40; i++) {
    const { result } = await send('Runtime.evaluate', { expression: 'window.scrollBy(0, 1500); Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight', returnByValue: true }, sessionId)
    await sleep(250)
    if (result.value === true) break
  }
  await send('Runtime.evaluate', { expression: 'scrollTo(0, 0)' }, sessionId)
  await sleep(2000)
  const css: Record<string, string> = {}
  for (const [url, requestId] of sheets) {
    try {
      const { body, base64Encoded } = await send('Network.getResponseBody', { requestId }, sessionId)
      css[url] = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body
    } catch {}
  }
  listeners.delete(onMessage)
  const expression = `(() => {
    const css = ${JSON.stringify(css)}
    for (const link of [...document.querySelectorAll('link[rel~="stylesheet"]')]) {
      const text = css[link.href]
      if (text === undefined) { link.remove(); continue }
      const style = document.createElement('style')
      style.textContent = text.replace(/@import[^;]+;/g, '')
      link.replaceWith(style)
    }
    for (const el of [...document.querySelectorAll('script, noscript, iframe, link[rel~="preload"], link[rel~="modulepreload"], link[rel~="prefetch"], link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="manifest"], base')]) el.remove()
    for (const el of document.querySelectorAll('[srcset]')) el.removeAttribute('srcset')
    for (const el of document.querySelectorAll('img[loading="lazy"]')) el.removeAttribute('loading')
    return '<!doctype html>\\n' + document.documentElement.outerHTML
  })()`
  const { result } = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)
  const html: string = result.value
  writeFileSync(join(dir, `${page.name}.html`), html)
  const sha256 = createHash('sha256').update(html).digest('hex')
  manifest.push({ ...page, saved: new Date().toISOString(), bytes: Buffer.byteLength(html), sha256 })
  console.error(`${page.name}: ${Buffer.byteLength(html).toLocaleString('en')} bytes`)
  await send('Target.closeTarget', { targetId })
}
writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
ws.close()
const exited = new Promise((r) => chrome.once('exit', r))
chrome.kill()
await exited
rmSync(profile, { recursive: true, force: true })
