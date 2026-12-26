// The built UI, as the core serves it (server.ts serveUi): to the desktop window on this machine, and to a phone or
// another computer through Tailscale Serve or an SSH tunnel.
//
// - Text files (js, css, svg, json, html, the manifest) go out compressed, brotli or gzip as Accept-Encoding asks,
//   only to a request that came from elsewhere. The desktop window reads them over loopback, where compressing would
//   only cost time, so its startup is unchanged. Each file is compressed once, off the main thread, and kept in memory
//   until it changes on disk: about 0.3 MB for what a phone loads at first, a few MB with every late file.
// - Built files with a hash in their name (assets/<name>-<hash>.<ext>) never change under that name, so a browser may
//   keep them a year without asking again. Everything else (index.html, sw.js, the manifest, icons, the html view's
//   libraries in frame/) is asked about each time (no-cache) and answered 304 when unchanged, so an update shows at
//   once.
// - A file asked for under assets/ or frame/ that isn't there is a 404, never the app's page: after an update the old
//   page's late files are gone, and the page in their place would be kept under a file's name.
import { createReadStream, statSync, type Stats } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { extname, join, sep } from 'node:path'
import { pipeline } from 'node:stream'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
}
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest'])
// Smaller than this, compressing saves less than a packet.
const MIN_COMPRESS_BYTES = 1024
// Bigger than this isn't kept in memory compressed (nothing in the build comes close: mermaid is ~3 MB).
const MAX_COMPRESS_BYTES = 32 * 1024 * 1024
// Brotli 6 and gzip 6: within ~10% of brotli's best on the app's main file, in ~15 ms rather than ~1.2 s, so the
// first open from a phone never waits on it.
const BROTLI_QUALITY = 6
const GZIP_LEVEL = 6
// Vite's content hash: 8 characters of base64url before the extension.
const HASHED = /^assets\/(?:[^/]+\/)*[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/
const IMMUTABLE = 'public, max-age=31536000, immutable'
// Folders of built files only: a missing one is a 404, not the app's page.
const FILES_ONLY = /^(assets|frame)\//
// The app's page, never inside another's frame: not another site's, nor another program's on another port of the
// Tailscale name. Sandboxed pages are drawn from srcdoc and files come from their own routes, so nothing frames it.
const NO_FRAMING = { 'content-security-policy': "frame-ancestors 'none'", 'x-frame-options': 'DENY' }

// ?color= on the manifest: the colour an installed app's bars and splash take, while Kothar is set to Light or Dark
// (ui/src/themes.tsx).
const BAR_COLOR = /^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

export type Encoding = 'br' | 'gzip'

/** Which encoding to send for an Accept-Encoding header: brotli before gzip, and neither when refused with q=0. */
export function chooseEncoding(header: string | string[] | undefined): Encoding | undefined {
  const quality = new Map<string, number>()
  for (const part of String(header ?? '').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';')
    if (!name) continue
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
    const value = q ? Number(q.slice(2)) : 1
    quality.set(name, Number.isFinite(value) ? value : 0)
  }
  const accepts = (name: Encoding) => (quality.get(name) ?? quality.get('*') ?? 0) > 0
  if (accepts('br')) return 'br'
  if (accepts('gzip')) return 'gzip'
  return undefined
}

const brotli = promisify(brotliCompress)
const gzipped = promisify(gzip)

/** Each file's compressed copies, made once and kept until the file changes. */
function compressedCache() {
  const kept = new Map<string, { size: number; mtimeMs: number; body: Promise<Buffer> }>()
  return (file: string, stats: Stats, encoding: Encoding): Promise<Buffer> => {
    const key = `${encoding}:${file}`
    const found = kept.get(key)
    if (found && found.size === stats.size && found.mtimeMs === stats.mtimeMs) return found.body
    const body = readFile(file).then((bytes) =>
      encoding === 'br'
        ? brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
        : gzipped(bytes, { level: GZIP_LEVEL }),
    )
    kept.set(key, { size: stats.size, mtimeMs: stats.mtimeMs, body })
    // A failure isn't kept: the next request tries again.
    body.catch(() => kept.get(key)?.body === body && kept.delete(key))
    return body
  }
}

const statFile = (file: string) => {
  try {
    const stats = statSync(file)
    return stats.isFile() ? stats : undefined
  } catch {
    return undefined
  }
}

