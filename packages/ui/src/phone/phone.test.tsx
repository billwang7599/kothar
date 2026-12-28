// @vitest-environment jsdom
// Phone access in the window: which pages are phones, the phone's first screen (pairing, the Home Screen step, out of
// reach), the socket's address carrying no secret, and Settings → Paired devices on the computer.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { coreUrl, serverFrames } from '../connection.ts'
import { ConfirmDialog, resetControlsForTests } from '../controls.tsx'
import { deviceKey, keepDeviceKey } from './key.ts'
import { isPhonePage } from './page.ts'
import { DEVICE_KEY_HEADER } from '@kothar/core/shared'
import { addFirst, checkDevice, DEVICE_DEADLINE_MS, deviceName, OutOfReach, pair, PairScreen } from './start.tsx'
import { PhonePage } from '../settings/phone.tsx'
import { pairLink, read, reset, take } from '../settings/phone-store.ts'
import { qrPath } from '../settings/phone-qr.tsx'
import { encodeQr } from '../settings/qr.ts'
import { createHash } from 'node:crypto'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1'
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Safari/605.1.15'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36'

let root: Root
let container: HTMLElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  act(() => resetControlsForTests())
  reset()
  localStorage.clear()
  sessionStorage.clear()
  serverFrames.send = undefined
  serverFrames.listeners.clear()
  vi.restoreAllMocks()
})

const render = (node: React.ReactNode) => act(() => root.render(<Tooltip.Provider>{node}</Tooltip.Provider>))
const text = () => container.textContent ?? ''

describe('which pages are phones', () => {
  const empty = { getItem: () => null }
  test('only an https address that isn’t this computer, with no window token', () => {
    expect(isPhonePage({ protocol: 'https:', hostname: 'mac.tail1234.ts.net', hash: '' }, empty)).toBe(true)
    // The desktop app, npm run dev, and the desktop's server windows: never.
    expect(isPhonePage({ protocol: 'http:', hostname: '127.0.0.1', hash: '#token=abc' }, empty)).toBe(false)
    expect(isPhonePage({ protocol: 'http:', hostname: 'localhost', hash: '' }, empty)).toBe(false)
    expect(isPhonePage({ protocol: 'http:', hostname: 'mac.tail1234.ts.net', hash: '' }, empty)).toBe(false)
    expect(isPhonePage({ protocol: 'https:', hostname: 'mac.tail1234.ts.net', hash: '#token=abc' }, empty)).toBe(false)
    expect(isPhonePage({ protocol: 'https:', hostname: 'mac.tail1234.ts.net', hash: '' }, { getItem: () => 'abc' })).toBe(false)
  })

  test('a phone’s socket and file addresses carry no token at all', () => {
    const url = coreUrl({ DEV: false }, { protocol: 'https:', host: 'mac.tail1234.ts.net' }, '')
    expect(url).toBe('wss://mac.tail1234.ts.net/')
    // The window's are as before.
    expect(coreUrl({ DEV: false }, { protocol: 'http:', host: '127.0.0.1:4317' }, 'abc')).toBe('ws://127.0.0.1:4317/?token=abc')
  })
})

