// @vitest-environment jsdom
// On a phone page, the page's half of the phone's credential (phone/key.ts deviceKey) goes on the socket as the
// subprotocol and on uploads in a header: never in any URL. Off a phone, nothing changes.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DEVICE_KEY_HEADER, DEVICE_PROTOCOL } from '@kothar/core/shared'
import { dropUpload, phoneSockets, uploadFile, useCore } from '../connection.ts'
import { keepDeviceKey } from './key.ts'
import { phoneSocket } from './socket.ts'

const KEY = 'page-key-0123456789abcdefghijklmnopqrstuvwxyzA'
const phone = { on: true }
// A phone page has its socket handling set before the app is drawn (phone/start.tsx); off a phone it's never set.
Object.defineProperty(phoneSockets, 'current', { get: () => (phone.on ? phoneSocket : undefined), configurable: true })

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

class FakeSocket {
  static OPEN = 1
  static CONNECTING = 0
  static made: { url: string; protocols: unknown }[] = []
  readyState = 0
  constructor(url: string, protocols?: unknown) {
    FakeSocket.made.push({ url, protocols })
  }
  send() {}
  close() {}
}

class FakeRequest {
  static made: FakeRequest[] = []
  url = ''
  headers: Record<string, string> = {}
  upload = {}
  constructor() {
    FakeRequest.made.push(this)
  }
  open(_method: string, url: string) {
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  send() {}
  abort() {}
}

let root: Root
let host: HTMLElement
beforeEach(() => {
  FakeSocket.made = []
  FakeRequest.made = []
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('XMLHttpRequest', FakeRequest)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  phone.on = true
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function Live() {
  useCore(() => {})
  return null
}

test('a phone offers its key as the socket’s subprotocol, and sends it in a header on uploads, never in a URL', () => {
  keepDeviceKey(KEY)
  act(() => root.render(<Live />))
  expect(FakeSocket.made).toHaveLength(1)
  expect(FakeSocket.made[0]!.protocols).toEqual([DEVICE_PROTOCOL, KEY])
  expect(FakeSocket.made[0]!.url).not.toContain(KEY)

  void uploadFile(new Blob(['hi']), () => {}).done.catch(() => {})
  const request = FakeRequest.made[0]!
  expect(request.headers[DEVICE_KEY_HEADER]).toBe(KEY)
  expect(request.url).not.toContain(KEY)

  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
  dropUpload('0'.repeat(32))
  const [url, init] = fetcher.mock.calls[0]!
  expect(String(url)).not.toContain(KEY)
  expect((init as RequestInit).headers).toEqual({ [DEVICE_KEY_HEADER]: KEY })
})

test('off a phone, the socket and uploads carry no key, even if one were stored', () => {
  phone.on = false
  keepDeviceKey(KEY)
  act(() => root.render(<Live />))
  expect(FakeSocket.made[0]!.protocols).toBeUndefined()
  void uploadFile(new Blob(['hi']), () => {}).done.catch(() => {})
  expect(FakeRequest.made[0]!.headers[DEVICE_KEY_HEADER]).toBeUndefined()
})
