// Going back to a space whose chat ends with something that's drawn short, then grows as it loads, for check.ts: a
// picture the user attached, and an MCP App's page. pictures.ts has the pictures in replies, which keep their room.
import type { Page } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'
import { png } from './pictures.ts'

/** The spaces, what says each one's last part is in at its full size, and the part whose height is watched. */
export const RETURNS_SPACES = [
  { id: 'phoneattached', name: 'Receipts', what: 'a picture the user attached', grown: '[data-item-kind="user"] img[alt="photo.png"]', px: 150, watched: '[data-item-kind="user"] img[alt="photo.png"]' },
  { id: 'phoneapp', name: 'Seat map', what: "an app's page", grown: '[data-tool-frame] iframe', px: 400, watched: ':is([data-tool-frame], [data-tool-frame-loading])' },
  // The same, once the browser has dropped the picture from its memory, as a phone does: each visit asks for it afresh,
  // over a link that takes LINK_MS.
  { id: 'phoneattached', name: 'Receipts', what: 'a picture the user attached that the browser dropped', grown: '[data-item-kind="user"] img[alt="photo.png"]', px: 150, watched: '[data-item-kind="user"] img[alt="photo.png"]', dropped: true },
] as const

const LINK_MS = 60
const FRAME_ID = 'phone-0123456789ab'
// An app's page as the MCP Apps SDK runs one: it says how tall it is as it starts, still empty, and again once it has the
// tool's result.
const APP = `<!doctype html><p>Seats</p><script>
const say = (method, params) => parent.postMessage({ jsonrpc: '2.0', method, params }, '*')
const size = (height) => say('ui/notifications/size-changed', { height })
addEventListener('message', (e) => e.data?.method === 'ui/notifications/tool-result' && size(420))
size(60)
say('ui/notifications/initialized', {})
</script>`

/** Writes both spaces' chats: a long reply, so the chat scrolls, then the part that grows and a short reply. */
export function seedReturns(garage: string, at: (n: number) => string) {
  const long = 'It went well, and there is more to say about it. '.repeat(40)
  const write = (index: number, end: object[]) => {
    const { id, name } = RETURNS_SPACES[index]!
    const dir = join(garage, 'chats', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ id, name, folders: [], files: [], engine: 'fake', archived: false, createdAt: at(0), order: 3 + index }))
    const log = [
      { type: 'user.message', text: 'How did it go?' },
      { type: 'turn.started' },
      { type: 'text.completed', text: long },
      { type: 'turn.completed' },
      ...end,
      { type: 'text.completed', text: 'That is all of it.' },
      { type: 'turn.completed' },
    ]
    writeFileSync(join(dir, 'log.jsonl'), log.map((e, i) => JSON.stringify({ at: at(i + 1), ...e }) + '\n').join(''))
    return dir
  }
  const photo = png(600, 400)
  const attachments = join(garage, 'chats', RETURNS_SPACES[0].id, 'attachments')
  mkdirSync(attachments, { recursive: true })
  const path = join(attachments, 'photo.png')
  writeFileSync(path, photo)
  write(0, [{ type: 'user.message', text: 'And this one?', attachments: [{ name: 'photo.png', path, mimeType: 'image/png', size: photo.length }] }, { type: 'turn.started' }])
  const app = write(1, [
    { type: 'user.message', text: 'Show me the seats.' },
    { type: 'turn.started' },
    { type: 'tool.started', toolId: 'seats', name: 'Seats', kind: 'mcp', summary: 'Show the seats', input: {} },
    { type: 'tool.completed', toolId: 'seats', output: 'Shown', isError: false, frame: { id: FRAME_ID, extension: 'mcp', label: 'Seat map' } },
  ])
  mkdirSync(join(app, 'tool-frames'), { recursive: true })
  writeFileSync(join(app, 'tool-frames', `${FRAME_ID}.json`), JSON.stringify({ html: APP, label: 'Seat map', extension: 'mcp', input: {}, result: {}, tool: { name: 'seats' }, toolName: 'seats' }))
}

/**
 * Kothar at an address with no token in it, as a paired phone has: the browser may keep its pictures, where an answer to an
 * address with the token is never kept (core server.ts). Passes everything on, adding the token.
 */