describe('the phone’s first screen', () => {
  const answer = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

  test('asks the computer whether this browser is paired, sending the page’s key in a header', async () => {
    keepDeviceKey('page-key')
    const paired = answer(200, { name: 'mac' })
    expect(await checkDevice(paired)).toEqual({ kind: 'paired', name: 'mac' })
    const [url, init] = (paired as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(url).toBe('/device')
    expect((init as RequestInit).headers).toEqual({ [DEVICE_KEY_HEADER]: 'page-key' })
    expect(deviceKey()).toBe('page-key')
    // Not paired (the computer has cleared the cookie, if any): a key left alone is dropped too, so it pairs afresh.
    expect(await checkDevice(answer(401))).toEqual({ kind: 'pair' })
    expect(deviceKey()).toBe('')
    expect(await checkDevice(answer(404))).toEqual({ kind: 'off' })
    expect(await checkDevice(answer(502))).toEqual({ kind: 'not-running' })
    const down = vi.fn(async () => Promise.reject(new TypeError('Load failed'))) as unknown as typeof fetch
    expect(await checkDevice(down)).toEqual({ kind: 'unreachable' })
  })

  test('an older Kothar holding the computer’s port (it answers /device with its page) is named, and the key kept', async () => {
    keepDeviceKey('page-key')
    const page = vi.fn(async () => new Response('<!doctype html><title>Kothar</title>', { status: 200 })) as unknown as typeof fetch
    expect(await checkDevice(page)).toEqual({ kind: 'old' })
    expect(deviceKey()).toBe('page-key')
    render(<OutOfReach kind="old" retry={() => {}} />)
    expect(text()).toContain('An older Kothar is open')
    // A tablet or another computer may be the one reading it.
    expect(text()).toContain('that paired devices can’t use')
  })

  test('a computer that answers nothing (asleep) is given up on at the deadline, so the next try comes soon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const hangs = vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))),
      ) as unknown as typeof fetch
      let gate: unknown
      void checkDevice(hangs).then((g) => (gate = g))
      await vi.advanceTimersByTimeAsync(DEVICE_DEADLINE_MS - 1)
      expect(gate).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(gate).toEqual({ kind: 'unreachable' })
    } finally {
      vi.useRealTimers()
    }
  })

  test('says how to wake an asleep computer without signing in, and that Kothar may simply be closed', () => {
    render(<OutOfReach kind="unreachable" retry={() => {}} />)
    expect(text()).toContain('it can stay locked')
    render(<OutOfReach kind="not-running" retry={() => {}} />)
    expect(text()).toContain('Kothar isn’t open')
  })

  test('says when the computer isn’t letting devices in, and where to turn that on', () => {
    render(<OutOfReach kind="off" retry={() => {}} />)
    expect(text()).toMatch(/Your computer isn’t letting devices\sin/)
    expect(text()).toContain('open Settings → Paired devices and turn on “Let paired devices open Kothar”')
  })

  test('pairing in Safari rather than the Home Screen says Safari may forget it', () => {
    render(<PairScreen platform={{ userAgent: IPHONE, maxTouchPoints: 5, standalone: false }} initialCode="" done={() => {}} />)
    act(() => container.querySelector<HTMLButtonElement>('[data-pair-in-browser]')!.click())
    expect(container.querySelector('[data-pair-browser-note]')).not.toBeNull()
    render(<PairScreen platform={{ userAgent: IPHONE, maxTouchPoints: 5, standalone: true }} initialCode="" done={() => {}} />)
    expect(container.querySelector('[data-pair-browser-note]')).toBeNull()
  })

  test('pairs with cookie: true, keeps the key, and says every refusal in plain words', async () => {
    const fetcher = answer(200, { deviceId: 'd1', key: 'page-key' })
    expect(await pair('KOTHAR-AAAAA-BBBBB', 'iPhone', fetcher)).toBeUndefined()
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(url).toBe('/pair')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ code: 'KOTHAR-AAAAA-BBBBB', device: 'iPhone', cookie: true })
    expect(deviceKey()).toBe('page-key')
    // An answer without a key, or a browser that won't keep it, isn't paired.
    expect(await pair('x', 'iPhone', answer(200, { deviceId: 'd1' }))).toMatch(/won’t keep/)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(await pair('x', 'iPhone', answer(200, { deviceId: 'd1', key: 'k2' }))).toMatch(/won’t keep/)
    vi.mocked(Storage.prototype.setItem).mockRestore()
    expect(await pair('x', 'iPhone', answer(400, { error: 'used' }))).toMatch(/already used/)
    expect(await pair('x', 'iPhone', answer(400, { error: 'expired' }))).toMatch(/ran out/)
    expect(await pair('x', 'iPhone', answer(400, { error: 'bad-code' }))).toMatch(/isn’t right/)
    expect(await pair('x', 'iPhone', answer(429, { error: 'slow-down' }))).toMatch(/Wait a minute/)
    expect(await pair('x', 'iPhone', answer(403))).toMatch(/isn’t letting devices\sin.*Settings → Paired devices.*“Let paired devices open Kothar”/)
  })

  test('names the device, and asks iPhone and iPad for the Home Screen first, only in the browser', () => {
    expect(deviceName({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe('iPhone')
    expect(deviceName({ userAgent: IPAD, maxTouchPoints: 5 })).toBe('iPad')
    expect(deviceName({ userAgent: IPAD, maxTouchPoints: 0 })).toBe('Browser')
    expect(deviceName({ userAgent: ANDROID, maxTouchPoints: 5 })).toBe('Android phone')
    expect(addFirst({ userAgent: IPHONE, maxTouchPoints: 5, standalone: false })).toBe(true)
    expect(addFirst({ userAgent: IPHONE, maxTouchPoints: 5, standalone: true })).toBe(false)
    expect(addFirst({ userAgent: ANDROID, maxTouchPoints: 5, standalone: false })).toBe(false)
  })

  test('on an iPhone in Safari, a code from the QR link is never spent there unless the user chooses to', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
    render(<PairScreen platform={{ userAgent: IPHONE, maxTouchPoints: 5, standalone: false }} initialCode="KOTHAR-AAAAA-BBBBB" done={() => {}} />)
    expect(text()).toContain('Add Kothar to your Home Screen')
    expect(container.querySelector('[data-pair-form]')).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
    act(() => container.querySelector<HTMLButtonElement>('[data-pair-in-browser]')!.click())
    // The code fills the field; still nothing is sent until Pair.
    expect(container.querySelector<HTMLInputElement>('[aria-label="Pairing code"]')!.value).toBe('KOTHAR-AAAAA-BBBBB')
    expect(fetcher).not.toHaveBeenCalled()
  })

  test('in the Home Screen app it pairs, then starts the app', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"deviceId":"d1","key":"k"}', { status: 200 }))
    const done = vi.fn()
    render(<PairScreen platform={{ userAgent: IPHONE, maxTouchPoints: 5, standalone: true }} initialCode="" done={done} />)
    const input = container.querySelector<HTMLInputElement>('[aria-label="Pairing code"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'kothar-aaaaa-bbbbb')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => container.querySelector('form')!.requestSubmit())
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(done).toHaveBeenCalled()
  })

  test('out of reach says why in one line, with Try again', () => {
    const retry = vi.fn()
    render(<OutOfReach kind="unreachable" retry={retry} />)
    expect(text()).toContain('Can’t reach your computer')
    act(() => container.querySelector('button')!.click())
    expect(retry).toHaveBeenCalled()
  })
})

