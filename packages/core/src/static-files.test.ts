import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { startServer } from './server.ts'
import { chooseEncoding } from './static-files.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// Text that compresses, past the size where compressing is worth it.
const SCRIPT = `export const rows = [${Array.from({ length: 400 }, (_, i) => `{ id: ${i}, name: "row ${i}" }`).join(', ')}]\n`
const PAGE = `<!doctype html><title>Kothar</title>${'<meta name="x" content="y">'.repeat(60)}`
const HASHED = 'assets/index-Ab3_x-9Z.js'

async function serve() {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-static-'))
  const uiDir = mkdtempSync(join(tmpdir(), 'kothar-static-ui-'))
  mkdirSync(join(uiDir, 'assets'))
  mkdirSync(join(uiDir, 'frame'))
  writeFileSync(join(uiDir, 'index.html'), PAGE)
  writeFileSync(join(uiDir, HASHED), SCRIPT)
  writeFileSync(join(uiDir, 'assets', 'tiny-AAAAAAAA.css'), 'a{color:red}')
  writeFileSync(join(uiDir, 'assets', 'KaTeX_Main-Regular-B22Nviop.woff2'), Buffer.alloc(4000, 7))
  writeFileSync(join(uiDir, 'frame', 'react.js'), SCRIPT)
  writeFileSync(join(uiDir, 'sw.js'), `// sw\n${SCRIPT}`)
  writeFileSync(join(uiDir, 'manifest.webmanifest'), JSON.stringify({ name: 'Kothar', icons: Array.from({ length: 100 }, (_, i) => ({ src: `/icon-${i}.png`, sizes: '192x192' })) }))
  writeFileSync(join(uiDir, 'favicon.svg'), `<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M0 0h10v10z"/>'.repeat(80)}</svg>`)
  const core = openCore({ garage, adapters: [createFakeAdapter(undefined, 0)], defaultEngine: 'fake', machine: sandboxingMachine })
  const server = await startServer({ core, port: 0, uiOrigin: 'http://localhost:4318', token: 'window-token-0123456789', uiDir })
  cleanups.push(async () => {
    await server.close()
    await core.close()
    rmSync(garage, { recursive: true, force: true })
    rmSync(uiDir, { recursive: true, force: true })
  })
  return { port: server.port, uiDir }
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: Buffer }
// Node's http client, which neither asks for compression nor undoes it by itself, so what's on the wire is seen.
// `remote`: as Tailscale Serve sends it on (its X-Forwarded-Host, the phone's Host).
function get(port: number, path: string, options: { method?: string; headers?: Record<string, string>; remote?: boolean } = {}): Promise<Reply> {
  const headers = { ...(options.remote && { host: 'mac.tail1.ts.net', 'x-forwarded-host': 'mac.tail1.ts.net' }), ...options.headers }
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
    req.end()
  })
}

describe('chooseEncoding', () => {
  it.each([
    ['gzip, deflate, br', 'br'],
    ['gzip, deflate, br, zstd', 'br'],
    ['gzip', 'gzip'],
    ['br;q=0, gzip', 'gzip'],
    ['BR;Q=0.5', 'br'],
    ['*', 'br'],
    ['*;q=0', undefined],
    ['identity', undefined],
    ['deflate', undefined],
    ['gzip;q=0, br;q=0', undefined],
    ['', undefined],
  ] as const)('%j → %s', (header, expected) => {
    expect(chooseEncoding(header)).toBe(expected)
  })
  it('reads no header as nothing', () => expect(chooseEncoding(undefined)).toBeUndefined())
})

