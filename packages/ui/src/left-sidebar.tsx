import type { ReactNode } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import { CHAT_NOUN, PanelToggle } from './controls.tsx'
import { PanelBody, type SidebarProps } from './right-sidebar.tsx'
import { sideEntries } from './extension-popups.tsx'
import { rowEntries, showIcon, useIconChoices, useRowItems } from './icon-visibility.ts'
import { arrange, FIXED, movePanel, sideItems, useSides } from './panel-sides.ts'
import { useInboxEntry } from './inbox-badge.tsx'
import { chooseSideTab, spaceOf, useSideTab } from './panel-tab.ts'
import type { TabEntry } from './panel-tabs.tsx'
import { SidebarNav, SidebarTabBar, useTabBarShown } from './sidebar-nav.tsx'
import { useBindings } from './shortcuts.ts'

// The first tab's name, capitalised as a tab's name is.
const SPACES = CHAT_NOUN.many[0]!.toUpperCase() + CHAT_NOUN.many.slice(1)

type LeftSidebarProps = {
  // The open chat's extension panels, for their launchers and any tab moved to this side.
  panels: PanelTab[]
  // The Spaces list (ChatNav), given the launchers to show first, above Home.
  nav: (launchers: ReactNode) => ReactNode
  // Settings: always under whichever tab is open.
  footer: ReactNode
  // The open chat, for a tab moved here from the right sidebar; without one, only Spaces shows.
  body?: SidebarProps
  // Closes the sidebar while it's shown over the chat; docked, it has no close button of its own.
  hide?: () => void
}

/**
 * The left sidebar: the launchers (Inbox first, then Artifacts, Research, Notes, …) as a list or a row of icons (Settings →
 * Appearance → Sidebar navigation), then Home, then the spaces and groups, then Settings. Spaces is its first tab, which can't move;
 * a tab dragged here from the right sidebar (panel-sides.ts) joins it. Its tab bar shows only while there are two tabs
 * or more to pick from (or a tab is being dragged from the right, so there's somewhere to drop it): with Spaces alone,
 * the bar would hold one icon, so it's hidden. The Inbox is always the first launcher, with or without a chat open.
 */
export function LeftSidebar({ panels, nav, footer, body, hide }: LeftSidebarProps) {
  // Each space keeps its own tab (panel-tab.ts); a subagent's chat, its space's.
  const space = body && spaceOf(body.chats, body.chatId)
  const tab = useSideTab('left', space)
  const items = sideItems(panels, !!body)
  const arranged = arrange(items, useSides())
  const keys = useBindings()
  const here = arranged.left.filter((i) => i.kind === 'tab').map((i) => i.id)
  // A tab moved back to the right (or gone with its chat) leaves this side on Spaces.
  const shown = body && here.includes(tab) ? tab : FIXED.left
  // Icons hidden in Settings → Appearance leave the row (icon-visibility.ts); the open tab stays.
  const choices = useIconChoices()
  const entries = sideEntries(arranged.left, panels, keys)
  const tabs: TabEntry[] = rowEntries([{ id: FIXED.left, label: SPACES, icon: 'chat' }, ...entries.filter((e) => !e.open)], shown, choices)
  const inbox = useInboxEntry()
  const launchers = [inbox, ...rowEntries(entries.filter((e) => e.open), '', choices)]
  const movable = useRowItems(items, space)
  const move = (id: string, side: 'left' | 'right', index: number) => movePanel(movable, id, side, index)
  const bar = useTabBarShown('left', tabs)
  return (
    <>
      {(bar || hide) && (
        <SidebarTabBar
          side="left"
          bar={bar}
          tabs={tabs}
          active={shown}
          choose={(id) => chooseSideTab('left', id, space)}
          move={move}
          hide={(id) => showIcon(id, false)}
          toggle={hide && <PanelToggle side="left" label="Left sidebar" noun="sidebar" open toggle={hide} action="toggleSidebar" />}
        />
      )}
      {shown === FIXED.left || !body ? (
        <div role={bar ? 'tabpanel' : undefined} aria-label={SPACES} className="flex min-h-0 flex-1 flex-col">
          {nav(
            <div className="flex shrink-0 flex-col pr-8" data-launcher-rows>
              <SidebarNav side="left" entries={launchers} move={move} hide={(id) => showIcon(id, false)} />
            </div>,
          )}
        </div>
      ) : (
        <PanelBody {...body} tab={shown} />
      )}
      {footer}
    </>
  )
}
