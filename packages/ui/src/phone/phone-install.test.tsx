// @vitest-environment jsdom
// A phone's choice before pairing: add Kothar to the Home Screen or continue in the browser, on iPhone, iPad and
// Android; the browser's install offer (a synthetic beforeinstallprompt: jsdom has none), used once; the choice and a
// QR link's code kept through a reload; and the quiet way back to it in Settings → Paired devices.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { codeFromLink, PairScreen } from './start.tsx'
import { installState, resetInstall } from './install.ts'
import AddLater from '../settings/add-later.tsx'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1'
const IPHONE_FIREFOX = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/146.0 Mobile/15E148 Safari/605.1.15'
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Safari/605.1.15'
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36'
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36'

const iphone = { userAgent: IPHONE, maxTouchPoints: 5, standalone: false }
const android = { userAgent: ANDROID, maxTouchPoints: 5, standalone: false }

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
  resetInstall()
  sessionStorage.clear()
  localStorage.clear()
  window.kotharInstall = undefined
  vi.restoreAllMocks()
})

const render = (node: React.ReactNode) => act(() => root.render(<Tooltip.Provider>{node}</Tooltip.Provider>))
const text = () => container.textContent ?? ''
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => container.querySelector<T>(selector)
const tap = (selector: string) => act(() => $(selector)!.click())

/** A synthetic beforeinstallprompt, as Chrome on Android fires it, answering with outcome. */
function offer(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: ReturnType<typeof vi.fn>; userChoice: Promise<{ outcome: string }> }
  event.prompt = vi.fn(async () => {})
  event.userChoice = Promise.resolve({ outcome })
  return event
}

describe('iPhone and iPad', () => {
  test('the steps, with the Share and Add to Home Screen glyphs beside them, and Continue in browser as a real button', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
    render(<PairScreen platform={iphone} initialCode="KOTHAR-AAAAA-BBBBB" done={() => {}} />)
    expect(text()).toContain('Add Kothar to your Home Screen')
    expect($('[data-home-steps="apple"]')!.textContent).toMatch(/Tap Share.*Tap ⋯ first.*Add to Home Screen.*Edit Actions.*Tap Add.*code from your computer/)
    expect($('[data-icon="share"]')).not.toBeNull()
    expect($('[data-icon="add"]')).not.toBeNull()
    expect(text()).toContain('Your iPhone keeps Home Screen apps apart')
    const onward = $('[data-pair-in-browser]')!
    expect(onward.textContent).toBe('Continue in browser')
    expect(onward.className).not.toContain('border-transparent')
    // Safari can't add a page itself: no install button there.
    expect($('[data-home-install]')).toBeNull()
    tap('[data-pair-in-browser]')
    expect($<HTMLInputElement>('[aria-label="Pairing code"]')!.value).toBe('KOTHAR-AAAAA-BBBBB')
    expect(fetcher).not.toHaveBeenCalled()
  })

  test('an iPad is named, and Firefox’s Share is behind its menu', () => {
    render(<PairScreen platform={{ userAgent: IPAD, maxTouchPoints: 5, standalone: false }} initialCode="" done={() => {}} />)
    expect(text()).toContain('Your iPad keeps')
    render(<PairScreen platform={{ ...iphone, userAgent: IPHONE_FIREFOX }} initialCode="" done={() => {}} />)
    expect(text()).toContain('Open the menu first')
  })
})

