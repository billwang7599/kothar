import { memo, type ComponentProps } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import type { SettingsPage } from './settings.tsx'
import { ChatNav, SidebarFooter } from './sidebar.tsx'
import { LeftSidebar } from './left-sidebar.tsx'

type SidebarProps = {
  hide?: () => void
  panels: PanelTab[]
  nav: Omit<ComponentProps<typeof ChatNav>, 'launchers'>
  settingsKeys: ComponentProps<typeof SidebarFooter>['settingsKeys']
  openSettings: (page?: SettingsPage) => void
  body: ComponentProps<typeof LeftSidebar>['body']
}

/**
 * The left sidebar, memoized: given chats that change only when something it draws does (main.tsx's `chrome`,
 * quiet.ts sameChatsForChrome), it doesn't draw again for each frame of a streaming reply, its thinking or its tools.
 */
export const Sidebar = memo(function Sidebar({ hide, panels, nav, settingsKeys, openSettings, body }: SidebarProps) {
  return (
    <LeftSidebar
      hide={hide}
      panels={panels}
      nav={(launchers) => <ChatNav {...nav} launchers={launchers} />}
      footer={<SidebarFooter settingsKeys={settingsKeys} openSettings={() => openSettings()} />}
      body={body}
    />
  )
}, sameSidebar)

/** Props compared one level into `nav` and `body`, which are built fresh each draw from values that mostly aren't. */
function sameSidebar(a: SidebarProps, b: SidebarProps) {
  const shallow = (x: object | false | undefined, y: object | false | undefined) =>
    x === y ||
    (!!x && !!y && Object.keys(x).length === Object.keys(y).length && Object.entries(x).every(([k, v]) => (y as Record<string, unknown>)[k] === v))
  return (
    a.hide === b.hide &&
    a.panels === b.panels &&
    a.settingsKeys === b.settingsKeys &&
    a.openSettings === b.openSettings &&
    shallow(a.nav, b.nav) &&
    shallow(a.body, b.body)
  )
}
