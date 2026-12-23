// The right sidebar: the open chat's extension tabs (Memory, Git, Plan, MCP and the rest), one shown at a time, under
// an icon row the user can arrange (panel-sides.ts). It held the Context tab once; what that showed moved to the
// space's folders panel (chat/space-folders.tsx), Settings → Agents (About you) and Settings → Tools and context.
import { useCallback, useEffect, useMemo } from 'react'
import type { ClientMessage, ContextItem, ExtensionInfo, PanelTab as ExtensionTab, WorkFolder } from '@kothar/core/shared'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { PanelToggle } from './controls.tsx'
import type { Pickers } from './context-parts.tsx'
import { ExtensionViewer } from './extension-viewer.tsx'
import { whileStale } from './extension-links.ts'
import { sideEntries } from './extension-popups.tsx'
import { MIN_WINDOW_PX } from './layout.ts'
import { iconShown, rowEntries, useIconChoices, useRowItems } from './icon-visibility.ts'
import { arrange, movePanel, sideItems, useSides } from './panel-sides.ts'
import { chooseSideTab, extensionTabId, spaceOf, usePanelTab } from './panel-tab.ts'
import { PanelHeading, withoutTabHeading, type TabEntry } from './panel-tabs.tsx'
import { ResizeHandle, usePanelWidth } from './panel-width.tsx'
import { onReveal, revealLater } from './search.tsx'
import { useBindings } from './shortcuts.ts'
import { UpgradeNotice } from './upgrade-notice.tsx'
import { SidebarTabBar, useNavStyle, useTabBarShown } from './sidebar-nav.tsx'
import { panelKey, type ChatView, type State } from './state.ts'

/** What the right sidebar says when the chat has no extension tab to show. */
export const NO_TABS = 'No panels here. Extensions that add one, such as Git or Memory, show it here.'

export type SidebarProps = {
  chatId: string
  // The chat's context items: its folders and files (for the folders panel) and the instructions every agent gets.
  items?: ContextItem[]
  // The items are the last chat's, shown until this chat's arrive (state.ts follow).
  itemsStale?: boolean
  chats: ChatView[]
  workFolder: WorkFolder
  readOnly: boolean
  connected: boolean
  send: (m: ClientMessage) => void
  hide?: () => void
  extensionUi?: State['extensionUi']
  // Installed extensions, for the names over their commands.
  extensions?: ExtensionInfo[]
  panelViews?: State['panelViews']
  terminalErrors?: State['terminalErrors']
  /** The desktop app's pickers (`window.kothar`); a browser tab has none and types paths instead. */
  pickers?: Pickers
}

/** Whether a panel's view already opens with a heading of this name, so the body doesn't show it twice. */
export function opensWith(view: ExtensionView | undefined, title: string): boolean {
  let first: ExtensionView | undefined = view
  while (first && (first.type === 'stack' || first.type === 'row')) first = first.children[0]
  const text = first?.type === 'heading' ? first.text : first?.type === 'section' ? first.title : undefined
  return text !== undefined && text.trim().toLowerCase() === title.trim().toLowerCase()
}

/** The thinnest strip of chat an overlaid right sidebar leaves beside it; any thinner, and it takes the whole window. */
export const OVERLAY_STRIP_PX = 160

/**
 * The right sidebar's width while it lies over the chat. A strip of chat narrower than OVERLAY_STRIP_PX is only
 * cut-off fragments, so in a window that narrow the sidebar fills it instead; wider, it keeps its own width. Pure CSS
 * (the window's width, never under the app's minimum), so nothing is measured while drawing.
 */
export function overlayWidth(px: number) {
  const room = `max(100vw, ${MIN_WINDOW_PX.width}px)`
  return `min(${room}, max(${px}px, min(${room}, calc((${px + OVERLAY_STRIP_PX}px - ${room}) * 1000))))`
}

export function RightSidebar(props: SidebarProps) {
  const { chatId, chats, hide } = props
  const chat = chats.find((c) => c.id === chatId)
  // Each space keeps its own tab (panel-tab.ts); a subagent's chat, its space's.
  const space = spaceOf(chats, chatId)
  const tab = usePanelTab(space)
  const extensionUi = props.extensionUi?.chatId === chatId ? props.extensionUi : undefined
  const panels = extensionUi?.panels ?? []
  // The icons that sit on this side (panel-sides.ts), as the user arranged them.
  const items = sideItems(panels, !!chat)
  const saved = useSides()
  const arranged = arrange(items, saved)
  const keys = useBindings()
  const here = arranged.right.filter((i) => i.kind === 'tab').map((i) => i.id)
  // Icons hidden in Settings → Appearance leave the row (icon-visibility.ts); the open tab stays.
  const choices = useIconChoices()
  // A tab moved to the left sidebar (or gone, such as Git in a chat without folders) leaves this one on its first tab
  // the row shows, never a hidden one (Inspector starts hidden); the first of all only when every icon is hidden. The
  // saved tab isn't overwritten, so it opens again where it exists.
  const shown = here.includes(tab) && chat ? tab : (here.find((id) => iconShown(id, choices)) ?? here[0] ?? '')
  const width = usePanelWidth('context')
  const movable = useRowItems(items, space)
  const tabs: TabEntry[] = rowEntries(sideEntries(arranged.right, panels, keys), shown, choices)
  // With one tab, the bar has nothing to pick (sidebar-nav.tsx); it shows as icons or a list, as Appearance says.
  const bar = useTabBarShown('right', tabs)
  const style = useNavStyle('right')
  return (
    <aside className="relative flex shrink-0 flex-col border-l bg-panel" style={{ width: hide ? overlayWidth(width) : width }} aria-label="Right sidebar">
      <ResizeHandle panel="context" />
      <SidebarTabBar
        side="right"
        bar={bar}
        style={style}
        tabs={tabs}
        active={shown}
        choose={(id) => chooseSideTab('right', id, space)}
        move={(id, side, index) => movePanel(movable, id, side, index)}
        toggle={hide && <PanelToggle side="right" label="Right sidebar" noun="right sidebar" open toggle={hide} action="toggleContextPanel" />}
      />
      {shown ? <PanelBody {...props} tab={shown} wide /> : <p className="px-20 py-12 text-sm text-faint">{NO_TABS}</p>}
    </aside>
  )
}

