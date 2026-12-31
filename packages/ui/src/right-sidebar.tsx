// The right sidebar: the open chat's extension tabs (Memory, Git, Plan, MCP and the rest), one shown at a time, under
// an icon row the user can arrange (panel-sides.ts). It held the Context tab once; what that showed moved to the
// space's folders panel (chat/space-folders.tsx), Settings → Agents (About you) and Settings → Tools and context.
import { use, useCallback, useEffect, useMemo, useState } from 'react'
import type { ClientMessage, ContextItem, ExtensionInfo, PanelTab as ExtensionTab, WorkFolder } from '@kothar/core/shared'
import type { ExtensionAction, ExtensionView } from '@kothar/extension-api'
import { TopBanners } from './banners.tsx'
import { Contained } from './contained.tsx'
import { PanelToggle } from './controls.tsx'
import type { Pickers } from './context-parts.tsx'
import { ExtensionViewer } from './extension-viewer.tsx'
import { whileStale } from './extension-links.ts'
import { late } from './late.ts'
import { MarketContext } from './market-context.ts'
import { sideEntries } from './extension-popups.tsx'
import { inRow, rowEntries, useIconChoices, useRowItems } from './icon-visibility.ts'
import { arrange, movePanel, sideItems, useSides } from './panel-sides.ts'
import { chooseSideTab, chosenIn, extensionTabId, spaceOf, usePanelTab } from './panel-tab.ts'
import { PanelHeading, withoutTabHeading, type TabEntry } from './panel-tabs.tsx'
import { ResizeHandle, usePanelWidth } from './panel-width.tsx'
import { onReveal } from './reveal.ts'
import { useBindings } from './shortcuts.ts'
import { UpgradeNotice } from './upgrade-notice.tsx'
import { SidebarTabBar, useNavStyle, useTabBarShown } from './sidebar-nav.tsx'
import { panelKey, type ChatView, type State } from './state.ts'
import { FILL_COLUMN } from './shared-classes.ts'

// An extension's waiting new version, over its tab (tab-update.tsx): most tabs have none, so it isn't launch code.
const tabUpdate = late(() => import('./tab-update.tsx'))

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
 * (the window's width, which a desktop window never takes under the app's minimum and a phone may), so nothing is
 * measured while drawing.
 */
export function overlayWidth(px: number) {
  const room = '100vw'
  return `min(${room}, max(${px}px, min(${room}, calc((${px + OVERLAY_STRIP_PX}px - ${room}) * 1000))))`
}

/** The right sidebar; if drawing it throws, only it shows a notice, and the chat beside it keeps working. */
export function RightSidebar(props: SidebarProps) {
  const width = usePanelWidth('context')
  return (
    <aside className="relative flex shrink-0 flex-col border-l bg-panel" style={{ width: props.hide ? overlayWidth(width) : width }} aria-label="Right sidebar">
      <ResizeHandle panel="context" />
      <Contained text="The right sidebar couldn't be shown." from={[props.chatId, props.extensionUi]}>
        <SideTabs {...props} />
      </Contained>
    </aside>
  )
}

/**
 * The tab to open on when none is saved, of those the row shows: one whose extension left a note in this chat (a plan's
 * card), so it has something in it; else Memory, which every chat fills; else the first. Read from what the window
 * already has: asking every extension for its view first would cost a draw of each, and switch the tab as they answered.
 */
function firstTab(ids: string[], chat?: ChatView): string | undefined {
  const of = (extension?: string) => extension && ids.find((id) => id.startsWith(`extension:${extension}/`))
  const note = chat?.items.findLast((i) => i.kind === 'note' && of(i.extension))
  return (note?.kind === 'note' && of(note.extension)) || of('memory') || ids[0]
}

function SideTabs(props: SidebarProps) {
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
  const tabsHere = arranged.right.filter((i) => i.kind === 'tab')
  const here = tabsHere.map((i) => i.id)
  // Icons hidden in Settings → Appearance leave the row, and so do tabs with nothing in them (icon-visibility.ts); the
  // open tab stays.
  const choices = useIconChoices()
  // With no saved tab, or one that isn't here (moved to the left sidebar, or gone, such as Git in a chat without folders),
  // it opens on a tab with something in it (firstTab) and stays there while this space shows, whatever happens in the
  // chat. That's never saved, so a saved tab opens again where it exists.
  const [opened, setOpened] = useState({ space, tab: '' })
  // The last tab chosen in another space counts as not here while it's empty in this one: a new space never opens on "No
  // plan yet". Chosen in this space (⌘P's Show Plan), it opens, empty or not.
  const elsewhere = tabsHere.some((i) => i.id === tab && i.empty) && !chosenIn(space, 'right', tab)
  let shown = tab
  if (!chat || !here.includes(tab) || elsewhere) {
    shown = opened.space === space && here.includes(opened.tab) ? opened.tab : firstTab(tabsHere.filter((i) => inRow(i, choices)).map((i) => i.id), chat) || (here[0] ?? '')
    if (shown !== opened.tab || space !== opened.space) setOpened({ space, tab: shown })
  }
  const movable = useRowItems(items, space)
  const tabs: TabEntry[] = rowEntries(sideEntries(arranged.right, panels, keys), shown, choices)
  // With one tab, the bar has nothing to pick (sidebar-nav.tsx); it shows as icons or a list, as Appearance says.
  const bar = useTabBarShown('right', tabs)
  const style = useNavStyle('right')
  return (
    <>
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
    </>
  )
}

