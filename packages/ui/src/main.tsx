// First, so preferences saved before the rename move to their new keys before any module reads them.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { MarketplaceLinkContext, SettingsLinkContext } from './extension-view.tsx'
import { dropToolFrameRequests, toolFrameReplied } from './chat/tool-frame-requests.ts'
import { findReplied } from './chat/find.tsx'
import { changesDiffed } from './chat/changes-line.tsx'
import { AnimatePresence, LazyMotion, m, MotionConfig, useReducedMotion, type FeatureBundle, type LazyFeatureBundle } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { Chat } from './chat.tsx'
import { ChatActions } from './chat/chat-actions.tsx'
import { useCore } from './connection.ts'
import { pruneDrafts } from './drafts.ts'
import { contextReplied, dropWaiting } from './context-saves.ts'
import { dropLocalChecks, localChecked } from './local-install.ts'
import { prunePending } from './pending-attachments.ts'
import { letGo } from './chat/use-attachments.ts'
import { Button, confirm, ConfirmDialog, MOTION, PanelToggle, setToastSink, motionTransition, SidePanel, Toasts, unsavedChanges } from './controls.tsx'
import type { SettingsPage } from './settings.tsx'
import { SettingsDialog } from './settings-dialog.tsx'
import { SETTINGS_PAGE_LIST as SETTINGS_PAGES } from './settings/page-list.ts'
import { aboutYouOf } from './context-parts.tsx'
import { searchSettings, settingPath, settingsIndex } from './settings/search.ts'
import { CommandPalette, type PaletteCommand } from './command-palette.tsx'
import { appCommands } from './app-commands.ts'
import { WorkFolderDialog } from './settings/work-folder-dialog.tsx'
import { MarketplaceDialog } from './marketplace-dialog.tsx'
import type { MarketKindFilter } from './market-shared.tsx'
import { slashSkillsOf, useProvideSlashSkills } from './chat/slash-skills.tsx'
import { extensionsSetUp, retireSetupKeys, setUpDone } from './setup-parts.tsx'
import { useSetupGate } from './setup-gate.ts'
import { ImportSetupDialog, introDue, SetupScreen } from './setup-views.tsx'
import { NoSpaceOpen } from './no-space-open.tsx'
import { ResizeHandle, usePanelWidths } from './panel-width.tsx'
import { ChatNav, NameDialog, SidebarFooter, type NameRequest } from './sidebar.tsx'
import { LeftSidebar } from './left-sidebar.tsx'
import type { Side } from './panel-sides.ts'
import { nthSpace, stepSpace } from './nav.ts'
import { collapsedGroups } from './collapsed-groups.ts'
import { revealLater, SearchPalette } from './search.tsx'
import { openIssue } from './report-issue.ts'
import { ExtensionPopup, usePanelShortcuts } from './extension-popups.tsx'
import { inboxEntries, openNotice, setWaiting, toggleInbox } from './inbox.ts'
import { waitingCardKeys } from './chat/waiting-card.ts'
import { goToReplyActions } from './chat/reply-actions.tsx'
import { InboxPopup } from './inbox-popup.tsx'
import { currentDock, currentPopup, extensionTabId, openDock, openPopup, panelOverDock, rightColumn, pruneSpaceTabs, selectDockChat, selectTabSpace, setSideOpener, spaceOf, showPanelTab, showsFor, useDock } from './panel-tab.ts'
import { useOpenDock } from './extension-dock.tsx'
import type { CommandInfo, PanelTab } from '@kothar/core/shared'
import { changesText, RestartButton } from './restart.tsx'
import { lastChat, visit } from './recent-chats.ts'
import { nameMarketplaceAction, panelShortcuts, runShortcut, useBindings, useShortcuts, type ShortcutHandlers } from './shortcuts.ts'
import { chooseAppearance, setInstalledThemes, startAppearance, useAppearance } from './themes.tsx'
import { startFonts } from './fonts.ts'
import { isLooking, useLooking, useMarkRead } from './unread.ts'
import { createNotifier, deliver } from './notifications.ts'
import { folderName, folderOf, initialState, lineOf, reduce, type Action, storedFlag } from './state.ts'
import { setAllowAllAsker } from './chat/allow-all-request.ts'
import { chooseProfile } from './chat/permission-chip.tsx'
import { Banner, EngineBanner, LostConnection, lostConnection, TopBanners } from './banners.tsx'
import { engineBlockOf, EngineBlockContext } from './engine-state.tsx'
import { dockedPanels, MIN_WINDOW_PX, useColumnPx } from './layout.ts'
import { fileLinksChecked } from './file-links.tsx'
import { receiveCopyChanges } from './folder-copies.tsx'
import { receiveCarryover, receiveImported, receiveSuggestions } from './setup-store.ts'
import { receiveToolCost } from './settings/tool-cost.tsx'
import { receiveNaming } from './chat/message-actions.tsx'
import { wantComposerFocus } from './composer-focus.ts'
import { followWindowFocus } from './window-focus.ts'
import { useSheetEscape } from './sheet.ts'
import { useUpdates, type UpdatesBridge } from './updates.ts'
import type { FullDiskAccessBridge } from './settings/full-disk-access.tsx'
import { UpdateNotice } from './update-notice.tsx'
import { GitModeNotice } from './git-mode-notice.tsx'
import { MovedOutNotice } from './moved-out-notice.tsx'
import { quietWhileClosed, sameChatsButDrafts, useQuiet } from './quiet.ts'
import { useOffline } from './online.ts'
import './styles.css'

