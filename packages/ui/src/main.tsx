// First, so preferences saved before the rename move to their new keys before any module reads them.
import { Activity, createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { MarketplaceLinkContext, SettingsLinkContext } from './extension-links.ts'
import { dropToolFrameRequests, toolFrameReplied } from './chat/tool-frame-requests.ts'
import { findReplied } from './chat/find.tsx'
import { changesDiffed } from './chat/changes-line.tsx'
import { AnimatePresence, domAnimation, LazyMotion, m, MotionConfig, useReducedMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { Chat } from './chat.tsx'
import { ChatActions } from './chat/chat-actions.tsx'
import { comeBack } from './chat/come-back.ts'
import { macPickers, onServer, useCore } from './connection.ts'
import { isPhonePage } from './phone/page.ts'
import { holdIdleUntilApp } from './phone/idle-until-app.ts'
import { computerKey } from './computer-key.ts'
import { contextReplied, dropWaiting } from './context-saves.ts'
import { dropLocalChecks, localChecked } from './local-install.ts'
import { catalogAnswered, dropLookUps } from './market-lookup.ts'
import { installAnswered } from './market-sent.ts'
import { Button, confirm, ConfirmDialog, MOTION, PanelToggle, setToastSink, motionTransition, KeptSheet, Toasts, unsavedChanges } from './controls.tsx'
import type { SettingsPage } from './settings.tsx'
import type { ServersBridge } from './computers/types.ts'
import { SettingsDialog } from './settings-dialog.tsx'
import { SETTINGS_PAGE_LIST as SETTINGS_PAGES } from './settings/page-list.ts'
import { aboutYouOf } from './context-parts.tsx'
import type { PaletteCommand } from './command-palette.tsx'
import { CommandPalette, SearchPalette } from './palette-views.tsx'
import { useUnderIntro } from './intro-news.ts'
import { late, lateView } from './late.ts'
import { appCommands } from './app-commands.ts'
import { WorkFolderDialog } from './settings/work-folder-dialog.tsx'
import { MarketContext } from './market-context.ts'
import { MarketplaceDialog } from './marketplace-dialog.tsx'
import type { MarketKindFilter } from './market-shared.tsx'
import { slashSkillsOf, useProvideSlashSkills } from './chat/slash-skills.tsx'
import { extensionsSetUp, retireSetupKeys, setUpDone } from './setup-parts.tsx'
import { useSetupGate } from './setup-gate.ts'
import { ImportSetupDialog, SetupScreen } from './setup-views.tsx'
import { NoSpaceOpen } from './no-space-open.tsx'
import { closePeek, LeftPanel } from './edge-peek.tsx'
import { ResizeHandle, usePanelWidths } from './panel-width.tsx'
import type { NameRequest } from './sidebar.tsx'
import type { NameDialog, SpaceRefused } from './name-dialog.tsx'
import { Sidebar } from './app-sidebar.tsx'
import type { Side } from './panel-sides.ts'
import { nthSpace, stepSpace } from './nav.ts'
import { collapsedGroups } from './collapsed-groups.ts'
import { revealLater } from './reveal.ts'
import { openIssue } from './report-issue.ts'
import { ExtensionPopup, usePanelShortcuts } from './extension-popups.tsx'
import { askedHears } from './inbox-asked.ts'
import { INBOX_TARGET, inboxEntries, openNotice, setWaiting, useReplies } from './inbox.ts'
import { setInboxTo } from './inbox-to.ts'
import { focusInbox, inboxShown, openInbox, setInboxOpener, showInbox, useInboxShown } from './inbox-shown.ts'
import { PermissionViewContext, waitingCardKeys } from './chat/waiting-card.ts'
import { goToReplyActions } from './chat/reply-actions.tsx'
import { InboxNews, InboxView } from './inbox-view.tsx'
import { setupQuestion, setupUnseen } from './setup-notice.tsx'
import { currentDock, currentPopup, extensionTabId, openDock, openPopup, panelOverDock, rightColumn, selectDockChat, selectTabSpace, setSideOpener, spaceOf, showPanelTab, showsFor, useDock } from './panel-tab.ts'
import { useOpenDock } from './extension-dock.tsx'
import type { ClientMessage, CommandInfo, PanelTab } from '@kothar/core/shared'
import { RestartButton, restartText } from './restart.tsx'
import { lastChat, visit } from './recent-chats.ts'
import { nameMarketplaceAction, panelShortcuts, runShortcut, useBindings, useShortcuts, type ShortcutHandlers } from './shortcuts.ts'
import { chooseAppearance, setInstalledThemes, startAppearance, useAppearance } from './themes.tsx'
import { startFonts } from './fonts.ts'
import { isLooking, useLooking, useMarkRead } from './unread.ts'
import { createNotifier, deliver } from './notifications.ts'
import { failedForSignIn } from './chat/error-words.ts'
import { engineName, folderName, folderOf, initialState, lineOf, reduce, type Action, type State, storedFlag } from './state.ts'
import { setAllowAllAsker } from './chat/allow-all-request.ts'
import { chooseProfile } from './chat/permission-chip.tsx'
import { Banner, EngineBanner, LostConnection, lostConnection, TopBanners } from './banners.tsx'
import { engineBlockOf, EngineBlockContext, ModelPickerContext } from './engine-state.tsx'
import { BY_FINGER, dockedPanels, MIN_WINDOW_PX, subscribeResize, useColumnPx, usePhone } from './layout.ts'
import { fileLinksChecked } from './file-links.tsx'
import { receiveCopyChanges } from './folder-copies-store.ts'
import { receiveCarryover, receiveImported, receiveSuggestions } from './setup-store.ts'
import { receiveToolCost } from './settings/tool-cost-store.ts'
import { receiveNaming } from './chat/message-actions.tsx'
import { coveredByDialog, wantComposerFocus } from './composer-focus.ts'
import { followWindowFocus } from './window-focus.ts'
import { showScrollbarsOnScroll } from './scrollbars.ts'
import { useSheetEscape } from './sheet.ts'
import { useUpdates, type UpdatesBridge } from './updates.ts'
import type { FullDiskAccessBridge } from './settings/full-disk-access.tsx'
import { UpdateNotice } from './update-notice.tsx'
import { GitModeNotice } from './git-mode-notice.tsx'
import { MovedOutNotice } from './moved-out-late.tsx'
import { Contained } from './contained.tsx'
import { quietWhileClosed, sameChatsButDrafts, sameChatsForChrome, sameFields, useQuiet } from './quiet.ts'
import { useOffline } from './online.ts'
import './styles.css'
import './diff-tints.css'

followWindowFocus()
showScrollbarsOnScroll()
// The desktop window has no address bar for Tab to reach past the last control (tab-wrap.ts).
if (window.kothar) void import('./tab-wrap.ts').then((m) => m.wrapTabAtEnds())
retireSetupKeys()
// A server removed while the window showed it: forget what was kept for it once the desktop's list says it's gone.
if (localStorage.getItem('kothar.computers.removing')) void import('./computers/removing.ts').then((m) => m.settleAtLaunch())

const SELECTED_KEY = computerKey('kothar.selectedChat')
// What's unsent for chats that are gone, or missing for now.
const awayChats = () => import('./away-chats.ts')
const CONTEXT_OPEN_KEY = 'kothar.contextOpen'
const NO_PANELS: PanelTab[] = []
const NO_COMMANDS: CommandInfo[] = []
/** Settings about to close for something else: asks first when it holds text that isn't saved. */
async function mayLeaveSettings() {
  const ask = unsavedChanges()
  return !ask || confirm({ text: ask, body: 'Settings closes and what you typed is lost.', ok: 'Discard', danger: true })
}

// Dialogs that don't draw while they stay closed (quiet.ts): the window draws once a frame while a reply streams.
const Settings = quietWhileClosed(SettingsDialog, (p) => p.open)
const Setup = quietWhileClosed(SetupScreen, (p) => p.open)
const Marketplace = quietWhileClosed(MarketplaceDialog, (p) => p.open)
const Search = quietWhileClosed(SearchPalette, (p) => p.open)
const Commands = quietWhileClosed(CommandPalette, (p) => p.open)
// New space's dialog: out of launch code with Import's (import-projects.tsx), fetched once the window is idle.
const Naming = quietWhileClosed(
  lateView<ComponentProps<typeof NameDialog>>(() => import('./import-projects.tsx').then(({ NameDialog }) => NameDialog), { needed: (p) => !!p.request, idle: true }),
  (p) => !!p.request,
)
const ImportSetup = quietWhileClosed(ImportSetupDialog, (p) => p.open)
const WorkFolder = quietWhileClosed(WorkFolderDialog, (p) => p.open)
// ⌘K, drawn while closed for its shortcut: given the chat as the sidebar has it, it skips a streaming reply's frames.
const QuietChatActions = memo(ChatActions)
// Every setting, for the command palette's Settings results (settings/search-index.ts): out of launch code, fetched
// once the window is idle after launch, so it's almost always in before the palette opens; opened sooner, its Settings
// results join the list the moment it lands.
const settingsSearch = late(() => import('./settings/search-index.ts'), { idle: true })

const SIDEBAR_OPEN_KEY = 'kothar.sidebarOpen'
const HINT_DELAY_MS = 600

type Overlay = 'sidebar' | 'context' | null

declare global {
  interface Window {
    kothar?: {
      pickFolder(title?: string): Promise<string | null>
      /** The core's token for this window, from the shell, so it never sits in storage Chromium writes to disk. */
      coreToken?(): string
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
      setAppearance(appearance: { scheme: 'system' | 'light' | 'dark'; vibrancy: boolean; background: string; accents: { light: string; dark: string } }): void
      /** When the start page's ring began, for the page after it to carry on with; asked once (index.html). */
      ringStart?(): number | undefined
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
      /** Computers (computers/*): servers this Mac paired with. Only the desktop app has it. */
      servers?: ServersBridge
    }
  }
}

/** The window's state, kept outside React: the window and the open chat each subscribe to the part they draw. */
type StateStore = { get: () => State; subscribe: (listener: () => void) => () => void; dispatch: (action: Action) => void }

function stateStore(): StateStore {
  let state: State = { ...initialState, selectedId: localStorage.getItem(SELECTED_KEY) ?? '' }
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch: (action) => {
      const next = reduce(state, action)
      if (next === state) return
      state = next
      for (const listener of listeners) listener()
    },
  }
}

/**
 * A part of the store's state, drawn again when it changes. The redraw is asked for as an ordinary state update, as
 * useReducer's dispatch was, not by useSyncExternalStore's change callback: that one draws at once, inside the socket
 * message's own task, one message at a time, and the joined task ran past 50 ms (a long task) where React would have
 * drawn a little later, once for messages arriving together. useSyncExternalStore still reads the value as it draws.
 */
function useStore<T>(store: StateStore, select: (state: State) => T): T {
  const selectRef = useRef(select)
  // oxlint-disable-next-line react/refs -- the latest selector, for the store's listener after this draw
  selectRef.current = select
  // Set to the newly selected value: the same value as before asks for no draw.
  const [, setSeen] = useState<unknown>(undefined)
  const subscribe = useCallback(() => store.subscribe(() => setSeen(() => selectRef.current(store.get()))), [store])
  return useSyncExternalStore(subscribe, () => select(store.get()))
}

// The store itself, which never changes: a context whose value changed with every streamed word would make React walk
// the whole window, every row of a long chat included, to find the one transcript reading it.
const Store = createContext<StateStore | null>(null)

/** The open chat, drawn with its live messages; everything else it's given comes from the window's last draw. */
function OpenChat(props: ComponentProps<typeof Chat>) {
  const store = useContext(Store)!
  const id = props.chat.id
  const live = useStore(store, (state) => state.chats.find((c) => c.id === id))
  return <Chat {...props} chat={live ?? props.chat} />
}

/**
 * The window drawn from a quiet copy of its state. A reply streaming in changes its chat's messages about once a
 * frame; nothing outside the open chat's transcript draws them (quiet.ts), so the window gets the chats as the sidebar
 * has them and draws only when something else changes: a status, a name, a toast, a panel. The open chat subscribes to
 * its own messages (OpenChat), and callbacks read the latest state from the store.
 */
function Window() {
  const [store] = useState(stateStore)
  const state = useStore(store, (state) => state)
  // The chats for everything but the open chat's transcript: the same list while only a streaming reply's words change.
  const listed = useQuiet(state.chats, sameChatsButDrafts)
  // The chats for the window around it (the sidebar, the Inbox, ⌘K, banners, dialogs), which never draw messages: the
  // same list while a reply's thinking, text and tools come in, so a streaming reply doesn't redraw them.
  const chrome = useQuiet(listed, sameChatsForChrome)
  const quiet = useQuiet(chrome === state.chats ? state : { ...state, chats: chrome }, sameFields)
  return (
    <Store.Provider value={store}>
      <QuietApp state={quiet} dispatch={store.dispatch} latest={store.get} />
    </Store.Provider>
  )
}

type AppProps = { state: State; dispatch: (action: Action) => void; latest: () => State }

/** The message box in view asks for the cursor (composer-focus.ts): the Inbox's, or the open chat's. */
function askForCursor(selectedId: string) {
  const chatId = inboxShown() ? INBOX_TARGET : selectedId
  if (chatId) wantComposerFocus(chatId)
}

// Drawn again only when the quiet state changes; `dispatch` and `latest` never do.
// A phone narrower than the desktop's least window (360 px) fits the window, not past its edge.
const SHELL_MIN_WIDTH = `min(${MIN_WINDOW_PX.width}px, 100vw)`

const QuietApp = memo(function App({ state, dispatch, latest }: AppProps) {
  // state.chats are the quiet chats (Window): every field but messages, while a reply streams.
  const chrome = state.chats
  const openRef = useRef((_chatId: string) => {})
  // oxlint-disable-next-line react/refs -- read when a notification is clicked, never during render
  const [notifier] = useState(() => createNotifier((shown) => deliver(shown, (chatId) => openRef.current(chatId))))
  const [spaceRefused, setSpaceRefused] = useState<SpaceRefused>()
  const sendRef = useRef((_message: ClientMessage) => {})
  const receive = useCallback(
    (action: Action) => {
      if (action.type !== 'connection' && action.type !== 'select' && action.type !== 'toast.dismiss' && action.type !== 'toast' && action.type !== 'chat.unload' && action.type !== 'chat.skip') {
        // Notifications see each message with what the user saw before it (notifications.ts): the state last drawn,
        // messages and all.
        // Behind the Inbox the open chat is out of view, as every other one is.
        const { chats, selectedId } = latest()
        const inInbox = inboxShown()
        notifier.observe(action, { chats, selectedId: inInbox ? '' : selectedId, looking: isLooking(), inbox: inInbox && !coveredByDialog() })
      }
      // New space's folder was refused: its dialog says so, with no toast beside it.
      if (action.type === 'error' && action.request !== undefined) {
        making.current = false
        return setSpaceRefused({ request: action.request, message: action.message })
      }
      if (action.type === 'files.checked') return fileLinksChecked(action)
      // A file link the user clicked, now shown by the extension that opens the chat's files: its popup opens.
      if (action.type === 'file.shown') {
        const { chats, selectedId } = latest()
        if (showsFor(chats, selectedId, action.chatId)) openPopup(extensionTabId(action.extension, action.panel))
        return
      }
      if (action.type === 'context.reply') return contextReplied(action)
      if (action.type === 'market.localChecked') return localChecked(action)
      // Also the window's own lists, so these go on to the state.
      if (action.type === 'marketplace.catalog') catalogAnswered(action)
      if (action.type === 'market.installed' || action.type === 'market.installFailed') installAnswered(action)
      if (action.type === 'find.results') return findReplied(action)
      if (action.type === 'changes.diffed') return changesDiffed(action)
      if (action.type === 'toolFrame' || action.type === 'toolFrame.reply') return toolFrameReplied(action)
      if (action.type === 'connection' && !action.connected) {
        dropWaiting()
        dropLocalChecks()
        dropLookUps()
        dropToolFrameRequests()
      }
      if (action.type === 'context.copyChanges') return receiveCopyChanges(action)
      if (action.type === 'projects.suggested') return receiveSuggestions(action)
      if (action.type === 'setup.imported') return receiveImported(action)
      if (action.type === 'carryover.parsed') return receiveCarryover(action)
      if (action.type === 'toolCost') return receiveToolCost(action)
      if (action.type === 'extension.message.naming') return receiveNaming(action)
      if (action.type === 'extension.panel.show') {
        const { chats, selectedId } = latest()
        if (!showsFor(chats, selectedId, action.chatId)) return
        // An agent never takes the user off the Inbox; something they pressed in a popup over it brings the chat back.
        if (inboxShown() && !currentPopup()) return
        const id = extensionTabId(action.extension, action.panel)
        if (action.placement === 'dock') {
          showInbox(false)
          openDock(id, selectedId)
        } else showPanelTab(id)
        return
      }
      // An extension's panel row clicked (host.openChat): its chat opens, scrolled to the entry, with the dock beside it.
      if (action.type === 'extension.chat.open') {
        if (!latest().chats.some((c) => c.id === action.chatId)) return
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
        const { chats, selectedId } = latest()
        if (!showsFor(chats, selectedId, action.chatId)) return
        const id = extensionTabId(action.extension, action.panel)
        if (action.placement === 'popup' && currentPopup() === id) openPopup(null)
        if (action.placement === 'dock' && currentDock(selectedId).open === id) openDock(null, selectedId)
        return
      }
      if (action.type === 'chat.removed') void awayChats().then(({ heard }) => heard(action))
      if (action.type === 'chat.added' && !action.chat.parentId) {
        // A space the user made opens; one an agent made (its card may be answered in the Inbox) leaves them there.
        // One made for the Inbox's message box is what it writes to next, with the user still there.
        const theirs = making.current
        making.current = false
        if (theirs === 'inbox') {
          setInboxTo({ id: action.chat.id, name: action.chat.name })
          wantComposerFocus(INBOX_TARGET)
        }
        dispatch(inboxShown() && theirs !== true ? { ...action, behind: true } : action)
      } else dispatch(action)
      askedHears(action, () => latest().chats)
      if (action.type === 'chat.undone' || action.type === 'chat.refused') comeBack(action, sendRef.current)
    },
    [notifier, dispatch, latest],
  )
  const toCore = useCore(receive)
  // The user asked for a new space, so the next one to come is theirs.
  const making = useRef<boolean | 'inbox'>(false)
  const send = useCallback(
    (message: ClientMessage) => {
      if (message.type === 'chat.create') making.current = true
      toCore(message)
    },
    [toCore],
  )
  // oxlint-disable-next-line react/refs -- read when a message comes back, never during render
  sendRef.current = send
  const dismissToast = useCallback((id: number) => dispatch({ type: 'toast.dismiss', id }), [dispatch])
  // What a toast's "Allow all…" opens (allow-all-request.ts): the shield's confirm for that chat as it is now.
  const allowAllRef = useRef({ workFolder: state.workFolder, send })
  // oxlint-disable-next-line react/refs -- the latest values, read when the toast's button is pressed, never during render
  allowAllRef.current = { workFolder: state.workFolder, send }
  useEffect(() => {
    setToastSink((toast) => dispatch({ type: 'toast', toast }))
    setAllowAllAsker((chatId) => {
      const { workFolder, send } = allowAllRef.current
      const { chats } = latest()
      const chat = chats.find((c) => c.id === chatId)
      if (chat) chooseProfile('allow-all', { chat, above: lineOf(chats, chat).slice(1), workFolder, send })
    })
    return () => {
      setToastSink()
      setAllowAllAsker()
    }
  }, [dispatch, latest])
  const notify = useCallback((message: string) => dispatch({ type: 'error', message }), [dispatch])
  // The chat view lets go of the part of a long chat far from where it's scrolled (state.ts unloaded).
  const unload = useCallback((chatId: string, from: number, to: number) => dispatch({ type: 'chat.unload', chatId, from, to }), [dispatch])
  const skip = useCallback((chatId: string, after: number) => dispatch({ type: 'chat.skip', chatId, after }), [dispatch])

  useEffect(() => localStorage.setItem(SELECTED_KEY, state.selectedId), [state.selectedId])
  useEffect(() => {
    if (!state.loaded) return
    void awayChats().then(({ pruneUnsent }) => pruneUnsent(chrome))
  }, [state.loaded, chrome])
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
  const setupGate = useSetupGate({ loaded: state.loaded, engines: state.engines, accounts: state.accounts, chats: chrome, setup: state.workFolder.setup })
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
    setSettingsBack(false)
    setSettingsLanding(!!page)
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
  // On a phone the list fills the window over the chat: the list and the chat show one at a time (DESIGN.md → Touch).
  // Nothing docks there, a phone on its side included.
  const phone = usePhone()
  const docked = useSyncExternalStore(subscribeResize, () => (phone ? 'none' : dockedPanels(innerWidth, widths)))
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
  selectTabSpace(selectedId ? spaceOf(chrome, selectedId) : undefined)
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
  // The chat in view: none while the Inbox is in its place. What's about what the user is looking at goes by this one,
  // never by `selected`, which only says which chat to come back to and whose popups and launchers there are.
  const inInbox = useInboxShown()
  const viewed = inInbox ? undefined : selected
  const viewedId = viewed ? selectedId : ''
  const looking = useLooking()
  useMarkRead(viewed, looking && state.connected, send)
  const select = useCallback((chatId: string) => {
    showInbox(false)
    dispatch({ type: 'select', chatId })
    wantComposerFocus(chatId)
    setOverlay((open) => (open === 'sidebar' ? null : open))
    closePeek()
  }, [dispatch])
  // A notification clicked: its chat opens, if it's still there.
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  openRef.current = (target) =>
    openNotice(target, (chatId) => {
      if (latest().chats.some((c) => c.id === chatId)) select(chatId)
    })
  useEffect(() => window.kothar?.onOpenChat?.((chatId) => openRef.current(chatId)), [])
  const engine = state.engines.find((e) => e.id === viewed?.engine)
  const accounts = state.accounts.find((a) => a.engine === selected?.engine)
  const activeAccount = accounts?.accounts.find((a) => a.id === accounts.active)
  const signedIn = activeAccount?.signedIn ?? engine?.signedIn
  // Read from the chat's messages, which the quiet chats leave behind, and only while the banner may offer a sign-in.
  const signInBelow = useStore(useContext(Store)!, (now) => {
    const chat = signedIn === false ? now.chats.find((c) => c.id === selectedId) : undefined
    return !!chat && failedForSignIn(chat)
  })
  // What approval cards read to say why they ask: the quiet chats, unchanged while a reply streams, and Settings.
  const permissionView = useMemo(() => ({ chats: chrome, workFolder: state.workFolder }), [chrome, state.workFolder])
  // What the message box's model picker says beyond its models (ModelPickerContext).
  const replying = !!selected && selected.status !== 'idle'
  const modelPicker = useMemo(
    () => ({ off: state.engines.filter((e) => e.installed && !e.enabled).map(engineName), replying }),
    [state.engines, replying],
  )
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
    const desktop = macPickers()
    if (!connected || !desktop) return
    const picked = await desktop.pickFolder()
    if (picked) send({ type: 'chat.create', name: folderName(picked), folders: [picked] })
  }, [connected, send])
  const [searching, setSearching] = useState(false)
  // The command palette (⌘P); only one of it and search is open at a time.
  const [commanding, setCommanding] = useState(false)
  // The Marketplace. Its Skills and MCP servers tabs (built-in extensions) open whatever its switch says; off, the window is
  // Skills and MCP servers, with what's built in and what the user added, and the rest (the catalog, extensions, themes) waits
  // for the switch, which Settings' Browse buttons show instead.
  const [marketplace, setMarketplace] = useState(false)
  // Opened from Settings, the Marketplace takes its place, and closing it (Esc, ×) goes back to the same Settings page.
  const fromSettings = useRef(false)
  // Settings is back from the Marketplace it opened: its Add… button takes focus again, not the window; or the row
  // whose link opened it, by that link (a skill's row).
  const [settingsBack, setSettingsBack] = useState<boolean | string>(false)
  // Settings opened for a page (a link, the usage ring): focus goes into that page, not the dialog.
  const [settingsLanding, setSettingsLanding] = useState(false)
  // The category the Marketplace opens on: Skills from the / picker's Browse skills…, else the one picked last.
  const [marketKind, setMarketKind] = useState<MarketKindFilter>()
  // The entry it opens on, from a kothar:marketplace/skill/<id> link.
  const [marketId, setMarketId] = useState<string>()
  const backTo = useRef<string | undefined>(undefined)
  const openMarketplace = useCallback(
    async (kind?: 'tool' | 'skill', id?: string) => {
      if (!marketplaceOn && !kind) return openSettings('marketplace#section-marketplace')
      if (settingsOpen && !(await mayLeaveSettings())) return
      setMarketKind(kind)
      setMarketId(id)
      backTo.current = id && `kothar:marketplace/${kind}/${id}`
      fromSettings.current = settingsOpen
      setSettingsOpen(false)
      setSettingsBack(false)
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
    (kind?: unknown, id?: string) => void openMarketplace(kind === 'tool' || kind === 'skill' ? kind : undefined, id),
    [openMarketplace],
  )
  const closeMarketplace = useCallback(() => {
    setMarketplace(false)
    setMarketKind(undefined)
    setMarketId(undefined)
    if (fromSettings.current) {
      setSettingsBack(backTo.current ?? true)
      setSettingsOpen(true)
    }
    fromSettings.current = false
  }, [])
  // The Inbox in the main area, with nothing left over it. Already there, focus goes to its first row.
  const openInboxHere = async () => {
    if (settingsOpen && !(await mayLeaveSettings())) return
    setSettingsOpen(false)
    fromSettings.current = false
    closeMarketplace()
    setSearching(false)
    setCommanding(false)
    openPopup(null)
    setOverlay(null)
    closePeek()
    if (inboxShown()) focusInbox()
    else showInbox(true)
  }
  // How it's opened from outside React (inbox-shown.ts), always this render's.
  setInboxOpener(() => void openInboxHere())
  // To the chat behind it; with no space there at all, to the screen that says so.
  const leaveInbox = () => {
    const { selectedId, chats, groups } = latest()
    // None behind it, but one was made while the user was here: that one.
    const back = selectedId || nthSpace(chats, 1, { groups, collapsed: new Set() })
    if (back) select(back)
    else showInbox(false)
  }
  // The key goes there and back. Under a popup, the popup goes first.
  const toggleInbox = () => (inInbox && !currentPopup() ? leaveInbox() : openInbox())
  // The setup screen, reopened from Settings → Engines or the palette's Setup: on Pick your AI, never the intro. A new
  // key mounts it fresh there; Settings closes so the screen can show (it gives way to Settings).
  const [setupAgain, setSetupAgain] = useState(0)
  const openSetup = useCallback(() => {
    setSettingsOpen(false)
    setSetupAgain((n) => n + 1)
    setSetupScreen(true)
  }, [setSetupScreen])
  // Gone through to the end, the next launch goes from the intro straight into the app; skipped, setup comes back.
  // Leaving it (the intro handing off, or setup done or skipped), the message box in view takes the cursor, so the first
  // thing typed lands there rather than nowhere.
  const closeSetupScreen = useCallback((done: boolean) => {
    setSetupScreen(false)
    if (done) send({ type: 'setup.note', what: 'done' })
    askForCursor(latest().selectedId)
  }, [send, setSetupScreen, latest])
  // The chats there were, so a space that's just been made opens as if picked: its message box takes focus. The first
  // list (a window opening straight into the workspace, such as a reload) asks for the box in view too; behind the
  // intro or setup the ask lapses, and closing them asks again (closeSetupScreen).
  const knownChats = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!state.loaded) return
    const known = knownChats.current
    knownChats.current = new Set(chrome.map((c) => c.id))
    if (!known) askForCursor(state.selectedId)
    if (!known || !state.selectedId || known.has(state.selectedId)) return
    select(state.selectedId)
  }, [state.loaded, chrome, state.selectedId, select])
  const newSpace = useCallback(() => setNameRequest({ kind: 'new' }), [])
  const newSpaceForInbox = useCallback(() => setNameRequest({ kind: 'new', forInbox: true }), [])
  const makeForInbox = useCallback(
    (message: ClientMessage) => {
      send(message)
      making.current = 'inbox'
    },
    [send],
  )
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
  // What only the chat in view can run or show: with the Inbox there, a popup opens over it, and nothing beside a chat.
  const viewedPanels = inInbox ? panels.filter((p) => p.placement === 'popup') : panels
  const viewedCommands = (viewed && state.extensionUi?.chatId === viewed.id && state.extensionUi.commands) || NO_COMMANDS
  const showContext = useCallback(() => {
    if (!contextDocks) setOverlay('context')
    else if (swaps) panelOverDock(true, selectedId)
    else setContextOpen(true)
  }, [contextDocks, swaps, selectedId])
  // A tab the user moved to the left sidebar shows there, so that sidebar opens instead.
  const showTab = useCallback(
    (side: Side) => {
      // The right sidebar is the chat's own: it comes back with the chat.
      if (side === 'right') {
        showInbox(false)
        return showContext()
      }
      if (sidebarDocks) setSidebarOpen(true)
      else setOverlay('sidebar')
    },
    [showContext, sidebarDocks],
  )
  // How a side panel is opened from outside React (side-opener), always this render's.
  setSideOpener(showTab)
  const panelKeys = usePanelShortcuts(panels, showTab)
  const shortcuts: ShortcutHandlers = {
    previousSpace: () => goTo(stepSpace(state.chats, viewedId, -1, navGroups())),
    nextSpace: () => goTo(stepSpace(state.chats, viewedId, 1, navGroups())),
    lastChat: () => goTo(lastChat(recentRef.current, state.chats, viewedId)),
    ...Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`jump${i + 1}`, () => (i ? goTo(nthSpace(state.chats, i + 1, navGroups())) : openInbox())]),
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
    reportBug: () => void openIssue('bug', viewed, state.engines),
    requestFeature: () => void openIssue('feature', viewed, state.engines),
    ...panelShortcuts({ covered: settingsOpen || marketplace, chatOpen: !!viewed, toggleSidebar, toggleContext }),
    ...(macPickers() && { newSpaceFromFolder: () => void newChatFromFolder() }),
    ...(!settingsOpen && !marketplace && panelKeys),
    ...(!settingsOpen && !marketplace && { inbox: toggleInbox }),
    ...waitingCardKeys(settingsOpen || marketplace, state.chats),
    ...(!settingsOpen && !marketplace && viewed && { replyActions: goToReplyActions }),
  }
  useShortcuts(shortcuts)
  const keys = useBindings()
  const waiting = useMemo(() => inboxEntries(chrome).length, [chrome])
  const inboxMark = setupUnseen(extensions)
  const { length: replies } = useReplies(chrome, looking ? viewedId : undefined)
  useEffect(() => {
    setWaiting(waiting, inboxMark, replies)
    window.kothar?.setBadge?.(waiting)
  }, [waiting, inboxMark, replies])
  // Not over first-run setup: the Inbox has it after.
  const question = connected && !setupScreen ? setupQuestion(extensions, send) : undefined
  const [quitting, setQuitting] = useState(false)
  useEffect(() => window.kothar?.onQuitting(() => setQuitting(true)), [])
  const updates = useUpdates()
  const lost = lostConnection(state, quitting)
  const reduceMotion = useReducedMotion()
  const underIntro = useUnderIntro()
  const { scheme } = useAppearance()
  // Built only while the palette is open: it reads the open chat's panels and commands as they are then.
  const paletteCommands = commanding
    ? appCommands({
        chatId: viewed?.id,
        panels: viewedPanels,
        commands: viewedCommands,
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
        ...(macPickers() && connected && { newSpaceFromFolder: () => void newChatFromFolder() }),
        search: () => setSearching(true),
        findInChat: () => runShortcut('findInChat'),
        inbox: toggleInbox,
        openMarketplace: openSkillsAndTools,
        marketplaceOn,
        openSkills: () => void openMarketplace('skill'),
        openTools: () => void openMarketplace('tool'),
        setup: openSetup,
        reportBug: () => void openIssue('bug', viewed, state.engines),
        requestFeature: () => void openIssue('feature', viewed, state.engines),
      })
    : []
  // Settings found for what's typed in the palette, as Settings' own search finds them; each opens its page there.
  const settingsSearchCode = settingsSearch.use(commanding)
  const findSettings = (query: string): PaletteCommand[] => {
    if (!settingsSearchCode) return []
    const { searchSettings, settingPath, settingsIndex } = settingsSearchCode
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

  // A phone's list fills the window over the chat; anywhere else the sidebar keeps its width.
  const listFills = phone && !sidebarDocks
  // Its own close button, while it's open over the chat. Peeking (edge-peek.tsx), it has none: the chat header's stays in reach.
  const hideSidebar = sidebarDocks || (!phone && !sidebarShown) ? undefined : closeOverlay
  const sidebar = (
    <aside className="relative flex shrink-0 flex-col border-r bg-panel" style={{ width: listFills ? '100%' : widths.sidebar }} data-hairline="right">
      <Sidebar
        hide={hideSidebar}
        panels={panels}
        nav={{
          chats: chrome,
          selectedId: viewedId,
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
            chats: chrome,
            workFolder: state.workFolder,
            readOnly: selected.archived,
            connected,
            send,
            hide: hideSidebar,
            extensionUi: state.extensionUi,
            extensions: state.extensions,
            panelViews: state.panelViews,
            terminalErrors: state.terminalErrors,
            pickers: macPickers(),
          }
        }
      />
      {/* Last, as it sits on the sidebar's right edge: Tab goes through the sidebar's rows, then the handle,
          then the chat's header. */}
      <ResizeHandle panel="sidebar" />
    </aside>
  )

  return (
    <SettingsLinkContext.Provider value={openSettingsLink}>
      <PermissionViewContext.Provider value={permissionView}>
      <MarketplaceLinkContext.Provider value={openMarketplaceOn}>
      <MarketContext value={marketplaceOn ? market : undefined}>
      <EngineBlockContext.Provider value={engineBlock}>
      <ModelPickerContext.Provider value={modelPicker}>
      <MotionConfig reducedMotion="user" transition={motionTransition(reduceMotion)}>
        <div
          className="relative isolate flex h-full"
          style={{ minWidth: SHELL_MIN_WIDTH }}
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
          {/* Under the startup intro's flying dots it's made ready but not laid out (intro-news.ts). */}
          <Activity mode={underIntro ? 'hidden' : 'visible'}>
          {/* On a phone the list is kept, drawn, while it's away (KeptSheet). */}
          {listFills ? (
            <KeptSheet side="left" open={sidebarShown}>
              {sidebar}
            </KeptSheet>
          ) : (
            <LeftPanel
              shown={sidebarShown}
              overlay={!sidebarDocks}
              canPeek={!sidebarShown && !overlay && !BY_FINGER && !settingsOpen && !marketplace && !setupScreen}
            >
              {sidebar}
            </LeftPanel>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* One banner at a time, most urgent first (TopBanners): two stacked pushed the chat down 66 px. The next
                one shows once the one above it is dealt with. */}
            <TopBanners>
              {/* On a server, Computers says what happened (signed out) under its row instead. */}
              {state.rejected && !onServer() && (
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
              {engine && engineBlock(engine.id) && (
                <EngineBanner engine={engine} accounts={accounts} account={activeAccount} connected={connected} send={send} openEngines={() => openSettings('engines')} signInBelow={signInBelow} />
              )}
              {state.connected && !quitting && state.restart.changes.length > 0 && (
                <Banner
                  tone="warning"
                  action={<RestartButton restart={state.restart} running={running} connected={connected} send={send} />}
                >
                  {restartText(state.restart.changes)}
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
              chats={chrome}
              openMarketplace={openMarketplaceOn}
              pickFolder={macPickers()?.pickFolder}
              connected={connected}
              send={send}
              page={settingsPage}
              openPage={setSettingsPage}
              open={settingsOpen}
              back={settingsBack}
              landing={settingsLanding}
              close={() => setSettingsOpen(false)}
            />
            {inInbox && (
              <InboxView
                lost={lost}
                sidebarOpen={sidebarShown}
                toggleSidebar={toggleSidebar}
                columnPx={columnPx}
                chats={chrome}
                loaded={state.loaded}
                groups={state.groups}
                newSpace={newSpaceForInbox}
                extensions={extensions}
                connected={connected}
                send={send}
                select={select}
              />
            )}
            {/* Behind the Inbox the chat is kept as it was left, scrolled there and with what's open beside it, but it's out
                of sight and its keys and effects are off (React's Activity), so nothing acts on it. */}
            {selected && (
              <Activity mode={inInbox ? 'hidden' : 'visible'}>
                {/* A chat that can't be drawn leaves the sidebar, to open another; another chat starts afresh. */}
                <Contained key={selected.id} text="This chat couldn't be shown.">
                  <OpenChat
                    unload={unload}
                    skip={skip}
                    chat={selected}
                    // Its header, right sidebar and worker cards draw other chats' names, status and waits, never their messages.
                    chats={chrome}
                    folder={folderOf(state.chats, selected)}
                    workFolder={state.workFolder}
                    engines={state.engines}
                    accounts={accounts}
                    connected={state.connected}
                    lost={lost}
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
                </Contained>
              </Activity>
            )}
            {!selected && !inInbox && (
              <>
                <LostConnection show={lost} />
                <header className="flex h-44 shrink-0 items-center border-b px-12" data-hairline="bottom">
                  <PanelToggle side="left" label="Sidebar" noun="sidebar" open={sidebarShown} toggle={toggleSidebar} action="toggleSidebar" />
                </header>
                <NoSpaceOpen loaded={state.loaded} connected={connected} newSpace={newSpace} />
              </>
            )}
          </div>
          </Activity>
          <Toasts toasts={question ? [...state.toasts, question] : state.toasts} dismiss={dismissToast} />
          {/* ⌘K in the open chat: its Actions under its name (chat/chat-actions.tsx). */}
          {viewed && !settingsOpen && !marketplace && (
            <QuietChatActions chat={chrome.find((c) => c.id === viewed.id) ?? viewed} chats={chrome} groups={state.groups} connected={connected} send={send} commands={viewedCommands} />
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
            chats={chrome}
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
            startId={marketId}
            close={closeMarketplace}
            market={market}
            connected={connected}
            send={send}
            pickFolder={macPickers()?.pickFolder}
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
          <InboxNews chats={chrome} extensions={extensions} />
          <Search
            open={searching}
            close={() => setSearching(false)}
            chats={chrome}
            selectedId={viewedId}
            search={state.search}
            connected={connected}
            send={send}
            select={select}
            openMarketplace={openSkillsAndTools}
            marketplaceOn={marketplaceOn}
            openIssue={(kind) => void openIssue(kind, viewed, state.engines)}
          />
          <Commands open={commanding} close={() => setCommanding(false)} commands={paletteCommands} searchSettings={findSettings} />
          <Naming
            request={nameRequest}
            chats={chrome}
            refused={spaceRefused}
            pickFolder={macPickers()?.pickFolder}
            connected={connected}
            send={nameRequest?.forInbox ? makeForInbox : send}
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
            chats={chrome}
            engines={state.engines}
            connected={connected}
            send={send}
            pickFolders={macPickers()?.pickFolders}
            openChat={select}
          />
          <WorkFolder
            open={(firstRun && defaultRefused) || changingWorkFolder}
            workFolder={state.workFolder}
            connected={connected}
            send={send}
            toasts={state.toasts}
            pickFolder={macPickers()?.pickFolder}
            close={firstRun ? undefined : () => setChangingWorkFolder(false)}
          />
          <ConfirmDialog />
        </div>
      </MotionConfig>
      </ModelPickerContext.Provider>
      </EngineBlockContext.Provider>
      </MarketContext>
      </MarketplaceLinkContext.Provider>
      </PermissionViewContext.Provider>
    </SettingsLinkContext.Provider>
  )
})

startAppearance()
startFonts()
// LazyMotion sits out here, where nothing re-renders it: it hands its context a new object each time it renders, which
// makes every motion element in the app render again, memoized or not. Inside App that was every streamed chunk.
const root = createRoot(document.getElementById('root')!)
const app = (
  <Tooltip.Provider delayDuration={HINT_DELAY_MS}>
    <LazyMotion features={domAnimation} strict>
      <Window />
    </LazyMotion>
  </Tooltip.Provider>
)
// A touch screen fetches its finger sizes and keyboard inset (touch.ts) first, so its first draw already has them; with a
// mouse there's nothing to fetch and nothing waits. Should it fail to load, the app still draws.
const touch = BY_FINGER ? import('./touch.ts').catch(() => {}) : undefined
// A phone that opened Kothar over Tailscale pairs first (phone/start.tsx, loaded only there); everywhere else the app
// draws at once, as before. A phone fetches nothing ahead of need until it's paired (phone/idle-until-app.ts).
if (isPhonePage()) {
  const phoneRoot = holdIdleUntilApp(root, app)
  void Promise.all([import('./phone/start.tsx'), touch]).then(([{ startPhone }]) => startPhone(phoneRoot, app))
} else if (touch) void touch.then(() => root.render(app))
else root.render(app)
