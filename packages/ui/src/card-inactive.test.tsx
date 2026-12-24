// @vitest-environment jsdom
// An extension's cards in a chat once that extension is uninstalled or off: a calm, quiet card that says why, with no
// buttons that would fail (Unknown extension "artifacts"), and Install… on the Marketplace when it's gone.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { Chat } from './chat.tsx'
import { useShortcuts } from './shortcuts.ts'
import type { ChatView, Item } from './state.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
let sent: ClientMessage[]
let marketplaceOpened: number

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollTo = vi.fn()
  HTMLElement.prototype.scrollIntoView = vi.fn()
  sent = []
  marketplaceOpened = 0
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  localStorage.clear()
  vi.unstubAllGlobals()
})

const CARD: Item = {
  kind: 'note',
  text: 'Made the artifact "Sales chart"',
  extension: 'artifacts',
  panel: 'library',
  action: { name: 'show', value: 'chart' },
  card: {
    title: 'Sales chart',
    badge: 'HTML',
    buttons: [
      { label: 'Expand', icon: 'expand', action: { name: 'expand', value: 'chart' } },
      { label: 'Open in browser', icon: 'external', open: false, action: { name: 'browser', value: 'chart' } },
    ],
  },
}
const PLAIN: Item = { kind: 'note', text: 'Saved to the library', extension: 'artifacts', panel: 'library' }

const extension = (id: string, name: string, enabled: boolean): ExtensionInfo => ({ id, name, description: name, enabled, settings: [], values: {} })
const MEMORY = extension('memory', 'Memory', true)

// The app's Marketplace opener, ⌘⇧X's action, which Install… runs (showInMarketplace).
function Shortcuts() {
  useShortcuts({ marketplace: () => marketplaceOpened++ })
  return null
}

function render(extensions: ExtensionInfo[]) {
  const view: ChatView = {
    id: 'c1',
    name: 'sales',
    folders: [],
    files: [],
    engine: 'fake',
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    items: [{ kind: 'user', text: 'Chart the sales', entry: 0 }, CARD, PLAIN, { kind: 'text', text: 'Done.', entry: 1 }],
    draft: '',
    queue: [],
  }
  const panels = extensions.some((e) => e.id === 'artifacts' && e.enabled)
    ? [{ extension: 'artifacts', id: 'library', title: 'Artifacts', placement: 'dock' as const }]
    : []
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider delayDuration={0}>
            <Shortcuts />
            <Chat
              chat={view}
              chats={[view]}
              engines={[{ id: 'fake', enabled: true, installed: true, signedIn: true }]}
              connected
              send={(m) => sent.push(m)}
              openSettings={() => {}}
              sidebarOpen
              toggleSidebar={() => {}}
              contextOpen={false}
              contextOverlay={false}
              toggleContext={() => {}}
              columnPx={720}
              notify={() => {}}
              workFolder={{ defaultPath: '/work', canSandbox: true }}
              extensions={extensions}
              extensionUi={{ chatId: 'c1', panels, commands: [] }}
            />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
}

const card = () => container.querySelector<HTMLElement>('[data-note-card]')!
const buttonsIn = (el: Element) => [...el.querySelectorAll('button')]

test("an uninstalled extension's card has no buttons that fail: it says so, and Install… opens the Marketplace", () => {
  render([MEMORY])
  expect(card().dataset.cardInactive).toBe('missing')
  expect(card().textContent).toContain('Sales chart')
  expect(card().textContent).toContain('Artifacts isn’t installed')
  expect(card().querySelector('[data-card-button]')).toBeNull()
  expect(card().querySelector('[data-card-open]')).toBeNull()
  expect(buttonsIn(card()).map((b) => b.textContent)).toEqual(['Install…'])
  act(() => buttonsIn(card())[0]!.click())
  expect(marketplaceOpened).toBe(1)
  // A plain note from it is just text, not a link that would fail.
  const plain = [...container.querySelectorAll('div, button')].find((el) => el.textContent === 'Saved to the library')!
  expect(plain.tagName).toBe('DIV')
  expect(sent.filter((m) => m.type.startsWith('extension.'))).toEqual([])
})

test("an extension that's off: its card says it's off, with nothing to press", () => {
  render([MEMORY, extension('artifacts', 'Artifacts', false)])
  expect(card().dataset.cardInactive).toBe('off')
  expect(card().textContent).toContain('Artifacts is off')
  expect(buttonsIn(card())).toEqual([])
})

test("while the extension is on, the card opens and keeps its buttons", () => {
  render([MEMORY, extension('artifacts', 'Artifacts', true)])
  expect(card().dataset.cardInactive).toBeUndefined()
  expect(card().textContent).toContain('Made the artifact')
  expect([...card().querySelectorAll('[data-card-button]')].map((b) => b.getAttribute('aria-label'))).toEqual(['Expand', 'Open in browser'])
})

test('before the core lists any extension, a card is drawn as it was, never as gone', () => {
  render([])
  expect(card().dataset.cardInactive).toBeUndefined()
  expect(card().querySelectorAll('[data-card-button]')).toHaveLength(2)
})