followWindowFocus()
retireSetupKeys()

const SELECTED_KEY = 'kothar.selectedChat'
const CONTEXT_OPEN_KEY = 'kothar.contextOpen'
const NO_PANELS: PanelTab[] = []
const NO_COMMANDS: CommandInfo[] = []

// Dialogs that don't draw while they stay closed (quiet.ts): the window draws once a frame while a reply streams.
const Settings = quietWhileClosed(SettingsDialog, (p) => p.open)
const Setup = quietWhileClosed(SetupScreen, (p) => p.open)
const Marketplace = quietWhileClosed(MarketplaceDialog, (p) => p.open)
const Search = quietWhileClosed(SearchPalette, (p) => p.open)
const Commands = quietWhileClosed(CommandPalette, (p) => p.open)
const Naming = quietWhileClosed(NameDialog, (p) => !!p.request)
const ImportSetup = quietWhileClosed(ImportSetupDialog, (p) => p.open)
const WorkFolder = quietWhileClosed(WorkFolderDialog, (p) => p.open)

type SidebarProps = {
  hide?: () => void
  panels: PanelTab[]
  nav: Omit<ComponentProps<typeof ChatNav>, 'launchers'>
  settingsKeys: ComponentProps<typeof SidebarFooter>['settingsKeys']
  openSettings: (page?: SettingsPage) => void
  body: ComponentProps<typeof LeftSidebar>['body']
}

/**
 * The left sidebar, memoized: given chats that change only when more than a streaming reply's words do (quiet.ts),
 * it doesn't draw again for each frame of a reply.
 */