/**
 * A sidebar tab's body: an extension's panel, headed by the tab's name. The right sidebar shows one (wide), and so does
 * the left when the user moved a tab there (panel-sides.ts). side: which, so Kothar hears where it shows (a dock panel
 * is a tab too, so it can show in the dock and a sidebar at once). Its content is contained apart from the asking for
 * it, so a panel that can't be drawn still hears its extension's next view, and draws again with it.
 */
export function PanelBody(props: SidebarProps & { tab: string; wide?: boolean; side?: 'left' | 'right' }) {
  const { chatId, chats, connected, send, tab: shown, side: place = 'right' } = props
  const chat = chats.find((c) => c.id === chatId)
  const extensionUi = props.extensionUi?.chatId === chatId ? props.extensionUi : undefined
  // A popup panel opens over the chat instead (extension-popups.tsx), and a header button sits in the chat's header.
  const extensionTabs: ExtensionTab[] = chat ? (extensionUi?.panels ?? []).filter((p) => p.placement !== 'popup' && p.placement !== 'header' && p.tab !== false) : []
  const extensionTab = extensionTabs.find((p) => extensionTabId(p.extension, p.id) === shown)
  const panelView = extensionTab && props.panelViews?.[panelKey(chatId, extensionTab.extension, extensionTab.id)]
  // By the tab's names, not the tab object, which is new on every render.
  const tabExtension = extensionTab?.extension
  const tabPanel = extensionTab?.id
  useEffect(() => {
    if (!connected || !tabExtension || !tabPanel) return
    send({ type: 'extension.panel.get', chatId, extension: tabExtension, panel: tabPanel, place })
    // Closed, or showing another: Kothar no longer draws it again as it changes (a lost connection says so itself).
    return () => send({ type: 'extension.panel.close', chatId, extension: tabExtension, panel: tabPanel, place })
  }, [chatId, connected, tabExtension, tabPanel, place, send])
  if (!extensionTab) return null
  return (
    <Contained text="This panel couldn't be shown." from={[chatId, extensionTab, panelView]}>
      <TabPanel {...props} place={place} tab={extensionTab} panelView={panelView} stale={panelView?.stale || extensionUi?.stale} />
    </Contained>
  )
}

type TabPanelProps = Pick<SidebarProps, 'chatId' | 'connected' | 'send' | 'hide' | 'extensions'> & {
  tab: ExtensionTab
  panelView?: NonNullable<State['panelViews']>[string]
  stale?: boolean
  place: 'left' | 'right'
  wide?: boolean
}

function TabPanel({ chatId, connected, send, hide, extensions, tab: extensionTab, panelView, stale, place, wide }: TabPanelProps) {
  const panelTitle = extensionTab.title
  const tabView = useMemo(() => withoutTabHeading(panelView?.view, panelTitle), [panelView?.view, panelTitle])
  // The same object until the view changes, so one that can't be drawn isn't tried again at every draw (contained.tsx).
  const header = useMemo((): ExtensionView | undefined => (tabView?.type === 'stack' && tabView.header?.length ? { type: 'row', children: tabView.header } : undefined), [tabView])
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
  const act = (action: ExtensionAction) =>
    send({ type: 'extension.panel.action', chatId, extension: extensionTab.extension, panel: extensionTab.id, action })
  const set = (key: string, value: string | number | boolean) => send({ type: 'extension.space.set', chatId, extension: extensionTab.extension, key, value })
  // Its one-off update, offered at the top of the tab (upgrade-notice.tsx), then its new version (tab-update.tsx): one
  // notice at a time. The second is contained apart, so one that can't be drawn leaves the tab as it is.
  const owner = extensions?.find((e) => e.id === extensionTab.extension)
  const market = use(MarketContext)
  const updates = !!market && !!owner?.community && owner.community.source !== 'local'
  const TabUpdate = tabUpdate.use(updates)?.TabUpdate
  return (
    <div ref={closeOnJump} className={FILL_COLUMN}>
      {owner && (
        <TopBanners>
          <UpgradeNotice extension={owner} connected={connected} send={send} />
          {TabUpdate && updates && (
            <Contained text="Its update couldn't be shown." from={[owner.id, market]}>
              <TabUpdate key={owner.id} id={owner.id} connected={connected} send={send} />
            </Contained>
          )}
        </TopBanners>
      )}
      <div
        // Padded on the right too: a scrollbar gutter is no padding, as overlay scrollbars (macOS) take no room, so the
        // switches and buttons at a row's end would touch the edge and be cut by the overflow clip.
        className={`flex min-w-0 flex-1 scroll-inset flex-col gap-18 overflow-x-hidden overflow-y-auto py-12 pr-12 ${wide ? 'pl-20' : 'pl-12'}`}
        role="tabpanel"
        aria-label={panelTitle}
        {...whileStale(stale)}
      >
        {!opensWith(tabView, panelTitle) && (
          <PanelHeading
            title={panelTitle}
            actions={
              header && (
                <ExtensionViewer
                  extension={extensionTab.extension}
                  view={header}
                  name={panelTitle}
                  act={act}
                  set={set}
                  reveal={(path) => send({ type: 'reveal', path })}
                />
              )
            }
          />
        )}
        <ExtensionViewer
          extension={extensionTab.extension}
          view={tabView}
          error={panelView?.error}
          name={panelTitle}
          // Its showMessage reveals over the chat, and the sidebar then closes (closeOnJump).
          panel={{ chatId, id: extensionTab.id, place, send }}
        />
      </div>
    </div>
  )
}