export async function withoutToken(kotharUrl: string) {
  const { port, hash } = new URL(kotharUrl)
  const token = new URLSearchParams(hash.slice(1)).get('token')!
  const path = (url: string) => `${url}${url.includes('?') ? '&' : '?'}token=${token}`
  const headers = ({ headers }: IncomingMessage) => ({ ...headers, host: `127.0.0.1:${port}`, ...(headers.origin && { origin: `http://127.0.0.1:${port}` }) })
  const server = createServer((from, to) => {
    const files = /^\/chats\//.test(from.url!)
    const asked = request({ port, method: from.method, path: files ? path(from.url!) : from.url, headers: headers(from) }, (answer) => {
      const kept = { ...answer.headers }
      if (files) delete kept['cache-control']
      to.writeHead(answer.statusCode!, kept)
      answer.pipe(to)
    })
    asked.on('error', () => to.destroy())
    from.pipe(asked)
  })
  server.on('upgrade', (from, socket, head) => {
    const core = connect(Number(port), '127.0.0.1', () => {
      core.write(`GET ${path(from.url!)} HTTP/1.1\r\n${Object.entries(headers(from)).map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`)
      core.write(head)
      core.pipe(socket).pipe(core)
    })
    core.on('error', () => socket.destroy())
    socket.on('error', () => core.destroy())
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}

/** From here on, each attached picture drawn gets an address of its own (`visit`), so the browser has none in memory. */
const dropPictures = (page: Page, on: boolean) =>
  page.evaluate((on) => {
    const w = window as unknown as { dropped?: boolean }
    if (w.dropped === undefined) {
      const { setAttribute } = Element.prototype
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
      let visit = 0
      const afresh = (url: string) => (w.dropped && url.includes('/attachments/') ? `${url}${url.includes('?') ? '&' : '?'}visit=${++visit}` : url)
      // React may set it either way.
      Object.defineProperty(HTMLImageElement.prototype, 'src', { ...src, set(url) { src.set!.call(this, afresh(url)) } })
      HTMLImageElement.prototype.setAttribute = function (name, value) {
        setAttribute.call(this, name, name === 'src' ? afresh(value) : value)
      }
    }
    w.dropped = on
  }, on)

/** Keeps every height the watched part is drawn at, from its first frame, without itself making the page lay out. */
const watch = (page: Page, parts: string) =>
  page.evaluate((parts) => {
    const w = window as unknown as { drawn: number[] }
    w.drawn = []
    const seen = new WeakSet<Element>()
    const sizes = new ResizeObserver((entries) => entries.forEach((e) => w.drawn.push(Math.round(e.borderBoxSize[0]!.blockSize))))
    new MutationObserver(() => {
      for (const part of document.querySelectorAll(parts)) {
        if (seen.has(part)) continue
        seen.add(part)
        sizes.observe(part)
      }
    }).observe(document.body, { childList: true, subtree: true })
  }, parts)

/**
 * How far below the view the chat's end is, once its last part is in at full size and nothing has moved for 20 frames,
 * and whether that part was drawn shorter on the way: if it never was, nothing was tested.
 */
const settled = (page: Page, grown: string, px: number) =>
  page.evaluate(
    async ([grown, px]) => {
      const w = window as unknown as { drawn: number[] }
      const list = () => document.querySelector('[data-transcript-scroller]')!
      for (let still = 0, was = ''; still < 20; ) {
        await new Promise((r) => requestAnimationFrame(r))
        const now = `${list().scrollTop} ${list().scrollHeight}`
        still = now === was && (list().querySelector<HTMLElement>(grown)?.offsetHeight ?? 0) >= px ? still + 1 : 0
        was = now
      }
      // A part leaving the page is reported at 0.
      const drawn = w.drawn.filter((height) => height > 0)
      w.drawn = []
      return { gap: Math.round(list().scrollHeight - list().scrollTop - list().clientHeight), drawn, short: Math.min(...drawn) < drawn.at(-1)! - 1 }
    },
    [grown, px] as const,
  )

/** Goes back to each space `returns` times, as it is and then with something reading the layout meanwhile (pictures.ts). */
export async function returnsPass(page: Page, open: (space: string) => Promise<unknown>, other: string, returns: number, expectThat: (ok: boolean, what: string) => void) {
  const watched = RETURNS_SPACES.map((space) => space.watched).join()
  await watch(page, watched)
  await page.route(/[?&]visit=/, (route) => setTimeout(() => void route.continue().catch(() => {}), LINK_MS))
  for (const reads of [false, true]) {
    if (reads) {
      await page.evaluate((parts) => {
        const read = () => {
          void document.querySelector('[data-transcript-scroller]')?.scrollHeight
          const part = document.querySelector<HTMLElement>(parts)
          if (part) (window as unknown as { drawn: number[] }).drawn.push(part.offsetHeight)
          setTimeout(read, 5)
        }
        read()
      }, watched)
    }
    for (const { id, what, grown, px, ...space } of RETURNS_SPACES) {
      await dropPictures(page, 'dropped' in space)
      const how = reads ? ', with the layout read as it loads' : ''
      await open(other)
      await open(id)
      const first = await settled(page, grown, px)
      const gaps: number[] = []
      const heights = new Set<string>()
      let shrank = 0
      for (let i = 0; i < returns; i++) {
        await open(other)
        await open(id)
        const { gap, drawn, short } = await settled(page, grown, px)
        if (gap > 1) gaps.push(gap)
        if (short) shrank++
        heights.add(drawn.filter((height, i) => height !== drawn[i - 1]).join('→'))
      }
      console.log(`     ${what}${how}: drawn at ${[...new Set(first.drawn)].join('→')} px at first, then ${[...heights].join(' or ')}; short first in ${shrank} of ${returns} returns`)
      expectThat(!gaps.length, `a chat ending with ${what} is at its newest message each time it's gone back to${how}${gaps.length ? `: ${gaps.length} of ${returns} stopped short, by ${gaps.join(', ')} px` : ''}`)
    }
  }
}