/**
 * A sidebar tab's body: an extension's panel, headed by the tab's name. The right sidebar shows one (wide), and so does
 * the left when the user moved a tab there (panel-sides.ts). side: which, so Kothar hears where it shows (a dock panel
 * is a tab too, so it can show in the dock and a sidebar at once).
 */
export function PanelBody(props: SidebarProps & { tab: string; wide?: boolean; side?: 'left' | 'right' }) {
  const { chatId, chats, connected, send, hide, tab: shown, side: place = 'right' } = props
  const chat = chats.find((c) => c.id === chatId)
  const extensionUi = props.extensionUi?.chatId === chatId ? props.extensionUi : undefined
  // A popup panel opens over the chat instead (extension-popups.tsx), and a header button sits in the chat's header.
  const extensionTabs: ExtensionTab[] = chat ? (extensionUi?.panels ?? []).filter((p) => p.placement !== 'popup' && p.placement !== 'header' && p.tab !== false) : []
  const extensionTab = extensionTabs.find((p) => extensionTabId(p.extension, p.id) === shown)
  const panelView = extensionTab && props.panelViews?.[panelKey(chatId, extensionTab.extension, extensionTab.id)]
  const panelTitle = extensionTab?.title ?? ''
  const tabView = useMemo(() => withoutTabHeading(panelView?.view, panelTitle), [panelView?.view, panelTitle])
  // By the tab's names, not the tab object, which is new on every render.
  const tabExtension = extensionTab?.extension
  const tabPanel = extensionTab?.id
  useEffect(() => {
    if (!connected || !tabExtension || !tabPanel) return
    send({ type: 'extension.panel.get', chatId, extension: tabExtension, panel: tabPanel, place })
    // Closed, or showing another: Kothar may stop its extension for idling again (a lost connection says so itself).
    return () => send({ type: 'extension.panel.close', chatId, extension: tabExtension, panel: tabPanel, place })
  }, [chatId, connected, tabExtension, tabPanel, place, send])
  // Over the chat (a window too narrow to dock it, where hide is given), the sidebar closes on any jump to a message, so
  // the message shows: its own quotes, and a jump the core asks for (a bookmark's row runs host.openChat, which reaches
  // the window as extension.chat.open). Once: the right sidebar's hide toggles it, so a second call would reopen it.
  const closeOnJump = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el || !hide) return
      let closed = false
      return onReveal(() => {
        if (closed) return
        closed = true
        hide()
      })
    },
    [hide],
  )
  if (!extensionTab) return null
  const act = (action: ExtensionAction) =>
    send({ type: 'extension.panel.action', chatId, extension: extensionTab.extension, panel: extensionTab.id, action })
  const set = (key: string, value: string | number | boolean) => send({ type: 'extension.space.set', chatId, extension: extensionTab.extension, key, value })
  // Its one-off update, offered at the top of the tab (upgrade-notice.tsx).
  const owner = props.extensions?.find((e) => e.id === extensionTab.extension)
  return (
    <div ref={closeOnJump} className="relative flex min-h-0 flex-1 flex-col">
      {owner && <UpgradeNotice extension={owner} connected={connected} send={send} />}
      <div
        // Padded on the right too: a scrollbar gutter is no padding, as overlay scrollbars (macOS) take no room, so the
        // switches and buttons at a row's end would touch the edge and be cut by the overflow clip.
        className={`flex min-w-0 flex-1 scroll-inset flex-col gap-18 overflow-x-hidden overflow-y-auto py-12 pr-12 ${props.wide ? 'pl-20' : 'pl-12'}`}
        role="tabpanel"
        aria-label={panelTitle}
        {...whileStale(panelView?.stale || extensionUi?.stale)}
      >
        {!opensWith(tabView, panelTitle) && (
          <PanelHeading
            title={panelTitle}
            actions={
              tabView?.type === 'stack' && tabView.header?.length ? (
                <ExtensionViewer
                  extension={extensionTab.extension}
                  view={{ type: 'row', children: tabView.header }}
                  name={panelTitle}
                  act={act}
                  set={set}
                  reveal={(path) => send({ type: 'reveal', path })}
                />
              ) : undefined
            }
          />
        )}
        <ExtensionViewer
          extension={extensionTab.extension}
          view={tabView}
          error={panelView?.error}
          name={panelTitle}
          retry={() => send({ type: 'extension.panel.get', chatId, extension: extensionTab.extension, panel: extensionTab.id, place })}
          act={act}
          set={set}
          reveal={(path) => send({ type: 'reveal', path })}
          // Over the chat, the sidebar then closes (closeOnJump).
          showMessage={(entry) => revealLater({ chatId, entry })}
        />
      </div>
    </div>
  )
}
