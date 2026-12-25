// The phone's service worker (public/sw.js), run for real with fake caches and fetch: it handles and keeps only the
// app's own page, so a chat's attachment opened on a phone is never kept, nor shown offline in place of the app.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, test } from 'vitest'

const ORIGIN = 'https://mac.tail1234.ts.net'
const SOURCE = readFileSync(join(import.meta.dirname, '../../public/sw.js'), 'utf8')

type Listener = (event: FakeEvent) => void
type FakeEvent = { request?: { method: string; url: string; mode: string }; respondWith(p: Promise<Response>): void; waitUntil(p: Promise<unknown>): void }

/** A Cache API of Maps, keyed by path. */
function fakeCaches(seed: Record<string, Record<string, Response>> = {}) {
  const stores = new Map<string, Map<string, Response>>(Object.entries(seed).map(([name, items]) => [name, new Map(Object.entries(items))]))
  const keyOf = (key: string | { url: string }) => new URL(typeof key === 'string' ? key : key.url, ORIGIN).pathname
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    return {
      put: async (key: string | { url: string }, response: Response) => void store.set(keyOf(key), response),
      keys: async () => [...store.keys()].map((path) => ({ url: ORIGIN + path })),
      delete: async (key: { url: string }) => store.delete(keyOf(key)),
    }
  }
  const match = async (key: string | { url: string }) => {
    for (const store of stores.values()) {
      const found = store.get(keyOf(key))
      if (found) return found.clone()
    }
    return undefined
  }
  return { open, match, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name), stores }
}

/** A Response as the network would give a same-origin request (type basic). */
function answer(body: string, init: { status?: number; type?: string; redirected?: boolean } = {}) {
  const response = new Response(body, { status: init.status ?? 200, headers: { 'content-type': init.type ?? 'text/html; charset=utf-8' } })
  Object.defineProperty(response, 'type', { value: 'basic' })
  if (init.redirected) Object.defineProperty(response, 'redirected', { value: true })
  return response
}

let caches: ReturnType<typeof fakeCaches>
let network: (url: string) => Promise<Response>
let listeners: Record<string, Listener[]>

function load() {
  listeners = {}
  const self = {
    location: { origin: ORIGIN },
    clients: { claim: async () => {} },
    skipWaiting: () => {},
    addEventListener: (type: string, listener: Listener) => (listeners[type] ??= []).push(listener),
  }
  const fetch = (request: { url: string }) => network(request.url)
  new Function('self', 'caches', 'fetch', 'Response', SOURCE)(self, caches, fetch, Response)
}

/** Fires a fetch; returns what the worker answered with (undefined: left to the network) once it's done keeping. */
async function visit(path: string, mode = 'navigate'): Promise<Response | undefined> {
  let responded: Promise<Response> | undefined
  const kept: Promise<unknown>[] = []
  const event: FakeEvent = {
    request: { method: 'GET', url: ORIGIN + path, mode },
    respondWith: (p) => void (responded = p),
    waitUntil: (p) => void kept.push(p),
  }
  for (const listener of listeners.fetch ?? []) listener(event)
  const response = await responded
  await Promise.all(kept)
  return response
}

const shell = () => caches.stores.get('kothar-shell-2')

beforeEach(() => {
  caches = fakeCaches()
  network = async () => answer('<!doctype html><title>Kothar</title>')
  load()
})

describe('the phone’s service worker', () => {
  test('keeps the app’s page, and shows it when the computer can’t be reached', async () => {
    expect(await (await visit('/'))!.text()).toContain('<title>Kothar</title>')
    expect([...shell()!.keys()]).toEqual(['/'])
    network = async () => Promise.reject(new TypeError('Load failed'))
    expect(await (await visit('/'))!.text()).toContain('<title>Kothar</title>')
    expect(await (await visit('/index.html'))!.text()).toContain('<title>Kothar</title>')
  })

  test('never handles or keeps a chat’s attachment opened as a page, nor any other route of the computer’s', async () => {
    network = async () => answer('PNG…', { type: 'image/png' })
    for (const path of [
      '/chats/main/attachments/shot.png',
      '/chats/main/image',
      '/chats/main/file',
      '/device',
      '/pair',
      '/uploads',
      '/uploads/abc',
      '/extensions/notes/file',
      '/mcp',
      '/fonts',
      '/.well-known/kothar',
      '/some/other/page',
    ]) {
      expect(await visit(path), path).toBeUndefined()
    }
    expect(shell()).toBeUndefined()
    // And offline, the app's page isn't the attachment.
    network = async () => answer('<!doctype html><title>Kothar</title>')
    await visit('/')
    network = async () => answer('PNG…', { type: 'image/png' })
    await visit('/chats/main/attachments/shot.png')
    network = async () => Promise.reject(new TypeError('Load failed'))
    expect(await (await visit('/'))!.text()).toContain('<title>Kothar</title>')
  })

  test('keeps the page only when it really is the app’s HTML', async () => {
    for (const bad of [
      answer('PNG…', { type: 'image/png' }),
      answer('%PDF', { type: 'application/pdf' }),
      answer('<html>', { status: 500 }),
      answer('<html>', { redirected: true }),
    ]) {
      network = async () => bad
      expect(await visit('/')).toBe(bad)
    }
    expect(shell()?.size ?? 0).toBe(0)
  })

  test('leaves anything with a query, or that isn’t a GET, to the network', async () => {
    expect(await visit('/?token=abc')).toBeUndefined()
    expect(await visit('/assets/app-1234.js?x=1', 'no-cors')).toBeUndefined()
    expect(shell()).toBeUndefined()
  })

  test('never answers with a kept manifest, so an installed app hears of a new one', async () => {
    caches = fakeCaches({ 'kothar-shell-2': { '/manifest.webmanifest': answer('{}', { type: 'application/manifest+json' }) } })
    load()
    expect(await visit('/manifest.webmanifest', 'cors')).toBeUndefined()
  })

  test('drops a copy an older version may have kept (an attachment under /)', async () => {
    caches = fakeCaches({ 'kothar-shell-1': { '/': answer('PNG…', { type: 'image/png' }) } })
    load()
    const waits: Promise<unknown>[] = []
    for (const listener of listeners.activate ?? []) listener({ respondWith: () => {}, waitUntil: (p) => void waits.push(p) })
    await Promise.all(waits)
    expect(caches.stores.has('kothar-shell-1')).toBe(false)
  })
})