describe('the built UI', () => {
  it('compresses text files for a phone, brotli before gzip, and says it varies by Accept-Encoding', async () => {
    const { port } = await serve()
    const br = await get(port, `/${HASHED}`, { remote: true, headers: { 'accept-encoding': 'gzip, deflate, br' } })
    expect(br.status).toBe(200)
    expect(br.headers['content-encoding']).toBe('br')
    expect(br.headers.vary).toBe('Accept-Encoding')
    expect(br.headers['content-type']).toBe('text/javascript; charset=utf-8')
    expect(Number(br.headers['content-length'])).toBe(br.body.length)
    expect(br.body.length).toBeLessThan(SCRIPT.length / 4)
    expect(brotliDecompressSync(br.body).toString()).toBe(SCRIPT)

    const gz = await get(port, `/${HASHED}`, { remote: true, headers: { 'accept-encoding': 'gzip' } })
    expect(gz.headers['content-encoding']).toBe('gzip')
    expect(gunzipSync(gz.body).toString()).toBe(SCRIPT)
    // Each copy has a tag of its own.
    expect(new Set([br.headers.etag, gz.headers.etag]).size).toBe(2)

    for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/favicon.svg', '/frame/react.js']) {
      const reply = await get(port, path, { remote: true, headers: { 'accept-encoding': 'br' } })
      expect(reply.headers['content-encoding'], path).toBe('br')
      expect(reply.headers.vary, path).toBe('Accept-Encoding')
    }
  })

  it('sends a file plainly when the browser takes no compression, or the file is small or not text', async () => {
    const { port } = await serve()
    const plain = await get(port, `/${HASHED}`, { remote: true, headers: { 'accept-encoding': 'identity' } })
    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(plain.headers.vary).toBe('Accept-Encoding')
    expect(plain.body.toString()).toBe(SCRIPT)
    expect((await get(port, `/${HASHED}`, { remote: true })).headers['content-encoding']).toBeUndefined()
    const tiny = await get(port, '/assets/tiny-AAAAAAAA.css', { remote: true, headers: { 'accept-encoding': 'br' } })
    expect(tiny.headers['content-encoding']).toBeUndefined()
    expect(tiny.body.toString()).toBe('a{color:red}')
    const font = await get(port, '/assets/KaTeX_Main-Regular-B22Nviop.woff2', { remote: true, headers: { 'accept-encoding': 'br' } })
    expect(font.headers['content-encoding']).toBeUndefined()
    expect(font.headers.vary).toBeUndefined()
    expect(font.headers['content-type']).toBe('font/woff2')
  })

  it('never compresses for the desktop window, which reads straight from this machine', async () => {
    const { port } = await serve()
    const reply = await get(port, `/${HASHED}`, { headers: { 'accept-encoding': 'gzip, deflate, br' } })
    expect(reply.headers['content-encoding']).toBeUndefined()
    expect(reply.body.toString()).toBe(SCRIPT)
    expect(Number(reply.headers['content-length'])).toBe(SCRIPT.length)
  })

  it('never compresses or keeps an answer to a URL with a token', async () => {
    const { port } = await serve()
    const reply = await get(port, `/?token=window-token-0123456789`, { remote: true, headers: { 'accept-encoding': 'br' } })
    expect(reply.status).toBe(200)
    expect(reply.headers['content-encoding']).toBeUndefined()
    expect(reply.headers['cache-control']).toBe('no-store')
    expect(reply.headers.etag).toBeUndefined()
    expect(reply.body.toString()).toBe(PAGE)
  })

  it('lets hashed built files be kept for good, and asks again about everything else', async () => {
    const { port } = await serve()
    for (const remote of [false, true]) {
      const hashed = await get(port, `/${HASHED}`, { remote, headers: { 'accept-encoding': 'br' } })
      expect(hashed.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(hashed.headers.etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+(-br)?"$/)
      expect(hashed.headers['last-modified']).toMatch(/GMT$/)
      for (const path of ['/', '/index.html', '/anything/else', '/sw.js', '/manifest.webmanifest', '/favicon.svg', '/frame/react.js']) {
        const reply = await get(port, path, { remote })
        expect(reply.headers['cache-control'], path).toBe('no-cache')
        expect(reply.headers.etag, path).toBeDefined()
      }
    }
    const sw = await get(port, '/sw.js')
    expect(sw.headers['service-worker-allowed']).toBe('/')
    const page = await get(port, '/elsewhere')
    expect(page.headers['x-frame-options']).toBe('DENY')
    expect(page.headers['content-security-policy']).toBe("frame-ancestors 'none'")
    expect((await get(port, `/${HASHED}`)).headers['x-frame-options']).toBeUndefined()
  })

  it('gives the manifest the bars’ colour asked for, and only a colour', async () => {
    const { port } = await serve()
    const reply = await get(port, '/manifest.webmanifest?color=0e1016', { remote: true, headers: { 'accept-encoding': 'br' } })
    expect(reply.headers['content-type']).toBe('application/manifest+json')
    expect(JSON.parse(reply.body.toString())).toMatchObject({ name: 'Kothar', theme_color: '#0e1016', background_color: '#0e1016' })
    for (const color of ['', 'red', '0e10161', '%22%7D']) {
      const plain = await get(port, `/manifest.webmanifest?color=${color}`)
      expect(JSON.parse(plain.body.toString()), color).not.toHaveProperty('theme_color')
    }
  })

  it('answers 304 to a copy that is still current, plain or compressed, and the new file once it changes', async () => {
    const { port, uiDir } = await serve()
    for (const encoding of ['br', 'gzip', undefined]) {
      const headers: Record<string, string> = encoding ? { 'accept-encoding': encoding } : {}
      const first = await get(port, '/index.html', { remote: true, headers })
      const etag = String(first.headers.etag)
      const again = await get(port, '/index.html', { remote: true, headers: { ...headers, 'if-none-match': etag } })
      expect(again.status, encoding).toBe(304)
      expect(again.body.length).toBe(0)
      expect(again.headers.etag).toBe(etag)
      expect(again.headers['cache-control']).toBe('no-cache')
      expect(again.headers.vary).toBe('Accept-Encoding')
      expect((await get(port, '/index.html', { remote: true, headers: { ...headers, 'if-none-match': `W/${etag}, "other"` } })).status).toBe(304)
      expect((await get(port, '/index.html', { remote: true, headers: { ...headers, 'if-none-match': '"other"' } })).status).toBe(200)
    }
    const old = await get(port, '/index.html', { remote: true, headers: { 'accept-encoding': 'br' } })
    expect((await get(port, '/index.html', { remote: true, headers: { 'if-modified-since': String(old.headers['last-modified']) } })).status).toBe(304)
    // An update: a new page under the same name, which the next ask gets in full, compressed afresh.
    const updated = PAGE.replace('Kothar', 'Kothar 2')
    writeFileSync(join(uiDir, 'index.html'), updated)
    utimesSync(join(uiDir, 'index.html'), new Date(), new Date(Date.now() + 5000))
    const fresh = await get(port, '/index.html', { remote: true, headers: { 'accept-encoding': 'br', 'if-none-match': String(old.headers.etag) } })
    expect(fresh.status).toBe(200)
    expect(fresh.headers.etag).not.toBe(old.headers.etag)
    expect(brotliDecompressSync(fresh.body).toString()).toBe(updated)
  })

  it('answers HEAD with the headers and length a GET would get, and no body', async () => {
    const { port } = await serve()
    for (const encoding of ['br', 'gzip', 'identity']) {
      const full = await get(port, `/${HASHED}`, { remote: true, headers: { 'accept-encoding': encoding } })
      const head = await get(port, `/${HASHED}`, { method: 'HEAD', remote: true, headers: { 'accept-encoding': encoding } })
      expect(head.status).toBe(200)
      expect(head.body.length).toBe(0)
      for (const name of ['content-type', 'content-length', 'content-encoding', 'etag', 'cache-control', 'vary'])
        expect(head.headers[name], `${encoding} ${name}`).toEqual(full.headers[name])
    }
    const page = await get(port, '/', { method: 'HEAD' })
    expect(page.status).toBe(200)
    expect(Number(page.headers['content-length'])).toBe(PAGE.length)
  })

  it('says 404 for a built file that is not there, never the app’s page; any other path is the page', async () => {
    const { port } = await serve()
    for (const path of ['/assets/index-Gone1234.js', '/assets/nested/x.css', '/frame/missing.js', '/assets/']) {
      const reply = await get(port, path, { remote: true, headers: { 'accept-encoding': 'br' } })
      expect(reply.status, path).toBe(404)
      expect(reply.headers['cache-control'], path).toBeUndefined()
    }
    const route = await get(port, '/projects/x')
    expect(route.status).toBe(200)
    expect(route.body.toString()).toBe(PAGE)
    // Nothing outside the build, however the path is written.
    const escaped = await get(port, '/..%2f..%2fetc%2fpasswd')
    expect(escaped.body.toString()).toBe(PAGE)
  })
})
