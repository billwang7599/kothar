import type { ReactNode } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import { CHAT_NOUN, PanelToggle } from './controls.tsx'
import { PanelBody, type ContextPanelProps } from './context-panel.tsx'
import { sideEntries } from './extension-popups.tsx'
import { rowEntries, showIcon, useIconChoices, useRowItems } from './icon-visibility.ts'
import { INBOX_ID, inboxLabel, openInbox } from './inbox.ts'
import { arrange, FIXED, movePanel, sideItems, useSides } from './panel-sides.ts'
import { chooseSideTab, useSideTab } from './panel-tab.ts'
import { PanelTabs, type TabEntry } from './panel-tabs.tsx'
import { useBindings } from './shortcuts.ts'

// The first icon's name, capitalised as a tab's name is.
const SPACES = CHAT_NOUN.many[0]!.toUpperCase() + CHAT_NOUN.many.slice(1)

type LeftSidebarProps = {
  // The open chat's extension panels, for the icons that sit on this side.
  panels: PanelTab[]
  // The Spaces list (ChatNav): the first icon's view, fixed in place.
  nav: ReactNode
  // Settings: always under whichever tab is open.
  footer: ReactNode
  // The open chat, for a tab moved here from the right sidebar; without one, only Spaces shows.
  body?: ContextPanelProps
  // How many cards wait in the Inbox.
  waiting?: number
  // Closes the sidebar while it's shown over the chat; docked, it has no close button of its own.
  hide?: () => void
}

/**
 * The left sidebar: an icon row like the right sidebar's, then the open tab, then the footer. Its first icon is always
 * Spaces (Home, Pinned, the spaces and groups), which can't move, followed by any tab the user moved here from the
 * right (panel-sides.ts), which shows here, headed by its name, as it would there. After the hairline come the Inbox,
 * which opens its popup and can't move either, and the launchers (Notes, Artifacts, Research). Spaces has its own
 * section labels, so it gets no heading.
 */
export function LeftSidebar({ panels, nav, footer, body, waiting = 0, hide }: LeftSidebarProps) {
  const tab = useSideTab('left')
  const items = sideItems(panels, !!body)
  const arranged = arrange(items, useSides())
  const keys = useBindings()
  const here = arranged.left.filter((i) => i.kind === 'tab').map((i) => i.id)
  // A tab moved back to the right (or gone with its chat) leaves this side on Spaces.
  const shown = body && here.includes(tab) ? tab : FIXED.left
  // Icons hidden in Settings → Appearance leave the row (icon-visibility.ts); the open tab stays.
  const choices = useIconChoices()
  const tabs: TabEntry[] = rowEntries(
    [
      { id: FIXED.left, label: SPACES, icon: 'chat' },
      { id: INBOX_ID, label: inboxLabel(waiting), icon: 'inbox', open: openInbox, keys: keys.inbox ?? null, badge: waiting },
      ...sideEntries(arranged.left, panels, keys),
    ],
    shown,
    choices,
  )
  const movable = useRowItems(items)
  return (
    <>
      <header className="flex h-44 shrink-0 items-center justify-between gap-8 border-b px-12">
        <PanelTabs
          tabs={tabs}
          active={shown}
          choose={(id) => chooseSideTab('left', id)}
          side="left"
          move={(id, side, index) => movePanel(movable, id, side, index)}
          hide={(id) => showIcon(id, false)}
        />
        {hide && <PanelToggle side="left" label="Left sidebar" noun="sidebar" open toggle={hide} action="toggleSidebar" />}
      </header>
      {shown === FIXED.left || !body ? (
        <div role="tabpanel" aria-label={SPACES} className="flex min-h-0 flex-1 flex-col">
          {nav}
        </div>
      ) : (
        <PanelBody {...body} tab={shown} />
      )}
      {footer}
    </>
  )
}
