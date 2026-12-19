// @vitest-environment jsdom
// In a browser tab, no default shortcut sits on a key the browser keeps for itself: the page never sees those presses.
import { afterEach, expect, test, vi } from 'vitest'

const AGENTS = {
  safariMac: ['MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15'],
  firefoxMac: ['MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:159.0) Gecko/20100101 Firefox/159.0'],
  chromeMac: ['MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'],
  firefoxLinux: ['Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64; rv:159.0) Gecko/20100101 Firefox/159.0'],
  chromeWindows: ['Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'],
} as const

// Keys no page can take (Firefox's browser-sets.inc marks them reserved; Chrome and Safari keep ⌘N/⌘T/⌘W the same way).
const EVERY_BROWSER = ['Mod+N', 'Mod+T', 'Mod+W', 'Mod+Shift+N', 'Mod+Shift+T', 'Mod+Shift+W', 'Mod+Q']
const FIREFOX = [...EVERY_BROWSER, 'Mod+Shift+P']

async function defaultsIn(platform: string, userAgent: string, desktop = false) {
  vi.resetModules()
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
  if (desktop) Object.assign(window, { kothar: {} })
  localStorage.clear()
  const shortcuts = await import('./shortcuts.ts')
  return { ...shortcuts, keys: shortcuts.bindings() }
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as { kothar?: unknown }).kothar
})

test.each(Object.entries(AGENTS))('no default shortcut is on a key %s keeps for itself', async (name, [platform, agent]) => {
  const { keys, normalize } = await defaultsIn(platform, agent)
  const kept = name.startsWith('firefox') ? FIREFOX : EVERY_BROWSER
  const taken = Object.entries(keys).filter(([, binding]) => binding && kept.includes(normalize(binding)))
  expect(taken).toEqual([])
})

test('a browser tab gets ⌥⇧N for New space; Firefox gets ⌥⇧P for Switch permissions, other browsers keep ⌘⇧P', async () => {
  expect((await defaultsIn(...AGENTS.safariMac)).keys).toMatchObject({ newSpace: 'Alt+Shift+N', switchPermissions: 'Mod+Shift+P' })
  expect((await defaultsIn(...AGENTS.firefoxMac)).keys).toMatchObject({ newSpace: 'Alt+Shift+N', switchPermissions: 'Alt+Shift+P' })
  expect((await defaultsIn(...AGENTS.chromeWindows)).keys).toMatchObject({ newSpace: 'Alt+Shift+N', switchPermissions: 'Alt+Shift+P' })
})

test('the desktop app keeps ⌘N and ⌘⇧P (its own window, no browser keys)', async () => {
  const { keys } = await defaultsIn(AGENTS.chromeMac[0], AGENTS.chromeMac[1], true)
  expect(keys).toMatchObject({ newSpace: 'Mod+N', switchPermissions: 'Mod+Shift+P' })
})

test('the Mac key for ⌥⇧N is matched by its physical key, whatever character ⌥ types', async () => {
  const { matches } = await defaultsIn(...AGENTS.safariMac)
  const press = { key: '˜', code: 'KeyN', metaKey: false, ctrlKey: false, altKey: true, shiftKey: true }
  expect(matches(press, 'Alt+Shift+N', true)).toBe(true)
})