describe('Android', () => {
  test('without the browser’s offer: the menu steps and Continue in browser, never a dead button', () => {
    render(<PairScreen platform={android} initialCode="" done={() => {}} />)
    expect(text()).toContain('Add Kothar to your Home Screen')
    expect($('[data-home-steps="android"]')!.textContent).toMatch(/menu.*Add to Home screen or Install app/)
    expect($('[data-home-install]')).toBeNull()
    expect($('[data-pair-in-browser]')!.textContent).toBe('Continue in browser')
  })

  test('an offer caught before the app ran opens the browser’s install on a tap, once; accepted, it says so', async () => {
    const event = offer('accepted')
    window.kotharInstall = event as never
    render(<PairScreen platform={android} initialCode="" done={() => {}} />)
    expect($('[data-home-steps]')).toBeNull()
    expect($('[data-home-install]')!.textContent).toBe('Install Kothar')
    await act(async () => $('[data-home-install]')!.click())
    expect(event.prompt).toHaveBeenCalledTimes(1)
    expect($('[data-home-install]')).toBeNull()
    expect($('[data-home-installed]')!.textContent).toContain('Open Kothar from your Home Screen')
    expect($('[data-pair-in-browser]')).not.toBeNull()
  })

  test('dismissed, the offer is spent and the menu steps come back', async () => {
    const event = offer('dismissed')
    render(<PairScreen platform={android} initialCode="" done={() => {}} />)
    // It comes late, after the screen is up, and the page keeps it (the browser's own banner held back).
    act(() => void window.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    await act(async () => $('[data-home-install]')!.click())
    expect(event.prompt).toHaveBeenCalledTimes(1)
    expect($('[data-home-install]')).toBeNull()
    expect($('[data-home-steps="android"]')).not.toBeNull()
  })

  test('installed from the browser’s own menu meanwhile, it says so', () => {
    render(<PairScreen platform={android} initialCode="" done={() => {}} />)
    act(() => void window.dispatchEvent(new Event('appinstalled')))
    expect(installState()).toBe('installed')
    expect($('[data-home-installed]')).not.toBeNull()
  })
})

describe('never in an app or on a computer', () => {
  test('a Home Screen app, an installed Android app, and a desktop browser go straight to pairing', () => {
    window.kotharInstall = offer() as never
    for (const platform of [{ ...iphone, standalone: true }, { ...android, standalone: true }, { userAgent: DESKTOP, maxTouchPoints: 0, standalone: false }]) {
      render(<PairScreen platform={platform} initialCode="" done={() => {}} />)
      expect($('[data-pair-form]')).not.toBeNull()
      expect($('[data-home-install]')).toBeNull()
      act(() => root.unmount())
      root = createRoot(container)
    }
  })

  test('index.html keeps an early offer only on https, never in the desktop app or npm run dev', () => {
    const html = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8')
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!).find((s) => s.includes('beforeinstallprompt'))!
    for (const protocol of ['https:', 'http:']) {
      const target = new EventTarget()
      const win = { kotharInstall: undefined as unknown }
      new Function('location', 'addEventListener', 'window', script)({ protocol }, target.addEventListener.bind(target), win)
      const event = offer()
      target.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(protocol === 'https:')
      expect(win.kotharInstall).toBe(protocol === 'https:' ? event : undefined)
    }
  })
})

describe('a reload before pairing', () => {
  test('keeps Continue in browser and the QR link’s code, without sending it; pairing forgets both', async () => {
    history.replaceState(null, '', '/#pair=KOTHAR-AAAAA-BBBBB')
    expect(codeFromLink()).toBe('KOTHAR-AAAAA-BBBBB')
    expect(location.hash).toBe('')
    render(<PairScreen platform={iphone} initialCode={codeFromLink()} done={() => {}} />)
    tap('[data-pair-in-browser]')
    // Reloaded: the address has no code now, and the screen is the pairing one, code filled, nothing sent.
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"deviceId":"d1","key":"k"}', { status: 200 }))
    act(() => root.unmount())
    root = createRoot(container)
    const done = vi.fn()
    render(<PairScreen platform={iphone} initialCode={codeFromLink()} done={done} />)
    expect($('[data-pair-form]')).not.toBeNull()
    expect($<HTMLInputElement>('[aria-label="Pairing code"]')!.value).toBe('KOTHAR-AAAAA-BBBBB')
    expect(fetcher).not.toHaveBeenCalled()
    await act(async () => $<HTMLFormElement>('form')!.requestSubmit())
    expect(done).toHaveBeenCalled()
    expect(codeFromLink()).toBe('')
    act(() => root.unmount())
    root = createRoot(container)
    render(<PairScreen platform={iphone} initialCode="" done={() => {}} />)
    expect(text()).toContain('Add Kothar to your Home Screen')
  })

  test('a code that was used is forgotten, the choice kept', async () => {
    history.replaceState(null, '', '/#pair=KOTHAR-AAAAA-BBBBB')
    render(<PairScreen platform={android} initialCode={codeFromLink()} done={() => {}} />)
    tap('[data-pair-in-browser]')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"error":"used"}', { status: 400 }))
    await act(async () => $<HTMLFormElement>('form')!.requestSubmit())
    expect(text()).toContain('already used')
    expect(codeFromLink()).toBe('')
    act(() => root.unmount())
    root = createRoot(container)
    render(<PairScreen platform={android} initialCode="" done={() => {}} />)
    expect($('[data-pair-form]')).not.toBeNull()
  })
})

describe('Settings → Paired devices, later', () => {
  test('iPhone: how, and that the Home Screen app needs its own code', () => {
    render(<AddLater platform={iphone} />)
    expect(text()).toContain('Add to Home Screen')
    expect(text()).toContain('needs its own code')
  })

  test('Android: Install while the browser offers it, the menu otherwise; gone once installed and in an app', async () => {
    render(<AddLater platform={android} />)
    expect(text()).toContain('browser’s menu')
    expect($('[data-home-install]')).toBeNull()
    const event = offer('accepted')
    act(() => void window.dispatchEvent(event))
    await act(async () => $('[data-home-install]')!.click())
    expect(event.prompt).toHaveBeenCalledTimes(1)
    expect(text()).toBe('')
    resetInstall()
    render(<AddLater platform={{ ...android, standalone: true }} />)
    expect(text()).toBe('')
    render(<AddLater platform={{ userAgent: DESKTOP, maxTouchPoints: 0, standalone: false }} />)
    expect(text()).toBe('')
  })
})
