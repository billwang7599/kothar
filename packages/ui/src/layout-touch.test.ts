// Phones and tablets (DESIGN.md → Touch): which a touch screen is, how wide its sidebar is, when its panels dock, and
// that a phone on its side is still a phone. layout.ts reads the pointer and the screen once at load, so each case
// loads it fresh with its own.
import { afterEach, expect, test, vi } from 'vitest'

async function layoutOn(device: { coarse: boolean; screen: [number, number] }) {
  vi.resetModules()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: device.coarse && query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('screen', { width: device.screen[0], height: device.screen[1] })
  return import('./layout.ts')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

test('a mouse is never a touch screen: the desktop keeps its 232 px sidebar and docks beside 440 px of chat', async () => {
  const layout = await layoutOn({ coarse: false, screen: [1512, 982] })
  expect(layout.TOUCH).toBeUndefined()
  expect(layout.PANEL_PX.sidebar).toBe(232)
  expect(layout.CHAT_BESIDE_PANELS_PX).toBe(440)
  expect(layout.dockedPanels(672)).toBe('sidebar')
})

test('a phone is a screen under 600 px on its short side, upright or on its side', async () => {
  expect((await layoutOn({ coarse: true, screen: [390, 844] })).TOUCH).toBe('phone')
  expect((await layoutOn({ coarse: true, screen: [844, 390] })).TOUCH).toBe('phone')
  expect((await layoutOn({ coarse: true, screen: [744, 1133] })).TOUCH).toBe('tablet')
  expect((await layoutOn({ coarse: true, screen: [1366, 1024] })).TOUCH).toBe('tablet')
})

test('a phone on its side, wider than 600 px but no taller, gets the phone layout, never a cramped desktop one', async () => {
  const { PHONE_QUERY } = await layoutOn({ coarse: true, screen: [844, 390] })
  expect(PHONE_QUERY).toContain('(max-height: 599px)')
  expect(PHONE_QUERY).toContain('(max-width: 599px)')
  expect(PHONE_QUERY.startsWith('(pointer: coarse)')).toBe(true)
})

test('a tablet docks its wider sidebar on its side and opens it over the chat upright, as iPad apps do', async () => {
  const { PANEL_PX, dockedPanels } = await layoutOn({ coarse: true, screen: [820, 1180] })
  expect(PANEL_PX.sidebar).toBe(280)
  // iPad mini and iPad Air upright: over the chat.
  expect(dockedPanels(744)).toBe('none')
  expect(dockedPanels(820)).toBe('none')
  // On their side: the sidebar docks, and from 1180 the right panel too, the chat keeping 560 px.
  expect(dockedPanels(1133)).toBe('sidebar')
  expect(dockedPanels(1180)).toBe('both')
  expect(dockedPanels(1366)).toBe('both')
})
