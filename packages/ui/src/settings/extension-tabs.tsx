// The Extensions page's two tabs: Built-in (first) and Community. Both stay drawn, the other one hidden, so search and
// kothar:settings links find what's on either: revealSetting's REVEAL_EVENT shows the tab it's on before scrolling.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Tabs } from 'radix-ui'
import { REVEAL_EVENT } from './search.ts'

export type ExtensionTab = 'built-in' | 'community'

const TABS: { value: ExtensionTab; label: string }[] = [
  { value: 'built-in', label: 'Built-in' },
  { value: 'community', label: 'Community' },
]

// The tab shown last, kept while Kothar runs, so ‹ Extensions back from an extension's page lands on its row's tab.
let lastTab: ExtensionTab = 'built-in'

/** Makes the Extensions page open on tab next time (an extension's page calls it for the tab its row is on). */
export const rememberExtensionTab = (tab: ExtensionTab) => {
  lastTab = tab
}

const isTab = (value: string | undefined): value is ExtensionTab => value === 'built-in' || value === 'community'

export function ExtensionTabs({ builtIn, community, communityCount }: { builtIn: ReactNode; community: ReactNode; communityCount: number }) {
  const [tab, setTab] = useState<ExtensionTab>(() => lastTab)
  const root = useRef<HTMLDivElement>(null)
  const show = (next: ExtensionTab) => {
    lastTab = next
    setTab(next)
  }
  useEffect(() => {
    const el = root.current
    if (!el) return
    const reveal = (e: Event) => {
      const panel = (e.target as Element).closest<HTMLElement>('[data-extension-tab]')
      const next = panel?.dataset.extensionTab
      if (!isTab(next)) return
      lastTab = next
      // Drawn at once, so the reveal scrolls to where it now is.
      flushSync(() => setTab(next))
    }
    el.addEventListener(REVEAL_EVENT, reveal)
    return () => el.removeEventListener(REVEAL_EVENT, reveal)
  }, [])
  return (
    <Tabs.Root ref={root} value={tab} onValueChange={(v) => isTab(v) && show(v)} className="flex flex-col">
      <Tabs.List aria-label="Extensions" className="mb-16 flex w-fit shrink-0 rounded border bg-panel p-2">
        {TABS.map((t) => (
          <Tabs.Trigger
            key={t.value}
            value={t.value}
            className="flex h-24 items-center gap-6 rounded-sm px-10 text-sm text-muted transition-colors hover:text-text focus-visible:outline-offset-1 data-[state=active]:bg-raised data-[state=active]:text-text data-[state=active]:shadow-raised data-pointer:outline-none"
            // As in the Settings nav: a click picks a tab without the keyboard's focus ring.
            onPointerDown={(e) => {
              e.currentTarget.dataset.pointer = ''
            }}
            onKeyDown={(e) => delete e.currentTarget.dataset.pointer}
            onBlur={(e) => delete e.currentTarget.dataset.pointer}
          >
            {t.label}
            {t.value === 'community' && communityCount > 0 && (
              <span className="text-xs text-faint tabular-nums">
                {communityCount}
              </span>
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {/* forceMount keeps the other tab's rows in the page, hidden, for search and links to find. */}
      <Tabs.Content value="built-in" forceMount hidden={tab !== 'built-in'} data-extension-tab="built-in">
        {builtIn}
      </Tabs.Content>
      <Tabs.Content value="community" forceMount hidden={tab !== 'community'} data-extension-tab="community">
        {community}
      </Tabs.Content>
    </Tabs.Root>
  )
}
