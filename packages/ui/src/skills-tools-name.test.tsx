// @vitest-environment jsdom
// ⌘⇧X opens the Marketplace, or with its switch off the same window as Skills and MCP servers; every name for that action
// (Settings' Shortcuts list, the ⌘P command, the ⌘O row, the app menu) follows the switch, so none says Marketplace for
// a window titled Skills and MCP servers. The switch itself stays Marketplace.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { appCommands, type AppCommandsContext } from './app-commands.ts'
import { SearchPalette } from './search.tsx'
import { marketplaceName, nameMarketplaceAction, reloadShortcuts, shortcutActions, useShortcuts } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  reloadShortcuts()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  nameMarketplaceAction(true)
  vi.unstubAllGlobals()
})

const action = () => shortcutActions().find((a) => a.id === 'marketplace')!

test('the action is named for what it opens, and back again', () => {
  expect(marketplaceName(true)).toBe('Marketplace')
  expect(marketplaceName(false)).toBe('Skills and MCP servers')
  expect(action().label).toBe('Marketplace')
  nameMarketplaceAction(false)
  expect(action()).toMatchObject({ label: 'Skills and MCP servers', menuLabel: 'Skills and MCP servers…', menu: true })
  // Its keys don't change with its name.
  expect(action().defaultKeys).toBe('Alt+Shift+X')
  nameMarketplaceAction(true)
  expect(action()).toMatchObject({ label: 'Marketplace', menuLabel: 'Marketplace…' })
})

function Keys() {
  useShortcuts({})
  return null
}

test("the app menu gets the action's name with its keys, and again when the switch changes", () => {
  const sent: [Record<string, string | null>, Record<string, string> | undefined][] = []
  vi.stubGlobal('kothar', { setMenuShortcuts: (keys: Record<string, string | null>, labels?: Record<string, string>) => sent.push([keys, labels]) })
  act(() => root.render(<Keys />))
  expect(sent.at(-1)![1]).toMatchObject({ marketplace: 'Marketplace…' })
  act(() => nameMarketplaceAction(false))
  expect(sent.at(-1)![1]).toMatchObject({ marketplace: 'Skills and MCP servers…' })
  expect(sent.at(-1)![0].marketplace).toBe('Alt+Shift+X')
})

const noop = () => {}
const context = (change: Partial<AppCommandsContext>): AppCommandsContext => ({
  panels: [],
  commands: [],
  extensions: [],
  connected: true,
  send: noop,
  scheme: 'dark',
  setScheme: noop,
  settingsPages: [],
  openSettings: noop,
  toggleSidebar: noop,
  toggleContext: noop,
  search: noop,
  inbox: noop,
  openMarketplace: noop,
  getStarted: noop,
  reportBug: noop,
  requestFeature: noop,
  ...change,
})

test("⌘P's command says what it opens", () => {
  const label = (on?: boolean) => appCommands(context(on === undefined ? {} : { marketplaceOn: on })).find((c) => c.id === 'marketplace')!.label
  expect(label(true)).toBe('Open Marketplace')
  expect(label()).toBe('Open Marketplace')
  expect(label(false)).toBe('Open Skills and MCP servers')
})

function palette(marketplaceOn: boolean, open: () => void) {
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <SearchPalette open close={noop} chats={[]} selectedId="" connected={false} send={noop} select={noop} openMarketplace={open} marketplaceOn={marketplaceOn} />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}
const type = (value: string) => {
  const input = document.querySelector('input[aria-label="Search"]') as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const firstRow = () => document.querySelector('[role="option"]')?.textContent ?? ''

test("⌘O's row is there with the switch off too, named to match, and skills or tools find it", () => {
  const open = vi.fn()
  palette(false, open)
  type('skills')
  expect(firstRow()).toContain('Skills and MCP servers')
  expect(firstRow()).not.toContain('Marketplace')
  act(() => (document.querySelector('[role="option"]') as HTMLElement).click())
  expect(open).toHaveBeenCalledTimes(1)
  palette(true, open)
  type('tools')
  expect(firstRow()).toContain('Marketplace')
  expect(firstRow()).toContain('Extensions, MCP servers, themes and skills')
})
