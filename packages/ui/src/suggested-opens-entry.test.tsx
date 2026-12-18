// @vitest-environment jsdom
// Home's suggested extensions: a click on one's name opens the Marketplace on that extension's entry, not its front page.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { MarketEntry } from '@kothar/core/shared'
import { SuggestedExtensions } from './chat/suggested-extensions.tsx'
import { MarketplaceDialog, type Market } from './marketplace.tsx'
import { useShortcuts } from './shortcuts.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: !query.includes('max-width'), addEventListener: () => {} }))
  localStorage.clear()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const entry = (id: string, name: string, kind: MarketEntry['kind'] = 'extension'): MarketEntry => ({ id, kind, name, author: 'Ana', description: name, repo: `ana/${id}` })
const market: Market = {
  catalog: { entries: [entry('pomodoro', 'Pomodoro'), entry('git', 'Git'), entry('notes', 'Notes'), entry('dusk', 'Dusk', 'theme')] },
  marketFailures: {},
  extensions: [],
}

// Home and the Marketplace as the app has them: ⌘⇧X's action (runShortcut('marketplace')) opens it.
function App() {
  const [open, setOpen] = useState(false)
  useShortcuts({ marketplace: () => setOpen(true) })
  return (
    <>
      <SuggestedExtensions extensions={[]} communityExtensions={false} marketFailures={{}} offline={false} connected send={() => {}} />
      <MarketplaceDialog open={open} close={() => setOpen(false)} market={market} connected send={() => {}} />
    </>
  )
}

test("a suggestion's name opens the Marketplace on its entry, in Extensions, even when Themes was picked last", () => {
  localStorage.setItem('kothar.marketplaceKind', 'theme')
  act(() =>
    root.render(
      <LazyMotion features={domAnimation} strict>
        <MotionConfig transition={{ duration: 0 }}>
          <Tooltip.Provider>
            <App />
          </Tooltip.Provider>
        </MotionConfig>
      </LazyMotion>,
    ),
  )
  const name = container.querySelector('[data-suggested="notes"] button') as HTMLElement
  act(() => name.click())
  expect(document.querySelector('[role="group"][aria-label="Category"] [aria-pressed="true"]')?.textContent).toBe('Extensions')
  expect(document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('aria-label')).toBe('Notes')
  expect(document.querySelector('article[aria-label="Notes"]')).not.toBeNull()
})