describe('Settings → Paired devices', () => {
  const sent: { type: string; [key: string]: unknown }[] = []
  beforeEach(() => {
    sent.length = 0
    serverFrames.send = (m) => (sent.push(m), true)
  })
  const frame = (m: { type: string; [key: string]: unknown }) => act(() => serverFrames.listeners.forEach((l) => l(m)))

  test('asks only for the state while off, and turning on shows a code and a QR code', async () => {
    render(<PhonePage />)
    expect(sent).toEqual([{ type: 'access.phone.status' }])
    frame({ type: 'access.phone', on: false, devices: [] })
    expect(text()).toContain('Needs Tailscale')
    // The switch says what it does, in the words the phone's own screen sends people here for.
    const label = container.querySelector('[role="switch"]')!.getAttribute('aria-label')!
    expect(label).toBe('Let paired devices open Kothar')
    expect(text()).toContain(label)
    expect(container.querySelector('[data-phone-pairing]')).toBeNull()
    act(() => container.querySelector<HTMLButtonElement>('[role="switch"]')!.click())
    expect(sent.at(-1)).toEqual({ type: 'access.phone.set', on: true })
    expect(text()).toContain('Turning on…')
    frame({ type: 'access.phone', on: true, url: 'https://mac.tail1234.ts.net/', devices: [] })
    // Turned on: a code is asked for straight away.
    expect(sent.at(-1)).toEqual({ type: 'access.pairing.create' })
    frame({ type: 'access.pairing', code: 'KOTHAR-AAAAA-BBBBB', expiresAt: Date.now() + 600_000 })
    expect(container.querySelector('[data-phone-code]')!.textContent).toBe('KOTHAR-AAAAA-BBBBB')
    await act(async () => {
      await import('../settings/phone-qr.tsx')
    })
    await vi.waitFor(() => expect(container.querySelector('[data-phone-qr]')).not.toBeNull())
    expect(text()).toContain('On at mac.tail1234.ts.net')
  })

  test('says what to do when Tailscale is missing, with nothing turned on', () => {
    render(<PhonePage />)
    frame({ type: 'access.phone', on: false, devices: [], problem: { kind: 'not-installed', message: 'Tailscale isn’t installed on this computer.' } })
    expect(container.querySelector('[data-phone-problem="not-installed"]')).not.toBeNull()
    expect(container.querySelector<HTMLAnchorElement>('a[href="https://tailscale.com/download"]')).not.toBeNull()
    expect(container.querySelector<HTMLButtonElement>('[role="switch"]')!.getAttribute('aria-checked')).toBe('false')
  })

  test('lists paired devices, and a new one clears the used code', () => {
    render(<PhonePage />)
    frame({ type: 'access.phone', on: true, url: 'https://mac.tail1234.ts.net/', devices: [] })
    frame({ type: 'access.pairing', code: 'KOTHAR-AAAAA-BBBBB', expiresAt: Date.now() + 600_000 })
    frame({ type: 'access.devices', devices: [{ id: 'd1', name: 'iPhone', createdAt: 1, lastSeenAt: null }], publicOrigins: [] })
    expect(read().code).toBeUndefined()
    expect(text()).toContain('iPhone')
    expect(text()).toContain('Never connected')
    expect(names()).toEqual(['iPhone'])
    expect(container.querySelector('section[aria-label="Devices"]')).not.toBeNull()
  })

  // The paired devices, renamed in place (PATTERNS.md → Renaming).
  const list = (...devices: string[]) => ({ devices: devices.map((name, i) => ({ id: `d${i + 1}`, name, createdAt: 1, lastSeenAt: null })), publicOrigins: [] })
  const names = () => [...container.querySelectorAll('[data-device-name]')].map((el) => el.textContent)
  const nameOf = (id: string) => container.querySelector<HTMLElement>(`[data-device-name="${id}"]`)!
  const field = () => container.querySelector<HTMLInputElement>('[data-name-field]')
  const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
      field()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const more = (id: string, entry: string) => {
    act(() => container.querySelector<HTMLElement>(`[data-device="${id}"]`)!.click())
    act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === entry)!.click())
  }
  const showDevices = (...devices: string[]) => {
    render(<PhonePage />)
    frame({ type: 'access.phone', on: true, url: 'https://mac.tail1234.ts.net/', ...list(...devices) })
    sent.length = 0
  }

  test('Rename in a device’s ⋯ turns its name into a field; Enter saves, and the new name shows at once', () => {
    showDevices('iPhone', 'iPad')
    more('d1', 'Rename')
    expect(field()!.getAttribute('aria-label')).toBe('Rename iPhone')
    expect(document.activeElement).toBe(field())
    type(' Bedside phone ')
    press(field()!, 'Enter')
    expect(sent).toEqual([{ type: 'access.device.rename', deviceId: 'd1', name: 'Bedside phone' }])
    expect(names()).toEqual(['Bedside phone', 'iPad'])
    expect(document.activeElement).toBe(nameOf('d1'))
    // A list sent before the core heard of it never flashes the old name.
    frame({ type: 'access.devices', ...list('iPhone', 'iPad') })
    expect(names()).toEqual(['Bedside phone', 'iPad'])
    // Answered: from here the core's names show, another window's rename included.
    frame({ type: 'access.devices', ...list('Bedside phone', 'iPad'), renamed: 'd1' })
    frame({ type: 'access.devices', ...list('Hall phone', 'iPad') })
    expect(names()).toEqual(['Hall phone', 'iPad'])
  })

  test('F2 or a double-click starts it; clicking away saves; Esc, an empty or an unchanged name saves nothing', () => {
    showDevices('iPhone')
    expect(nameOf('d1').getAttribute('aria-keyshortcuts')).toBe('F2')
    press(nameOf('d1'), 'F2')
    type('gone')
    press(field()!, 'Escape')
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(nameOf('d1'))
    act(() => void nameOf('d1').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })))
    type('   ')
    press(field()!, 'Enter')
    press(nameOf('d1'), 'F2')
    press(field()!, 'Enter')
    expect(sent).toEqual([])
    expect(names()).toEqual(['iPhone'])
    press(nameOf('d1'), 'F2')
    type('Hall')
    act(() => field()!.blur())
    expect(sent).toEqual([{ type: 'access.device.rename', deviceId: 'd1', name: 'Hall' }])
  })

  test('a refused rename puts the old name back and says why under that device; the next one clears it', () => {
    showDevices('iPhone', 'iPad')
    press(nameOf('d2'), 'F2')
    type('Kitchen')
    press(field()!, 'Enter')
    expect(names()).toEqual(['iPhone', 'Kitchen'])
    const message = 'Kothar couldn\'t save the new name (the disk is full).'
    frame({ type: 'access.error', request: 'access.device.rename', deviceId: 'd2', message })
    expect(names()).toEqual(['iPhone', 'iPad'])
    expect(text()).toContain(message)
    expect(read().error).toBeUndefined()
    press(nameOf('d2'), 'F2')
    type('Kitchen')
    press(field()!, 'Enter')
    expect(text()).not.toContain(message)
  })

  test('two quick renames of one device: the first answer doesn’t bring the first name back', () => {
    showDevices('iPhone')
    for (const name of ['One', 'Two']) {
      press(nameOf('d1'), 'F2')
      type(name)
      press(field()!, 'Enter')
    }
    frame({ type: 'access.devices', ...list('One'), renamed: 'd1' })
    expect(names()).toEqual(['Two'])
    frame({ type: 'access.devices', ...list('Two'), renamed: 'd1' })
    expect(names()).toEqual(['Two'])
  })

  test('not connected: the name stays as it was, and says so', () => {
    showDevices('iPhone')
    serverFrames.send = () => false
    press(nameOf('d1'), 'F2')
    type('Hall')
    press(field()!, 'Enter')
    expect(names()).toEqual(['iPhone'])
    expect(text()).toContain('isn’t connected')
  })

  test('a rename the connection dropped on is forgotten: the next list’s names show', () => {
    showDevices('iPhone')
    press(nameOf('d1'), 'F2')
    type('Hall')
    press(field()!, 'Enter')
    // A new socket, with a send of its own.
    serverFrames.send = (m) => (sent.push(m), true)
    frame({ type: 'access.devices', ...list('iPhone') })
    expect(names()).toEqual(['iPhone'])
  })

  test('a list that arrives while a name is typed keeps what was typed', () => {
    showDevices('iPhone', 'iPad')
    press(nameOf('d1'), 'F2')
    const input = field()!
    type('Bedsi')
    frame({ type: 'access.devices', ...list('Renamed elsewhere', 'iPad', 'Pixel') })
    expect(field()).toBe(input)
    expect(input.value).toBe('Bedsi')
    expect(document.activeElement).toBe(input)
  })

  test('Sign out… asks with the new name, then signs that device out', async () => {
    showDevices('iPhone')
    press(nameOf('d1'), 'F2')
    type('Hall phone')
    press(field()!, 'Enter')
    act(() => root.render(<Tooltip.Provider><LazyMotion features={domAnimation}><PhonePage /><ConfirmDialog /></LazyMotion></Tooltip.Provider>))
    more('d1', 'Sign out…')
    const ask = await vi.waitFor(() => {
      const dialog = document.querySelector('[role="alertdialog"]')
      expect(dialog).not.toBeNull()
      return dialog!
    })
    expect(ask.textContent).toContain('Sign out Hall phone?')
    await act(async () => [...ask.querySelectorAll('button')].find((b) => b.textContent === 'Sign out')!.click())
    expect(sent.at(-1)).toEqual({ type: 'access.device.revoke', deviceId: 'd1' })
  })

  test('a code runs out after its time', () => {
    let fire = () => {}
    take({ type: 'access.pairing', code: 'KOTHAR-AAAAA-BBBBB', expiresAt: 1000 }, 0, ((run: () => void) => ((fire = run), 0)) as never)
    expect(read().expired).toBe(false)
    fire()
    expect(read().expired).toBe(true)
  })
})