/** Whether a request names this exact version (If-None-Match), or one no older than it (If-Modified-Since, without one). */
function unchanged(request: IncomingMessage, etag: string, stats: Stats) {
  const match = request.headers['if-none-match']
  if (match !== undefined) return match.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag || tag.trim() === '*')
  const since = Date.parse(request.headers['if-modified-since'] ?? '')
  return Number.isFinite(since) && Math.floor(stats.mtimeMs / 1000) * 1000 <= since
}

/**
 * Sends a file as an answer's body, its headers already written. A file that fails as it's read (gone, unreadable) cuts
 * off this answer and nothing else, and one whose reader leaves halfway is closed.
 */
export function sendFile(file: string, response: ServerResponse) {
  pipeline(createReadStream(file), response, () => {})
}

/**
 * Serves the built UI in `uiDir`. `remote`: the request didn't come straight from this machine, so text files may go
 * compressed. A request that carries a token in its URL is never compressed or kept (it's answered no-store).
 */
export function staticFiles(uiDir: string) {
  const compressed = compressedCache()
  const index = join(uiDir, 'index.html')
  return async (request: IncomingMessage, response: ServerResponse, remote: boolean) => {
    const url = new URL(request.url ?? '/', 'http://ui')
    const asked = join(uiDir, url.pathname)
    const inside = asked.startsWith(uiDir + sep)
    let file = index
    let stats = inside ? statFile(asked) : undefined
    if (stats) file = asked
    else if (inside && FILES_ONLY.test(asked.slice(uiDir.length + 1))) return response.writeHead(404).end()
    else stats = statFile(index)
    if (!stats) return response.writeHead(404).end(`No UI build in ${uiDir}`)
    const name = file.slice(uiDir.length + 1)
    const ext = extname(file)
    const color = url.searchParams.get('color') ?? ''
    if (name === 'manifest.webmanifest' && BAR_COLOR.test(color)) {
      const manifest = await readFile(file, 'utf8').then(JSON.parse).catch(() => undefined)
      if (!manifest) return response.writeHead(404).end()
      const body = JSON.stringify({ ...manifest, theme_color: `#${color}`, background_color: `#${color}` })
      response.writeHead(200, { 'content-type': CONTENT_TYPES[ext], 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(body)) })
      return void response.end(request.method === 'HEAD' ? undefined : body)
    }
    const withToken = url.searchParams.has('token')
    const canCompress = COMPRESSIBLE.has(ext) && stats.size >= MIN_COMPRESS_BYTES && stats.size <= MAX_COMPRESS_BYTES
    const encoding = remote && canCompress && !withToken ? chooseEncoding(request.headers['accept-encoding']) : undefined
    // Size and time of change in hex, then the encoding: each copy its own tag, as each has its own bytes.
    const etag = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}${encoding ? `-${encoding}` : ''}"`
    const headers: OutgoingHttpHeaders = {
      'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
      ...(file === index && NO_FRAMING),
      // The phone's service worker may look after the whole app, from / (sw.js).
      ...(name === 'sw.js' && { 'service-worker-allowed': '/' }),
      ...(canCompress && { vary: 'Accept-Encoding' }),
      ...(withToken
        ? { 'cache-control': 'no-store' }
        : { 'cache-control': HASHED.test(name) ? IMMUTABLE : 'no-cache', etag, 'last-modified': stats.mtime.toUTCString() }),
    }
    if (!withToken && (request.method === 'GET' || request.method === 'HEAD') && unchanged(request, etag, stats)) {
      delete headers['content-type']
      return response.writeHead(304, headers).end()
    }
    if (encoding) {
      let body: Buffer
      try {
        body = await compressed(file, stats, encoding)
      } catch {
        return sendPlain()
      }
      if (response.destroyed) return
      response.writeHead(200, { ...headers, 'content-encoding': encoding, 'content-length': String(body.length) })
      return void response.end(request.method === 'HEAD' ? undefined : body)
    }
    return sendPlain()

    function sendPlain() {
      const plain = { ...headers, 'content-length': String(stats!.size) }
      if (encoding) plain.etag = etag.replace(`-${encoding}"`, '"')
      response.writeHead(200, plain)
      if (request.method === 'HEAD') return void response.end()
      sendFile(file, response)
    }
  }
}
