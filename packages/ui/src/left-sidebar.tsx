import type { ReactNode } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import { CHAT_NOUN, PanelToggle } from './controls.tsx'
import { PanelBody, type SidebarProps } from './right-sidebar.tsx'
import { sideEntries } from './extension-popups.tsx'
import { rowEntries, useIconChoices, useRowItems } from './icon-visibility.ts'
import { arrange, FIXED, inboxItem, movePanel, SEARCH_ID, searchItem, sideItems, useSides, type Side } from './panel-sides.ts'
import { useInboxEntry } from './inbox-badge.tsx'
import { INBOX_ID } from './inbox.ts'
import { chooseSideTab, spaceOf, useSideTab } from './panel-tab.ts'
import type { TabEntry } from './panel-tabs.tsx'
import { SidebarNav, SidebarTabBar, useTabBarShown } from './sidebar-nav.tsx'
import { runShortcut, useBindings } from './shortcuts.ts'
import { usePhone } from './layout.ts'

// The first tab's name, capitalised as a tab's name is.
const SPACES = CHAT_NOUN.many[0]!.toUpperCase() + CHAT_NOUN.many.slice(1)

const openSearch = () => runShortcut('search')

type LeftSidebarProps = {
  // The open chat's extension panels, for their launchers and any tab moved to this side.
  panels: PanelTab[]
  // The Spaces list (ChatNav), given the launchers to show first.
  nav: (launchers: ReactNode) => ReactNode
  // Settings: always under whichever tab is open.
  footer: ReactNode
  // The open chat, for a tab moved here from the right sidebar; without one, only Spaces shows.
  body?: SidebarProps
  // Closes the sidebar while it's shown over the chat; docked, it has no close button of its own.
  hide?: () => void
}

/**
 * The left sidebar: the launchers (Inbox first, then Search, Artifacts, Research, Notes, …) as a list or a row of icons (Settings →
 * Appearance → Sidebar navigation), then the spaces, then Settings. Spaces is its first tab, which can't move;
 * a tab dragged here from the right sidebar (panel-sides.ts) joins it. The launchers, the Inbox among them, can be put in
 * any order (dragged, or ⌥↑ / ⌥↓), the same in every space. Its tab bar shows only while there are two tabs
 * or more to pick from (or a tab is being dragged from the right, so there's somewhere to drop it): with Spaces alone,
 * the bar would hold one icon, so it's hidden. The Inbox is the first launcher out of the box, with or without a chat open.
 */
export function LeftSidebar({ panels, nav, footer, body, hide }: LeftSidebarProps) {
  // Each space keeps its own tab (panel-tab.ts); a subagent's chat, its space's.
  const space = body && spaceOf(body.chats, body.chatId)
  const tab = useSideTab('left', space)
  // The Inbox and Search move among the launchers too (never to the right); they aren't panels, so they're added here.
  const items = [inboxItem(), searchItem(), ...sideItems(panels, !!body)]
  const saved = useSides()
  const arranged = arrange(items, saved)
  const keys = useBindings()
  const here = arranged.left.filter((i) => i.kind === 'tab').map((i) => i.id)
  // A tab moved back to the right (or gone with its chat) leaves this side on Spaces.
  const shown = body && here.includes(tab) ? tab : FIXED.left
  // Icons hidden in Settings → Appearance leave the row (icon-visibility.ts); the open tab stays.
  const choices = useIconChoices()
  const inbox = useInboxEntry()
  const entries = sideEntries(arranged.left, panels, keys).map((e) => 
    e.id === INBOX_ID ? { ...inbox, movable: true } : e.id === SEARCH_ID ? { ...e, open: openSearch, keys: keys.search } : e,
  )
  const tabs: TabEntry[] = rowEntries([{ id: FIXED.left, label: SPACES, icon: 'chat' }, ...entries.filter((e) => !e.open)], shown, choices)
  const launchers = rowEntries(entries.filter((e) => e.open), '', choices)
  const movable = useRowItems(items, space)
  const move = (id: string, side: Side, index: number) => movePanel(movable, id, side, index)
  // The launcher rows count their places among themselves; on this side the tabs moved here come before them.
  const leftTabs = arranged.left.filter((i) => i.kind === 'tab' && movable.includes(i)).length
  const moveLauncher = (id: string, side: Side, index: number) => move(id, side, side === 'left' ? index + leftTabs : index)
  const bar = useTabBarShown('left', tabs)
  // On a phone the list is the first screen, as a phone's list of chats is: no sidebar toggle over it. Tapping a row
  // opens that chat; the one open shows selected (DESIGN.md → Touch).
  const toggles = !!hide && !usePhone()
  return (
    <>
      {(bar || toggles) && (
        <SidebarTabBar
          side="left"
          bar={bar}
          tabs={tabs}
          active={shown}
          choose={(id) => chooseSideTab('left', id, space)}
          move={move}
          toggle={toggles && hide && <PanelToggle side="left" label="Left sidebar" noun="sidebar" open toggle={hide} action="toggleSidebar" />}
        />
      )}
      {shown === FIXED.left || !body ? (
        <div role={bar ? 'tabpanel' : undefined} aria-label={SPACES} className="flex min-h-0 flex-1 flex-col">
          {nav(
            <div className="flex shrink-0 flex-col" data-launcher-rows>
              <SidebarNav side="left" entries={launchers} move={moveLauncher} />
            </div>,
          )}
        </div>
      ) : (
        <PanelBody {...body} tab={shown} side="left" />
      )}
      {footer}
    </>
  )
}