test('the QR link carries the code after #, never in the path or query', () => {
  expect(pairLink('https://mac.tail1234.ts.net/', 'KOTHAR-AAAAA-BBBBB')).toBe('https://mac.tail1234.ts.net/#pair=KOTHAR-AAAAA-BBBBB')
  const { path, size } = qrPath(pairLink('https://mac.tail1234.ts.net/', 'KOTHAR-AAAAA-BBBBB'))
  expect(size).toBe(33 + 8)
  expect(path).toMatch(/^M4 4h1v1h-1z/)
})

// Each the same, module for module, as another encoder made it (uqr 0.1.3: level M, byte mode, its own mask choice).
test.each([
  ['https://mac.tail1234.ts.net/#pair=KOTHAR-AB3CD-EF4GH', 33, '187c4087984ceb91f1afcc2cf1615bec1bfc63720caf8c88333cef01562e06d0'],
  ['https://a-much-longer-computer-name.tail1234ab.ts.net:8443/#pair=KOTHAR-0123A-BCDEF', 37, '9726f99b8185f5c03207e4dda0f0060a7a081f090c6108dc25c38f79f60f457d'],
  ['x'.repeat(300), 69, '0ac90e627697b5f03399fec618a7f5b6aa84f0d3bfd4078d16ec443b0e6dbaf2'],
])('encodes a QR code exactly: %#', (text, size, sha) => {
  const qr = encodeQr(text)
  expect(qr.size).toBe(size)
  const rows = qr.dark.map((row) => row.map((on) => (on ? 1 : 0)).join('')).join('/')
  expect(createHash('sha256').update(rows).digest('hex')).toBe(sha)
})