const Sidebar = memo(function Sidebar({ hide, panels, nav, settingsKeys, openSettings, body }: SidebarProps) {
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
const SIDEBAR_OPEN_KEY = 'kothar.sidebarOpen'
const HINT_DELAY_MS = 600

type Overlay = 'sidebar' | 'context' | null

const subscribeResize = (listener: () => void) => {
  addEventListener('resize', listener)
  return () => removeEventListener('resize', listener)
}

declare global {
  interface Window {
    kothar?: {
      pickFolder(title?: string): Promise<string | null>
      /** Several folders at once (Import projects); older desktop builds lack it. */
      pickFolders?(title?: string): Promise<string[]>
      pickFiles(title?: string): Promise<string[]>
      pathForFile(file: File): string
      /** The desktop menu's items run the same actions as their shortcuts. */
      onShortcut?(listener: (action: string) => void): () => void
      /** Shows the user's keys on the menu's items, as Electron accelerators by action id. */
      setMenuShortcuts?(accelerators: Record<string, string | null>, labels?: Record<string, string>): void
      onQuitting(listener: () => void): () => void
      forceQuit(): Promise<void>
      vibrancy: boolean
      setAppearance(appearance: { scheme: 'system' | 'light' | 'dark'; vibrancy: boolean; background: string }): void
      /** A system notification; clicking it brings the window to the front and calls onOpenChat with open. */
      notify?(notification: { title: string; body: string; open?: string }): void
      onOpenChat?(listener: (chatId: string) => void): () => void
      /** Brings the window to the front, even from another app (kothar space in a terminal). */
      focusWindow?(): void
      /** The number on the app's Dock icon; 0 clears it. */
      setBadge?(count: number): void
      /** Full Disk Access, only in the packaged Mac app (settings/full-disk-access.tsx). */
      fullDiskAccess?: FullDiskAccessBridge
      /** The updater, only in the packaged app (updates.ts). */
      updates?: UpdatesBridge
      /** The Mac's version, such as "15.5"; absent off macOS. */
      macosVersion?: string
    }
  }
}

function App() {
  const [state, dispatch] = useReducer(reduce, initialState, (s) => ({
    ...s,
    selectedId: localStorage.getItem(SELECTED_KEY) ?? '',
  }))
  // The chats for everything but the open chat's transcript: the same list while only a streaming reply's words change.
  const listed = useQuiet(state.chats, sameChatsButDrafts)
  // Notifications see each message with what the user saw before it (notifications.ts).
  const seenRef = useRef({ chats: state.chats, selectedId: state.selectedId })
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  seenRef.current = { chats: state.chats, selectedId: state.selectedId }
  const openRef = useRef((_chatId: string) => {})
  // oxlint-disable-next-line react/refs -- read when a notification is clicked, never during render
  const [notifier] = useState(() => createNotifier((shown) => deliver(shown, (chatId) => openRef.current(chatId))))
  const receive = useCallback(
    (action: Action) => {
      if (action.type !== 'connection' && action.type !== 'select' && action.type !== 'toast.dismiss' && action.type !== 'toast' && action.type !== 'chat.unload') {
        notifier.observe(action, { ...seenRef.current, looking: isLooking() })
      }
      if (action.type === 'files.checked') return fileLinksChecked(action)
      // A file link the user clicked, now shown by the extension that opens the chat's files: its popup opens.
      if (action.type === 'file.shown') {
        const { chats, selectedId } = seenRef.current
        if (showsFor(chats, selectedId, action.chatId)) openPopup(extensionTabId(action.extension, action.panel))
        return
      }
      if (action.type === 'context.reply') return contextReplied(action)
      if (action.type === 'market.localChecked') return localChecked(action)
      if (action.type === 'find.results') return findReplied(action)
      if (action.type === 'changes.diffed') return changesDiffed(action)
      if (action.type === 'toolFrame' || action.type === 'toolFrame.reply') return toolFrameReplied(action)
      if (action.type === 'connection' && !action.connected) {
        dropWaiting()
        dropLocalChecks()
        dropToolFrameRequests()
      }
      if (action.type === 'context.copyChanges') return receiveCopyChanges(action)
      if (action.type === 'projects.suggested') return receiveSuggestions(action)
      if (action.type === 'setup.imported') return receiveImported(action)
      if (action.type === 'carryover.parsed') return receiveCarryover(action)
      if (action.type === 'toolCost') return receiveToolCost(action)
      if (action.type === 'extension.message.naming') return receiveNaming(action)
      if (action.type === 'extension.panel.show') {
        const { chats, selectedId } = seenRef.current
        if (!showsFor(chats, selectedId, action.chatId)) return
        const id = extensionTabId(action.extension, action.panel)
        if (action.placement === 'dock') openDock(id, selectedId)
        else showPanelTab(id)
        return
      }
      // An extension's panel row clicked (host.openChat): its chat opens, scrolled to the entry, with the dock beside it.
      if (action.type === 'extension.chat.open') {
        if (!seenRef.current.chats.some((c) => c.id === action.chatId)) return
        if (action.panel !== undefined) openDock(extensionTabId(action.extension, action.panel), action.chatId)
        openRef.current(action.chatId)
        if (action.entry !== undefined) revealLater({ chatId: action.chatId, entry: action.entry })
        return
      }
      // kothar space in a terminal: the space opens and the window comes to the front, like code . does.
      if (action.type === 'chat.show') {
        openRef.current(action.chatId)
        if (window.kothar?.focusWindow) window.kothar.focusWindow()
        else window.focus()
        return
      }
      if (action.type === 'extension.panel.close') {
        const { chats, selectedId } = seenRef.current
        if (!showsFor(chats, selectedId, action.chatId)) return
        const id = extensionTabId(action.extension, action.panel)
        if (action.placement === 'popup' && currentPopup() === id) openPopup(null)
        if (action.placement === 'dock' && currentDock(selectedId).open === id) openDock(null, selectedId)
        return
      }
      dispatch(action)
    },
    [notifier],
  )
  const send = useCore(receive)
  const dismissToast = useCallback((id: number) => dispatch({ type: 'toast.dismiss', id }), [])
  // What a toast's "Allow all…" opens (allow-all-request.ts): the shield's confirm for that chat as it is now.
  const allowAllRef = useRef({ chats: state.chats, workFolder: state.workFolder, send })
  // oxlint-disable-next-line react/refs -- the latest values, read when the toast's button is pressed, never during render
  allowAllRef.current = { chats: state.chats, workFolder: state.workFolder, send }
  useEffect(() => {
    setToastSink((toast) => dispatch({ type: 'toast', toast }))
    setAllowAllAsker((chatId) => {
      const { chats, workFolder, send } = allowAllRef.current
      const chat = chats.find((c) => c.id === chatId)
      if (chat) chooseProfile('allow-all', { chat, above: lineOf(chats, chat).slice(1), workFolder, send })
    })
    return () => {
      setToastSink()
      setAllowAllAsker()
    }
  }, [])
  const notify = useCallback((message: string) => dispatch({ type: 'error', message }), [])
  // The chat view lets go of the part of a long chat far from where it's scrolled (state.ts unloaded).
  const unload = useCallback((chatId: string, from: number, to: number) => dispatch({ type: 'chat.unload', chatId, from, to }), [])

  useEffect(() => localStorage.setItem(SELECTED_KEY, state.selectedId), [state.selectedId])
  useEffect(() => {
    if (!state.loaded) return
    pruneDrafts(listed.map((c) => c.id))
    pruneSpaceTabs(listed.filter((c) => c.parentId === undefined).map((c) => c.id))
    letGo(prunePending(listed.map((c) => c.id)), true)
  }, [state.loaded, listed])
  const [nameRequest, setNameRequest] = useState<NameRequest | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('general')
  const [changingWorkFolder, setChangingWorkFolder] = useState(false)
  const [workPath, setWorkPath] = useState(state.workFolder.path)
  if (state.workFolder.path !== workPath) {
    setWorkPath(state.workFolder.path)
    setChangingWorkFolder(false)
  }
  useEffect(() => state.themes && setInstalledThemes(state.themes), [state.themes])
  const firstRun = state.loaded && !state.workFolder.path
  // First run takes the default work folder without asking (Settings → General changes it). Only if the core refuses
  // it does the dialog open, so the user isn't stuck.
  const [defaultRefused, setDefaultRefused] = useState(false)
  const [triedDefaultAfter, setTriedDefaultAfter] = useState<number>()
  // Each time the app opens, the setup screen opens on its intro: it goes on to setup if setup isn't done, or else into
  // the workspace. The intro plays once per window session, so a reload doesn't play it again; but a reload while
  // setup isn't done still opens setup, on Pick your AI (setup-gate.ts).
  const setupGate = useSetupGate({ loaded: state.loaded, engines: state.engines, accounts: state.accounts, chats: listed, setup: state.workFolder.setup })
  const { open: setupScreen, setOpen: setSetupScreen } = setupGate
  if (firstRun && state.connected && triedDefaultAfter === undefined) setTriedDefaultAfter(state.toasts.at(-1)?.id ?? 0)
  useEffect(() => {
    if (triedDefaultAfter !== undefined) send({ type: 'workFolder.set', path: state.workFolder.defaultPath })
    // Once per window: a refusal opens the dialog instead of trying again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triedDefaultAfter])
  if (firstRun && !defaultRefused && triedDefaultAfter !== undefined && state.toasts.some((t) => t.id > triedDefaultAfter && t.kind === 'error'))
    setDefaultRefused(true)
  const openSettings = useCallback((page?: SettingsPage) => {
    if (page) setSettingsPage(page)
    setSettingsOpen(true)
  }, [])
  // A kothar:settings/<page>#<anchor> link in an extension's view: the page, then its anchor shown once it's drawn
  // (opening the page's Advanced if it's in there).
  const openSettingsLink = useCallback(
    (page: string, anchor?: string) => {
      openSettings((anchor ? `${page}#${anchor}` : page) as SettingsPage)
    },
    [openSettings],
  )
  const [contextOpen, setContextOpen] = useState(() => storedFlag(localStorage.getItem(CONTEXT_OPEN_KEY), false))
  useEffect(() => localStorage.setItem(CONTEXT_OPEN_KEY, String(contextOpen)), [contextOpen])
  const [sidebarOpen, setSidebarOpen] = useState(() => storedFlag(localStorage.getItem(SIDEBAR_OPEN_KEY), true))
  useEffect(() => localStorage.setItem(SIDEBAR_OPEN_KEY, String(sidebarOpen)), [sidebarOpen])
  const widths = usePanelWidths()
  const docked = useSyncExternalStore(subscribeResize, () => dockedPanels(innerWidth, widths))
  const [overlay, setOverlay] = useState<Overlay>(null)
  const [dockedBefore, setDockedBefore] = useState(docked)
  if (docked !== dockedBefore) {
    setDockedBefore(docked)
    setOverlay(null)
  }
  const sidebarDocks = docked !== 'none'
  const contextDocks = docked === 'both'
  const sidebarShown = sidebarDocks ? sidebarOpen : overlay === 'sidebar'
  const flipOverlay = (panel: Overlay) => setOverlay((open) => (open === panel ? null : panel))
  const toggleSidebar = useCallback(
    () => (sidebarDocks ? setSidebarOpen((open) => !open) : flipOverlay('sidebar')),
    [sidebarDocks],
  )
  // The open chat's dock panel, beside the chat. Only one right-hand column shows at a time: while a dock is open, the
  // right sidebar hides (contextOpen is left as it was, and its width is its own, so closing the dock brings it back
  // as the user left it), and toggling the sidebar swaps the two. In a window too narrow to dock the sidebar, it opens
  // over everything instead, as before.
  const selectedId = state.selectedId
  useLayoutEffect(() => selectDockChat(selectedId), [selectedId])
  // Tabs chosen from outside a sidebar (a shortcut, a note in the chat) are this space's. Read only when one is chosen,
  // so it's set while drawing, never as an effect.
  selectTabSpace(selectedId ? spaceOf(listed, selectedId) : undefined)
  const openPanels = (state.extensionUi?.chatId === selectedId && state.extensionUi.panels) || NO_PANELS
  const hasDock = useOpenDock(openPanels, selectedId) !== undefined
  const panelInFront = useDock(selectedId).panel
  const swaps = contextDocks && hasDock
  const contextShown = contextDocks ? rightColumn(contextOpen, { open: hasDock, panel: panelInFront }).sidebar : overlay === 'context'
  const toggleContext = useCallback(() => {
    if (!contextDocks) return flipOverlay('context')
    if (hasDock) return panelOverDock(!currentDock(selectedId).panel, selectedId)
    setContextOpen((open) => !open)
  }, [contextDocks, hasDock, selectedId])
  const closeOverlay = useCallback(() => setOverlay(null), [])
  useSheetEscape(!!overlay, closeOverlay)
  const columnPx = useColumnPx()
  const selected = state.chats.find((c) => c.id === state.selectedId)
  const looking = useLooking()
  useMarkRead(selected, looking && state.connected, send)
  const select = useCallback((chatId: string) => {
    dispatch({ type: 'select', chatId })
    wantComposerFocus(chatId)
    setOverlay((open) => (open === 'sidebar' ? null : open))
  }, [])
  // A notification clicked: its chat opens, if it's still there.
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  openRef.current = (target) =>
    openNotice(target, (chatId) => {
      if (seenRef.current.chats.some((c) => c.id === chatId)) select(chatId)
    })
  useEffect(() => window.kothar?.onOpenChat?.((chatId) => openRef.current(chatId)), [])
  const engine = state.engines.find((e) => e.id === selected?.engine)
  const accounts = state.accounts.find((a) => a.engine === selected?.engine)
  const activeAccount = accounts?.accounts.find((a) => a.id === accounts.active)
  const signedIn = activeAccount?.signedIn ?? engine?.signedIn
  // Whether an engine can take a message, for the message box (EngineBlockContext); the same test as the banner's.
  const engineBlock = useCallback((id: string | undefined) => engineBlockOf(state.engines, state.accounts, id), [state.engines, state.accounts])

  const connected = state.connected
  const { catalog, themes, installed, marketFailures, marketViews, extensions, localInstall, communityExtensions, marketplace: marketplaceOn } = state
  const market = useMemo(
    () => ({ catalog, themes, installed, marketFailures, marketViews, extensions, localInstall, communityExtensions }),
    [catalog, themes, installed, marketFailures, marketViews, extensions, localInstall, communityExtensions],
  )
  // Home's first welcome suggests a few community extensions, while the Marketplace is on.
  const homeMarket = useMemo(() => ({ communityExtensions, marketFailures }), [communityExtensions, marketFailures])
  // Setup's Pick your AI has the same switch and suggestions; offline, the ones not installed can't be turned on.
  const offline = useOffline(state.connectivity).offline
  const setupExtensions = useMemo(
    () => (marketplaceOn ? { extensions, communityExtensions, marketFailures, offline } : undefined),
    [marketplaceOn, extensions, communityExtensions, marketFailures, offline],
  )
  // What a restart would stop.
  const running = state.chats.filter((c) => c.status !== 'idle').length
  const newChatFromFolder = useCallback(async () => {
    if (!connected || !window.kothar) return
    const picked = await window.kothar.pickFolder()
    if (picked) send({ type: 'chat.create', name: folderName(picked), folders: [picked] })
  }, [connected, send])
  const [searching, setSearching] = useState(false)
  // The command palette (⌘P); only one of it and search is open at a time.
  const [commanding, setCommanding] = useState(false)
  // The Marketplace. Its Skills and MCP servers tabs (built-in extensions) open whatever its switch says; off, the window is
  // Skills and MCP servers, with what's built in and what the user added, and the rest (the catalog, extensions, themes) waits
  // for the switch, which Settings' Browse buttons show instead.
  const [marketplace, setMarketplace] = useState(false)
  // Opened from Settings, the Marketplace takes its place, and closing it hands focus to the message box.
  const fromSettings = useRef(false)
  // The category the Marketplace opens on: Skills from the / picker's Browse skills…, else the one picked last.
  const [marketKind, setMarketKind] = useState<MarketKindFilter>()
  const openMarketplace = useCallback(
    async (kind?: 'tool' | 'skill') => {
      if (!marketplaceOn && !kind) return openSettings('marketplace#section-marketplace')
      const ask = settingsOpen && unsavedChanges()
      if (ask && !(await confirm({ text: ask, body: 'Settings closes and what you typed is lost.', ok: 'Discard', danger: true }))) return
      setMarketKind(kind)
      fromSettings.current = settingsOpen
      setSettingsOpen(false)
      setMarketplace(true)
    },
    [marketplaceOn, openSettings, settingsOpen],
  )
  const browseSkills = useCallback(() => void openMarketplace('skill'), [openMarketplace])
  // ⌘⇧X, the menu and the palettes: the Marketplace, or with its switch off Skills and tools, named to match.
  const openSkillsAndTools = useCallback(() => void openMarketplace(marketplaceOn ? undefined : 'skill'), [marketplaceOn, openMarketplace])
  useEffect(() => nameMarketplaceAction(marketplaceOn), [marketplaceOn])
  useProvideSlashSkills(useMemo(() => ({ skills: slashSkillsOf(extensions), browse: browseSkills }), [extensions, browseSkills]))
  // From Settings: on an extension's tab (its page's Open Skills), else All.
  const openMarketplaceOn = useCallback(
    (kind?: unknown) => void openMarketplace(kind === 'tool' || kind === 'skill' ? kind : undefined),
    [openMarketplace],
  )
  const closeMarketplace = useCallback(() => {
    setMarketplace(false)
    setMarketKind(undefined)
    if (fromSettings.current) wantComposerFocus(state.selectedId)
    fromSettings.current = false
  }, [state.selectedId])
  // The setup screen, reopened from Settings → Engines or the palette's Setup: on Pick your AI, never the intro. A new
  // key mounts it fresh there; Settings closes so the screen can show (it gives way to Settings).
  const [setupAgain, setSetupAgain] = useState(0)
  const openSetup = useCallback(() => {
    setSettingsOpen(false)
    setSetupAgain((n) => n + 1)
    setSetupScreen(true)
  }, [setSetupScreen])
  // Gone through to the end, the next launch goes from the intro straight into the app; skipped, setup comes back.
  // Leaving it (the intro handing off, or setup done or skipped), the open chat's message box takes the cursor, so the
  // first thing typed lands there rather than nowhere.
  const closeSetupScreen = useCallback((done: boolean) => {
    setSetupScreen(false)
    if (done) send({ type: 'setup.note', what: 'done' })
    if (seenRef.current.selectedId) wantComposerFocus(seenRef.current.selectedId)
  }, [send, setSetupScreen])
  // The chats there were, so a space that's just been made opens as if picked: its message box takes focus. The first
  // list (a window opening straight into the workspace, such as a reload) asks for the open chat's box too; behind the
  // intro or setup the ask lapses, and closing them asks again (closeSetupScreen).
  const knownChats = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!state.loaded) return
    const known = knownChats.current
    knownChats.current = new Set(listed.map((c) => c.id))
    if (!known && state.selectedId) wantComposerFocus(state.selectedId)
    if (!known || !state.selectedId || known.has(state.selectedId)) return
    select(state.selectedId)
  }, [state.loaded, listed, state.selectedId, select])
  const newSpace = useCallback(() => setNameRequest({ kind: 'new' }), [])
  // Import from your setup: projects, MCP servers, skills and instructions from other agent apps (import-projects.tsx).
  const [importing, setImporting] = useState(false)
  // Called from click handlers too, so it takes no argument.
  const importProjects = useCallback(() => setImporting(true), [])
  const goTo = (chatId: string | undefined) => chatId && select(chatId)
  // The chats opened, newest first, for Last chat (Ctrl+Tab).
  const recentRef = useRef<string[]>([])
  useEffect(() => {
    recentRef.current = visit(recentRef.current, state.selectedId)
  }, [state.selectedId])
  const navGroups = () => ({ groups: state.groups, collapsed: collapsedGroups() })
  // The open chat's extension panels: popups, their keys and left-sidebar launchers.
  const panels = (selected && state.extensionUi?.chatId === selected.id && state.extensionUi.panels) || NO_PANELS
  const showContext = useCallback(() => {
    if (!contextDocks) setOverlay('context')
    else if (swaps) panelOverDock(true, selectedId)
    else setContextOpen(true)
  }, [contextDocks, swaps, selectedId])
  // A tab the user moved to the left sidebar shows there, so that sidebar opens instead.
  const showTab = useCallback(
    (side: Side) => {
      if (side === 'right') return showContext()
      if (sidebarDocks) setSidebarOpen(true)
      else setOverlay('sidebar')
    },
    [showContext, sidebarDocks],
  )
  // How a side panel is opened from outside React (side-opener), always this render's.
  setSideOpener(showTab)
  const panelKeys = usePanelShortcuts(panels, showTab)
  const shortcuts: ShortcutHandlers = {
    previousSpace: () => goTo(stepSpace(state.chats, state.selectedId, -1, navGroups())),
    nextSpace: () => goTo(stepSpace(state.chats, state.selectedId, 1, navGroups())),
    lastChat: () => goTo(lastChat(recentRef.current, state.chats, state.selectedId)),
    ...Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`jump${i + 1}`, () => goTo(nthSpace(state.chats, i + 1, navGroups()))]),
    ),
    newSpace: () => connected && newSpace(),
    settings: () => openSettings(),
    shortcuts: () => openSettings('shortcuts'),
    search: () => {
      setCommanding(false)
      setSearching((open) => !open)
    },
    commandPalette: () => {
      setSearching(false)
      setCommanding((open) => !open)
    },
    marketplace: () => (marketplace ? closeMarketplace() : openSkillsAndTools()),
    reportBug: () => void openIssue('bug', selected, state.engines),
    requestFeature: () => void openIssue('feature', selected, state.engines),
    ...panelShortcuts({ covered: settingsOpen || marketplace, chatOpen: !!selected, toggleSidebar, toggleContext }),
    ...(window.kothar && { newSpaceFromFolder: () => void newChatFromFolder() }),
    ...(!settingsOpen && !marketplace && panelKeys),
    ...(!settingsOpen && !marketplace && { inbox: toggleInbox }),
    ...waitingCardKeys(settingsOpen || marketplace, state.chats),
    ...(!settingsOpen && !marketplace && { replyActions: goToReplyActions }),
  }
  useShortcuts(shortcuts)
  const keys = useBindings()
  const waiting = useMemo(() => inboxEntries(listed).length, [listed])
  useEffect(() => {
    setWaiting(waiting)
    window.kothar?.setBadge?.(waiting)
  }, [waiting])
  const [quitting, setQuitting] = useState(false)
  useEffect(() => window.kothar?.onQuitting(() => setQuitting(true)), [])
  const updates = useUpdates()
  const reduceMotion = useReducedMotion()
  const { scheme } = useAppearance()
  // Built only while the palette is open: it reads the open chat's panels and commands as they are then.
  const paletteCommands = commanding
    ? appCommands({
        chatId: selected?.id,
        panels,
        commands: (selected && state.extensionUi?.chatId === selected.id && state.extensionUi.commands) || [],
        extensions: state.extensions,
        connected,
        send,
        scheme,
        setScheme: (to) => chooseAppearance({ scheme: to }),
        settingsPages: SETTINGS_PAGES,
        openSettings: (page) => openSettings(page as SettingsPage | undefined),
        toggleSidebar,
        toggleContext,
        ...(connected && { newSpace, importProjects }),
        ...(window.kothar && connected && { newSpaceFromFolder: () => void newChatFromFolder() }),
        search: () => setSearching(true),
        findInChat: () => runShortcut('findInChat'),
        inbox: toggleInbox,
        openMarketplace: openSkillsAndTools,
        marketplaceOn,
        openSkills: () => void openMarketplace('skill'),
        openTools: () => void openMarketplace('tool'),
        setup: openSetup,
        reportBug: () => void openIssue('bug', selected, state.engines),
        requestFeature: () => void openIssue('feature', selected, state.engines),
      })
    : []
  // Settings found for what's typed in the palette, as Settings' own search finds them; each opens its page there.
  const findSettings = (query: string): PaletteCommand[] => {
    const { engines, extensions, corePrompts, workFolder, engineTools, accounts, chats } = state
    const index = settingsIndex({ engines, extensions, corePrompts, communityExtensions, workFolder, engineTools, setUp: setUpDone(engines, accounts, chats, workFolder.setup) })
    const titleOf = (page: string) =>
      SETTINGS_PAGES.find((p) => p.id === page)?.title ??
      (page.startsWith('extension:') ? (extensions.find((e) => `extension:${e.id}` === page)?.name ?? page) : page)
    return searchSettings(index, query, titleOf).map((entry) => ({
      id: `setting:${entry.anchor}`,
      label: entry.label,
      group: 'Settings',
      detail: settingPath(entry, titleOf),
      run: () => openSettings(`${entry.page}#${entry.anchor}` as SettingsPage),
    }))
  }

  return (
    <SettingsLinkContext.Provider value={openSettingsLink}>
      <MarketplaceLinkContext.Provider value={openMarketplaceOn}>
      <EngineBlockContext.Provider value={engineBlock}>
      <MotionConfig reducedMotion="user" transition={motionTransition(reduceMotion)}>
        <div
          className="relative isolate flex h-full"
          style={{ minWidth: MIN_WINDOW_PX.width }}
        >
          <AnimatePresence>
            {overlay && (
              <m.div
                key="backdrop"
                className="absolute inset-0 z-10 bg-backdrop"
                data-sheet-keep
                {...MOTION.fade}
                onClick={closeOverlay}
              />
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {sidebarShown && (
              <SidePanel key="sidebar" side="left" overlay={!sidebarDocks}>
                <aside className="relative flex shrink-0 flex-col border-r bg-panel" style={{ width: widths.sidebar }} data-hairline="right">
                  <Sidebar
                    hide={sidebarDocks ? undefined : closeOverlay}
                    panels={panels}
                    nav={{
                      chats: listed,
                      selectedId: state.selectedId,
                      looking,
                      connected,
                      send,
                      select,
                      askName: setNameRequest,
                      newSpaceKeys: keys.newSpace,
                      groups: state.groups,
                      engines: state.engines,
                    }}
                    settingsKeys={keys.settings}
                    openSettings={openSettings}
                    body={
                      selected && {
                        chatId: selected.id,
                        items: state.context?.chatId === selected.id ? state.context.items : undefined,
                        itemsStale: state.context?.stale,
                        chats: listed,
                        workFolder: state.workFolder,
                        readOnly: selected.archived,
                        connected,
                        send,
                        hide: sidebarDocks ? undefined : closeOverlay,
                        extensionUi: state.extensionUi,
                        extensions: state.extensions,
                        panelViews: state.panelViews,
                        terminalErrors: state.terminalErrors,
                        pickers: window.kothar,
                      }
                    }
                  />
                  {/* Last, as it sits on the sidebar's right edge: Tab goes through the sidebar's rows, then the handle,
                      then the chat's header. */}
                  <ResizeHandle panel="sidebar" />
                </aside>
              </SidePanel>
            )}
          </AnimatePresence>
          <div className="flex min-w-0 flex-1 flex-col">
            {/* One banner at a time, most urgent first (TopBanners): two stacked pushed the chat down 66 px. The next
                one shows once the one above it is dealt with. */}
            <TopBanners>
              {state.rejected && (
                <Banner tone="error" urgent>
                  The core rejected this window. Open the link the core printed; it carries the token.
                </Banner>
              )}
              {quitting && (
                <Banner
                  tone="warning"
                  action={
                    <Button variant="danger" size="small" onClick={() => void window.kothar?.forceQuit()}>
                      Force quit
                    </Button>
                  }
                >
                  Stopping engines…
                </Banner>
              )}
              {engine?.enabled && (!engine.installed || !signedIn) && (
                <EngineBanner engine={engine} accounts={accounts} account={activeAccount} connected={connected} send={send} openEngines={() => openSettings('engines')} />
              )}
              {state.connected && !quitting && state.restart.changes.length > 0 && (
                <Banner
                  tone="warning"
                  action={<RestartButton restart={state.restart} running={running} connected={connected} send={send} />}
                >
                  Restart Kothar to apply community extension changes: {changesText(state.restart.changes)}.
                </Banner>
              )}
              {!quitting && (
                <MovedOutNotice
                  shape="banner"
                  covered={settingsOpen}
                  workFolder={state.workFolder}
                  extensions={state.extensions}
                  marketFailures={state.marketFailures}
                  communityExtensions={communityExtensions}
                  restart={state.restart}
                  running={running}
                  connected={connected}
                  send={send}
                />
              )}
              {!quitting && <GitModeNotice workFolder={state.workFolder} send={send} openSettings={openSettingsLink} />}
              {!quitting && <UpdateNotice info={updates} running={running} />}
            </TopBanners>
            {/* Last before the header, which it floats just under: it never moves the chat. */}
            <LostConnection show={lostConnection(state, quitting)} />
            <Settings
              engines={state.engines}
              accounts={state.accounts}
              extensions={state.extensions}
              modelLists={state.modelLists}
              memory={state.memory}
              aboutYou={state.aboutYou ?? aboutYouOf(state.context?.items) ?? Object.values(state.contexts).map(aboutYouOf).find(Boolean)}
              linked={(state.context?.items ?? Object.values(state.contexts)[0] ?? []).filter((item) => item.linked)}
              workers={state.workers}
              engineTools={state.engineTools}
              corePrompts={state.corePrompts}
              workFolder={state.workFolder}
              chooseWorkFolder={() => setChangingWorkFolder(true)}
              openSetup={openSetup}
              market={market}
              communityExtensions={communityExtensions}
              marketplace={marketplaceOn}
              restart={state.restart}
              running={running}
              chats={listed}
              openMarketplace={openMarketplaceOn}
              pickFolder={window.kothar?.pickFolder}
              connected={connected}
              send={send}
              page={settingsPage}
              openPage={setSettingsPage}
              open={settingsOpen}
              close={() => setSettingsOpen(false)}
            />
            {selected ? (
              <Chat
                key={selected.id}
                unload={unload}
                chat={selected}
                chats={listed}
                folder={folderOf(state.chats, selected)}
                workFolder={state.workFolder}
                engines={state.engines}
                accounts={accounts}
                connected={state.connected}
                connectivity={state.connectivity}
                send={send}
                openSettings={openSettings}
                sidebarOpen={sidebarShown}
                toggleSidebar={toggleSidebar}
                contextOpen={contextShown}
                contextOverlay={!contextDocks}
                toggleContext={toggleContext}
                columnPx={columnPx}
                notify={notify}
                contextItems={state.context?.chatId === selected.id ? state.context.items : undefined}
                contextStale={state.context?.stale}
                extensionUi={state.extensionUi}
                extensions={state.extensions}
                panelViews={state.panelViews}
                detailViews={state.detailViews}
                terminalErrors={state.terminalErrors}
                modelLists={state.modelLists}
                // Not again on Home for someone who turned community extensions on, or installed one, in setup.
                market={marketplaceOn && !extensionsSetUp(state.workFolder.setup) ? homeMarket : undefined}
                select={select}
              />
            ) : (
              <>
                <header className="flex h-44 shrink-0 items-center border-b px-12" data-hairline="bottom">
                  <PanelToggle side="left" label="Sidebar" noun="sidebar" open={sidebarShown} toggle={toggleSidebar} action="toggleSidebar" />
                </header>
                <NoSpaceOpen loaded={state.loaded} connected={connected} newSpace={newSpace} />
              </>
            )}
          </div>
          <Toasts toasts={state.toasts} dismiss={dismissToast} />
          {/* ⌘K in the open chat: its Actions under its name (chat/chat-actions.tsx). */}
          {selected && !settingsOpen && !marketplace && (
            <ChatActions chat={selected} chats={listed} groups={state.groups} connected={connected} send={send} commands={(state.extensionUi?.chatId === selected.id && state.extensionUi.commands) || NO_COMMANDS} />
          )}
          <Setup
            key={setupAgain}
            start={setupAgain ? 'ai' : setupGate.start}
            // Settings opened from it (to sign in, or add an agent) shows on its own, and the screen comes back after.
            // At launch it covers the window from the first frame, before the core answers, so the app never shows
            // under it first. It gives way only to Settings, or to the work-folder dialog if first run's default is refused.
            open={setupScreen && !(firstRun && defaultRefused) && !settingsOpen}
            instant={!state.loaded}
            close={closeSetupScreen}
            engines={state.engines}
            accounts={state.accounts}
            chats={listed}
            setup={state.workFolder.setup}
            connected={connected}
            send={send}
            openSettings={openSettingsLink}
            importProjects={importProjects}
            extensions={setupExtensions}
          />
          <Marketplace
            open={marketplace}
            startKind={marketKind}
            close={closeMarketplace}
            market={market}
            connected={connected}
            send={send}
            pickFolder={window.kothar?.pickFolder}
            restart={state.restart}
            running={running}
            catalogOn={marketplaceOn}
            showSwitch={() => {
              closeMarketplace()
              openSettings('marketplace#section-marketplace')
            }}
          />
          {selected && (
            <ExtensionPopup
              chatId={selected.id}
              panels={panels}
              panelViews={state.panelViews}
              connected={connected}
              send={send}
            />
          )}
          <InboxPopup chats={listed} selectedId={state.selectedId} connected={connected} send={send} select={select} />
          <Search
            open={searching}
            close={() => setSearching(false)}
            chats={listed}
            selectedId={state.selectedId}
            search={state.search}
            connected={connected}
            send={send}
            select={select}
            openMarketplace={openSkillsAndTools}
            marketplaceOn={marketplaceOn}
            openIssue={(kind) => void openIssue(kind, selected, state.engines)}
          />
          <Commands open={commanding} close={() => setCommanding(false)} commands={paletteCommands} searchSettings={findSettings} />
          <Naming
            request={nameRequest}
            chats={listed}
            toasts={state.toasts}
            pickFolder={window.kothar?.pickFolder}
            connected={connected}
            send={send}
            close={() => setNameRequest(null)}
            importProjects={() => {
              setNameRequest(null)
              importProjects()
            }}
          />
          <ImportSetup
            open={importing}
            close={() => setImporting(false)}
            openPermissions={() => {
              setImporting(false)
              openSettings('permissions')
            }}
            chats={listed}
            engines={state.engines}
            connected={connected}
            send={send}
            pickFolders={window.kothar?.pickFolders}
            openChat={select}
          />
          <WorkFolder
            open={(firstRun && defaultRefused) || changingWorkFolder}
            workFolder={state.workFolder}
            connected={connected}
            send={send}
            toasts={state.toasts}
            pickFolder={window.kothar?.pickFolder}
            close={firstRun ? undefined : () => setChangingWorkFolder(false)}
          />
          <ConfirmDialog />
        </div>
      </MotionConfig>
      </EngineBlockContext.Provider>
      </MarketplaceLinkContext.Provider>
    </SettingsLinkContext.Provider>
  )
}

startAppearance()
startFonts()
// LazyMotion sits out here, where nothing re-renders it: it hands its context a new object each time it renders, which
// makes every motion element in the app render again, memoized or not. Inside App that was every streamed chunk.
const root = createRoot(document.getElementById('root')!)
const draw = (features: FeatureBundle | LazyFeatureBundle) =>
  root.render(
    <Tooltip.Provider delayDuration={HINT_DELAY_MS}>
      <LazyMotion features={features} strict>
        <App />
      </LazyMotion>
    </Tooltip.Provider>,
  )
// Motion's animation engine is a file of its own (motion-features.ts), fetched now and handed to LazyMotion once it's
// in, so it's there from the first frame and nothing animates differently. A window that opens on the intro also waits
// for the setup screen's code (setup-views.tsx), so the intro is its first frame rather than a flash of the workspace.
// If either fails to load, the window still draws: Motion then fetches its engine itself.
const motionFeatures = () => import('./motion-features.ts').then(({ default: features }) => features)
Promise.all([motionFeatures(), introDue() ? SetupScreen.late.start() : undefined]).then(
  ([features]) => draw(features),
  () => draw(motionFeatures),
)
