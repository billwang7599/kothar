// A chat's view: its header, the transcript, what waits below it (queue, requests, waits) and the message box, with
// the right sidebar (right-sidebar.tsx) beside it. The transcript items, cards and message box live in chat/.
import type { ExtensionAction } from '@kothar/extension-api'
import { createContext, memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, type WheelEvent as ReactWheelEvent } from 'react'
import { sameButDraft, useQuiet, useSteady } from './quiet.ts'
import { pickedOf, turnOffModes, turnOnModes, useDraftOffers } from './drafts.ts'
import { AnimatePresence, m, useReducedMotion } from 'motion/react'
import {
  attachmentLimitOf,
  failedTurn,
  levelsOf,
  type ThinkingLevel,
  type ClientMessage,
  type Connectivity,
  type ContextItem,
  type MessageActionInfo,
  type EngineAccounts,
  type EngineInfo,
  type ModelLists,
  type PanelTab,
  type WorkFolder,
} from '@kothar/core/shared'
import { RightSidebar } from './right-sidebar.tsx'
import { choosePanelTab, extensionTabId, openDock, openPopup, useDock } from './panel-tab.ts'
import { ExtensionDock, useOpenDock } from './extension-dock.tsx'
import { ReportsOpen, StepsOpen, useReportsShown, useStepsShown } from './steps.ts'
import { confirm, Hint, JUMP_LANE_PX, MOTION, SidePanel, useSettled } from './controls.tsx'
import { LineIcon } from './line-icon.tsx'
import type { SettingsPage } from './settings.tsx'
import {
  fromModelKey,
  foldSteps,
  modelMenu,
  type ChatView,
  type Item,
  type State,
  lineOf,
  pendingIn,
  runName,
  endOf,
  TAIL_KEEP,
  waitsBelow,
  waitsOnOf,
  answeredByCard,
  workerRequests,
} from './state.ts'
import { FLASH_MS, localNth, messageRow, onReveal, revealIn, takeReveal, type Reveal } from './reveal.ts'
import { useCardsInView } from './chat/cards-in-view.ts'
import { MissingFolders } from './chat/missing-folders.tsx'
import { ArchivedNote, EngineNote, holdsMessages, OFFLINE_WORDS, OfflineIcon, SENDS_ONCE_BACK, OfflineNote, Waits, WorkerBar, WorkerRequests } from './chat/above-composer.tsx'
import { LostConnection } from './banners.tsx'
import { isOnline, useOffline } from './online.ts'
import { NOT_KEPT, outbox, useHeld } from './chat/outbox.ts'
import { ChatHeader } from './chat/header.tsx'
import { isHeaderPanel } from './chat/header-panels.tsx'
import { ANCHORS, settingAnchor } from './settings/search.ts'
import { openLimitReset } from './usage-limits.ts'
import { usageFor } from './usage.tsx'
import { useRevealNumbers } from './chat/reveal-numbers.ts'
import { uploadOf, useAttachments, useFileDrop } from './chat/use-attachments.ts'
import { engineCommands } from './chat/slash-skills.tsx'
import { Composer, notReadyText } from './chat/composer.tsx'
import { FindInChat } from './chat/find.tsx'
import { onRowsResized, ROW_SKIPS, rowStyle, watchRow } from './chat/row-heights.ts'
import { Contained } from './contained.tsx'
import { note, recordScroll, recording, stopRecording } from './chat/scroll-recorder.ts'
import { glide, glideFrom, GLIDE_VIEWS, SEND_GLIDE } from './chat/glide.ts'
import { ownView } from './chat/view-owner.ts'
import { ENTRY_PX, plan, pxIn, unmeasured, withGone, type Gone, type RowBox } from './chat/transcript-window.ts'
import { EmptyChat } from './chat/empty-chat.tsx'
import { Dots, InSteps } from './chat/parts.tsx'
import { WaitingRow, workingBelow, WorkingRow } from './chat/working-row.tsx'
import { foldChat } from './folded.ts'
import { BY_FINGER, useColumnLive } from './layout.ts'
import { LiveChat, writing } from './chat/row-facts.ts'
import { ItemView, itemId, MESSAGE_KINDS, sameRow, StreamingText, TurnSteps, turnHover, type FailedTurnActions } from './chat/transcript-items.tsx'
import { FEED_ARTICLE, keepsKey, moveInFeed, notePlace, tabPastFeed } from './chat/feed.ts'
import { QuoteSelection, type Quote } from './chat/quote.tsx'
import { macPickers, streamingNow } from './connection.ts'
import { usePassed } from './elapsed.ts'
import { reducedMotion } from './reduced-motion.ts'
import { editorLabel, FileLinks, repoPaths } from './file-links.tsx'
import { onPairedDevice } from './paired-device.ts'
import { ChatImages } from './chat-image.tsx'
import { errorReason } from './chat/error-words.ts'
import { needsSignIn } from './sign-in-again.tsx'
import type { QueuedMessages as Queue } from './chat/queued-messages.tsx'
import { lateView } from './late.ts'
import { announcement, focusCard, focusMessageBox, WAITING_CARD, waitingCard } from './chat/waiting-card.ts'
import { turnEnded } from './chat/turn-announcement.ts'

/**
 * The queue above the message box (queued-messages.tsx), loaded late (late.ts) so launch doesn't carry it: fetched once
 * the window is idle, or sooner if something is queued first. Once in it stays drawn, so its rows fold away as they go.
 * If it fails, Try again in the queue's place; the fallback is what keeps that out of a sheet.
 */
export const QueuedMessages = lateView<ComponentProps<typeof Queue>>(() => import('./chat/queued-messages.tsx').then(({ QueuedMessages }) => QueuedMessages), {
  idle: true,
  needed: ({ chat, held }) => chat.queue.length > 0 || !!held?.length,
  fallback: () => null,
})

/** While the queue's code is loading or didn't load, a held message still says it's waiting: the queue's own last line. */
function HeldLine({ offline }: { offline: Connectivity }) {
  if (QueuedMessages.late.use(false)) return null
  return (
    <div className="mx-auto mb-8 flex max-w-column items-center gap-6 text-sm text-faint">
      {holdsMessages(offline) ? <><OfflineIcon /> {OFFLINE_WORDS.queued}</> : SENDS_ONCE_BACK}
    </div>
  )
}

const INTERRUPT_SEND_TEXT = 'Interrupt and send now?'
const FORCE_STOP_TEXT = 'Force stop? The engine and any command it started get a few seconds to exit, then are killed.'
/**
 * The chat's latest failed turn, and what its error offers: Try again while canRetry (one click: it hides until the
 * turn has run again), Switch account when the engine has more than one, Use a reset where its maker offers them.
 */
function useFailedTurn(
  chat: ChatView,
  accounts: EngineAccounts | undefined,
  engine: EngineInfo | undefined,
  canRetry: boolean,
  goesOn: boolean,
  connected: boolean,
  send: (m: ClientMessage) => void,
  openSettings: (page?: SettingsPage) => void,
): FailedTurnActions | undefined {
  const [sentFor, setSentFor] = useState<number>()
  const turn = useMemo(() => {
    const logged = (chat.entries ?? []).filter((e) => e.type !== 'thinking.shown')
    return failedTurn(logged, chat.from ?? 0)
  }, [chat.entries, chat.from])
  const { limitResets, update } = engine ?? {}
  const end = turn?.end
  const several = accounts?.engine === chat.engine && accounts.accounts.length > 1
  const reason = chat.items.find((i) => i.kind === 'error' && i.entry === end)
  const why = reason?.kind === 'error' ? errorReason(reason.text, reason.errorKind) : undefined
  const limited = why === 'rate_limit'
  // A turn that failed for its login, while the engine's active account is signed out: Sign in again right here.
  const own = accounts?.engine === chat.engine ? accounts : undefined
  const active = own?.accounts.find((a) => a.id === own.active)
  const signedOut = why === 'signIn' && needsSignIn(own, active) ? active : undefined
  // ...and once that login account is signed in again, the note just says so: the user writes again themselves.
  const signedIn = why === 'signIn' && !!own && !own.keysOnly && active?.kind === 'login' && active.signedIn === true
  // One object while nothing it offers changes, so the transcript's rows (memoized) aren't redrawn for it.
  // By value: the turn is found again on every new entry, though it's the same turn.
  const resetsAt = turn?.resetsAt
  // Until a known reset, Try again only meets the limit again, unless Switch account or Use a reset was clicked for it.
  const passed = usePassed(limited && resetsAt ? Date.parse(resetsAt) : NaN)
  const [freed, setFreed] = useState<number>()
  const early = !passed && freed !== end
  return useMemo(() => {
    if (end === undefined) return undefined
    const retry = () => {
      setSentFor(end)
      send({ type: 'chat.retry', chatId: chat.id, entry: end })
    }
    const offer = canRetry && sentFor !== end && !signedOut && !signedIn
    return {
      entry: end,
      ...(resetsAt && { resetsAt }),
      ...(goesOn && { goesOn }),
      ...(signedIn && { signedIn: true as const }),
      ...(update && { update }),
      ...(offer && !early && { retry }),
      ...(offer && several && limited && { switchAccount: () => (setFreed(end), openSettings(`engines#accounts-${chat.engine}`)) }),
      ...(offer && limitResets && limited && { useReset: () => void openLimitReset(limitResets).then((went) => went && setFreed(end)) }),
      ...(own && signedOut && { signIn: { accounts: own, account: signedOut, connected, send } }),
    }
  }, [end, resetsAt, canRetry, goesOn, early, sentFor, several, limited, limitResets, update, chat.id, chat.engine, send, openSettings, own, signedOut, signedIn, connected])
}

export const JUMP_BELOW_PX = 240
/** How far below the top of the transcript your message sits once sending has scrolled it up. */
export const PIN_TOP_PX = 24
/** The empty space a sent message needs under it to sit at the top while what's below it is short; 0 once it fills. */
export const roomBelow = (viewPx: number, belowPx: number) => Math.max(0, Math.round(viewPx - PIN_TOP_PX - belowPx))


/** Where el sits in list's scrolled content, by layout alone, so an entering item's slide doesn't count. */
function topIn(list: HTMLElement, el: HTMLElement) {
  let y = 0
  for (let at: HTMLElement = el; ; ) {
    y += at.offsetTop
    const parent = at.offsetParent
    if (parent === list) return y
    if (!(parent instanceof HTMLElement) || !list.contains(parent)) return y - list.offsetTop - list.clientTop
    at = parent
  }
}
/**
 * Where el sits in list's scrolled content to a fraction of a pixel. offsetTop counts whole pixels while rows are
 * fractions of one tall at any page zoom (28.046875px at 110%), so a row above changing by 41.36px read as 41 or 42, and
 * keeping the row being read in place moved it by the difference: with the browser's own rounding of the scroll, text
 * jumped up to 1.7px when older messages loaded. Its layout box gives the fraction; anything more than rounding apart
 * (a row's slide in, which moves its box but not its layout) and it's topIn's whole pixels.
 */
function exactTopIn(list: HTMLElement, el: HTMLElement) {
  const y = topIn(list, el)
  const box = el.getBoundingClientRect()
  if (!box.height) return y
  const exact = box.top - list.getBoundingClientRect().top - list.clientTop + list.scrollTop
  return Math.abs(exact - y) < 1 ? exact : y
}
/** The first of rows reaching below the view's top: they're in order down the page, so found by halving, in a few reads. */
const firstInView = (list: HTMLElement, rows: ArrayLike<Element>) => {
  let node: HTMLElement | null = null
  for (let lo = 0, hi = rows.length - 1; lo <= hi; ) {
    const mid = (lo + hi) >> 1
    const el = rows[mid] as HTMLElement
    if (topIn(list, el) + el.offsetHeight > list.scrollTop) {
      node = el
      hi = mid - 1
    } else lo = mid + 1
  }
  return node
}
/**
 * The least a row in view may move and be put back: half a device pixel. The scroll only goes to whole device pixels,
 * so less can't be put back, and at 175% zoom on a Retina screen a whole CSS pixel is 3.5 device pixels: a row above
 * changing by 0.6px, left alone, moved the text by two of them.
 */
const halfDevicePx = () => 0.5 / (globalThis.devicePixelRatio || 1)
/** Within this of the bottom, the view follows new output down. */
export const FOLLOW_PX = 16
/** Keys that scroll the transcript down. */
const DOWN_KEYS = /^(ArrowDown|PageDown|End| )$/
/** And up, with Shift+Space. */
const UP_KEYS = /^(ArrowUp|PageUp|Home)$/
/** How long after the last scroll (or the pointer's last move) the transcript's rows take the pointer again. */
const SCROLL_HOVER_MS = 150

type TranscriptRowProps = Omit<ComponentProps<typeof TurnSteps>, 'steps'> & {
  row: ReturnType<typeof foldSteps>[number]
  // What names the row however much of the chat is loaded (rowKey), and which loaded part it's in.
  rowKey: string
  part: 'window' | 'tail'
  // How many older items loaded pages put in front of the first one loaded.
  shift: number
  // A message's place in the feed (aria-posinset); the feed's size comes from FeedSize.
  position?: number
  enter: false | (typeof MOTION)['rise']['initial']
}

/**
 * How many messages the feed has (aria-setsize), or -1 while some wait to load. A context, so a new message changes
 * only each row's wrapper, not what's in it.
 */
const FeedSize = createContext(-1)

/** A row kept in place while what's above it changes: its element, where it was then, and the log entry it shows. */
type Anchor = { node: HTMLElement; top: number; entry?: string; first?: string }
const anchorAt = (list: HTMLElement, node: HTMLElement): Anchor => ({
  node,
  top: exactTopIn(list, node),
  ...(node.dataset.entry !== undefined && { entry: node.dataset.entry }),
  ...(node.dataset.entryFirst !== undefined && { first: node.dataset.entryFirst }),
})
/**
 * The anchor's row as drawn now: the same element, or the one showing its entry when React drew it again (a row moved
 * from one loaded part to another), since letting go of it left the view to jump by whatever went in above.
 */
const anchorNode = (content: HTMLElement, a: Anchor) => {
  if (a.node.isConnected) return a.node
  const again =
    (a.entry !== undefined && content.querySelector<HTMLElement>(`[data-part][data-entry="${a.entry}"]`)) ||
    (a.first !== undefined && content.querySelector<HTMLElement>(`[data-part][data-entry-first="${a.first}"]`))
  return again || a.node
}

/**
 * One row of the transcript with its entering motion. Memoized with sameRow, wrapper and all: the chat renders on every
 * streamed chunk and every new item, and a row whose props are the same (a chat whose change it doesn't read counts as
 * the same, row-facts.ts) does no work at all, not even its motion wrapper's.
 */
const TranscriptRow = memo(function TranscriptRow({ row, rowKey, part, shift, position, enter, ...itemProps }: TranscriptRowProps) {
  const setSize = useContext(FeedSize)
  const kind = 'item' in row ? row.item.kind : 'steps'
  const at = row.at - shift
  const logged = 'steps' in row ? row.steps.flatMap(entryOf) : []
  const message = 'item' in row && position !== undefined ? { label: articleLabel(row.item), at: position } : undefined
  const chatId = itemProps.chat.id
  const watch = useMemo(() => watchRow(chatId, rowKey), [chatId, rowKey])
  // A message or report starts a turn, where a loaded part may start or end (chat/transcript-window.ts).
  const turn = (kind === 'user' || kind === 'report') && 'item' in row ? entryOf(row.item)[0] : undefined
  return (
    <m.div
      ref={watch}
      {...rowStyle(chatId, rowKey)}
      data-item-kind={kind}
      data-part={part}
      data-turn={turn}
      data-entry={'item' in row ? entryOf(row.item)[0] : undefined}
      data-entry-first={logged[0]}
      data-entry-last={logged.at(-1)}
      {...(message && {
        role: 'article',
        tabIndex: -1,
        'aria-label': message.label,
        'aria-posinset': message.at,
        'aria-setsize': setSize,
        [FEED_ARTICLE]: '',
      })}
      className={`group/item flex flex-col rounded transition-colors duration-700 motion-reduce:transition-none data-revealed:bg-accent/10 ${ROW_SKIPS} ${kind === 'user' || kind === 'report' ? 'mt-14 first:mt-0' : ''}`}
      initial={kind !== 'text' && at >= 0 && enter}
      animate={MOTION.rise.animate}
    >
      {/* A message of a shape it can't draw shows a short notice in its place; every other row stays. */}
      <Contained text="This message couldn't be shown.">
        {'steps' in row ? (
          <TurnSteps steps={row.steps} {...itemProps} />
        ) : (
          <InSteps.Provider value={!!row.step}>
            {/* Its place only for an item its log entry doesn't name: a page in front moves every row's place, and
                would draw every loaded row again. */}
            <ItemView item={row.item} {...(entryOf(row.item).length === 0 && { at: row.at })} {...itemProps} />
          </InSteps.Provider>
        )}
      </Contained>
    </m.div>
  )
}, sameRow)

// No connectivity from the core yet (an older core): online.
const ONLINE: Connectivity = { offline: false }

type ChatProps = {
  chat: ChatView
  chats: ChatView[]
  folder?: string
  engines: EngineInfo[]
  accounts?: EngineAccounts
  connected: boolean
  /** The window lost Kothar (banners.tsx lostConnection): the pill over the transcript says so. */
  lost?: boolean
  // Whether the core can reach the internet (core connectivity.ts); absent: online.
  connectivity?: Connectivity
  send: (m: ClientMessage) => void
  openSettings: (page?: SettingsPage) => void
  sidebarOpen: boolean
  toggleSidebar: () => void
  contextOpen: boolean
  contextOverlay: boolean
  toggleContext: () => void
  contextItems?: ContextItem[]
  // The context items are the last chat's, shown in the right panel until this chat's arrive (state.ts follow).
  contextStale?: boolean
  extensionUi?: State['extensionUi']
  extensions?: State['extensions']
  panelViews?: State['panelViews']
  detailViews?: State['detailViews']
  terminalErrors?: State['terminalErrors']
  modelLists?: ModelLists
  // For Home's first welcome, which suggests a few community extensions: undefined while the Marketplace is off.
  market?: Pick<State, 'communityExtensions' | 'marketFailures'>
  columnPx: number
  notify: (message: string) => void
  workFolder: WorkFolder
  select?: (chatId: string) => void
  // Lets go of log entries `from` up to `to` in the store, far from the view (state.ts unloaded).
  unload?: (chatId: string, from: number, to: number) => void
  // Lets by the page asked for by `after`, still on its way, when it comes (state.ts skipPage).
  skip?: (chatId: string, after: number) => void
}

const NO_PANELS: PanelTab[] = []
/**
 * How long a page asked for holds up the next one the same way (chat.tsx pageAsked) if it never comes in. Pages come
 * in within a round trip and a draw, well under a second even with the CPU slowed 4×; one lost to a dropped connection
 * would otherwise hold that way up for good.
 */
const PAGE_WAIT_MS = 5000
/** A page asked for and not drawn yet: the count of pages in that way when asked (state.ts paged), when, and by which entry. */
type PageAsked = [paged: number, at: number, entry: number]
/**
 * Rows of a page of older messages drawn each frame. On kothar-ci (CPU slowed 2×, a reply and 4 subagents streaming)
 * 6 rows fit a frame or slip by one, with no task over 50 ms; 3 and a count tuned by how long the last rows took were
 * no smoother. A page of about 50 rows is in within 9 frames.
 */
export const HELD_ROWS = 6
/**
 * Rows a chat opens with on a touch screen: more than a phone or tablet shows at first, nearly always. The rest go in
 * above, TOUCH_STEP at a time. Drawn together, a chat's latest page held a phone's main thread for up to half a second
 * after the tap on its row.
 */
export const OPENING_ROWS = 8
/** How many of the rest go in at a time, as a transition: React draws them in the time the frames leave. */
export const TOUCH_STEP = 24
/** The first of those steps, which goes in before a finger can say it's there: a flick may meet it, so it's short. */
export const FIRST_STEP = 12
/**
 * How long after a touch or a scroll step the view counts as moving. Meanwhile the opening rows left wait, unless the
 * view is within NEAR_VIEWS screens of the top of those drawn: then HELD_ROWS go in each frame. So a flick doesn't meet
 * TOUCH_STEP's long draw, and doesn't run out of rows either.
 */
const MOVING_MS = 150
/** How long after answering a card, having scrolled up to read first, the next one is still brought into view. */
const NEXT_CARD_MS = 10_000
const NEAR_VIEWS = 2
/** Where the next few rows of a page wait for: the next frame (tests swap in their own). */
export const heldFrames = {
  request: (run: () => void) => requestAnimationFrame(run),
  cancel: (handle: number) => cancelAnimationFrame(handle),
}

/** The element's height while watching (undefined otherwise), kept up to date as it changes. */
function useHeight(ref: RefObject<HTMLElement | null>, watching: boolean) {
  const [height, setHeight] = useState<number>()
  useLayoutEffect(() => {
    const node = ref.current
    if (!watching || !node) return setHeight(undefined)
    setHeight(node.offsetHeight)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }, [ref, watching])
  return height
}
const NO_ACTIONS: MessageActionInfo[] = []
// The requests the live region has spoken, so each is said once however often its chat opens or draws.
const announced = new Set<string>()

/** What the live region says: each card that starts waiting in this chat, once. */
function useAskAnnouncement(asks: { key: string; text: string }[]) {
  const [said, setSaid] = useState({ text: '', n: 0 })
  const keys = asks.map((a) => a.key).join('\u0000')
  useEffect(() => {
    const fresh = asks.filter((a) => !announced.has(a.key))
    if (!fresh.length) return
    for (const a of fresh) announced.add(a.key)
    setSaid((before) => ({ text: fresh.map((a) => a.text).join('. '), n: before.n + 1 }))
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- by the requests' keys, not each render's new array
  }, [keys])
  return said
}
/** Tests: forgets what the live region said, as in a fresh window. */
export function resetChatForTests() {
  announced.clear()
}
/** What a message in the feed is called: whose it is. */
const articleLabel = (item: Item) =>
  item.kind === 'user' ? 'Your message' : item.kind === 'report' ? `Report from ${item.name}` : 'Reply'
const entryOf = (item: Item) => ('entry' in item && item.entry !== undefined ? [item.entry] : [])
/**
 * A row's React key: what names its first item (its log entry or tool call), so a row keeps its key, and its state,
 * as pages load in front of it and as it moves between loaded parts; streamed thinking, named by nothing, goes by its
 * place (`at`, counted from the first item loaded).
 */
const rowKeyOf = (row: ReturnType<typeof foldSteps>[number], at: number) => {
  const id = 'steps' in row ? row.steps.map(itemId).find(Boolean) : itemId(row.item)
  return `${'steps' in row ? 'steps' : row.item.kind}:${id ?? `i${at}`}`
}

type ItemProps = Omit<TranscriptRowProps, 'row' | 'rowKey' | 'part' | 'shift' | 'position' | 'enter'>

/** A value the core sent (plain JSON), kept the same object while its JSON is the same. */
function useSameJson<T>(value: T): T {
  const json = JSON.stringify(value ?? null)
  return useMemo(() => (JSON.parse(json) ?? undefined) as T, [json])
}

/** One row of the transcript, in the window or the latest part. */
function transcriptRow(
  row: ReturnType<typeof foldSteps>[number],
  part: 'window' | 'tail',
  partShift: number,
  positions: Map<Item, number>,
  enter: TranscriptRowProps['enter'],
  itemProps: ItemProps,
) {
  const rowKey = rowKeyOf(row, row.at - partShift)
  const position = 'item' in row ? positions.get(row.item) : undefined
  return (
    <TranscriptRow
      key={rowKey}
      row={row}
      rowKey={rowKey}
      part={part}
      shift={partShift}
      {...(position !== undefined && { position })}
      enter={part === 'tail' && enter}
      {...itemProps}
    />
  )
}

/**
 * As wide as a scrollbar here: nothing where scrollbars float over the content (most Macs, phones). One on each side of
 * the message box matches the transcript's gutters above it, so the box is exactly as wide as the messages.
 */
const ScrollbarRoom = () => <div className="h-0 shrink-0" style={{ overflow: 'hidden', scrollbarGutter: 'stable' }} aria-hidden="true" />

/**
 * The chat as the transcript's rows are given it: the same object while only its streaming draft grows, which no row
 * reads, so a streamed chunk doesn't build the rows' list again. It changes once as the draft begins: the thought
 * before it is over then (row-facts.ts, thinking).
 */
function useRowChat(chat: ChatView) {
  const kept = useRef(chat)
  // oxlint-disable-next-line react/refs -- the last chat a row was given, swapped during render when more than the draft changed
  if (!draftOnly(kept.current, chat)) kept.current = chat
  // oxlint-disable-next-line react/refs -- see above
  return kept.current
}
/** Whether after is before with only more of its draft streamed, a draft that had begun in both or in neither. */
function draftOnly(before: ChatView, after: ChatView) {
  if (before === after) return true
  if (writing(before) !== writing(after)) return false
  const keys = Object.keys(after) as (keyof ChatView)[]
  return keys.length === Object.keys(before).length && keys.every((key) => key === 'draft' || Object.is(before[key], after[key]))
}

/**
 * A chat's view. Memoized, so a reply streaming in another chat (a subagent's) doesn't draw it again. Its header and
 * composer are given the chat as it was until more than its streaming reply changes (quiet.ts), so a streamed word
 * draws only the transcript.
 */
export const Chat = memo(function Chat(props: ChatProps) {
  const { chat, folder, engines, accounts, connected, send, openSettings, workFolder } = props
  // Offline as this window knows it (navigator.onLine) or the core does (its calls failed on the network).
  const offline = useOffline(props.connectivity ?? ONLINE)
  // True while Chat width's slider is dragged: the column follows it at once instead of easing.
  const columnLive = useColumnLive()
  // Messages this window held while the computer was offline (chat/outbox.ts), shown as queued; the socket sends them
  // once it's open and the computer is back online (connection.ts).
  const heldSends = useHeld(chat.id)
  const { pending, attach, unattach, sent, retry } = useAttachments(props.notify, attachmentLimitOf(workFolder), undefined, chat.id)
  // The composer reads its text from the draft as it mounts, so one put in the box from outside mounts it again: a starter
  // prompt, or an undone or refused message (chat/come-back.ts).
  const offered = useDraftOffers(chat.id)
  const listRef = useRef<HTMLDivElement>(null)
  const quoteRef = useRef<((quote: Quote) => void) | null>(null)
  // The same function every draw, so the Quote button (memoized) isn't drawn again for each streamed chunk.
  const quoteNow = useCallback((quote: Quote) => quoteRef.current?.(quote), [])
  const contentRef = useRef<HTMLDivElement>(null)
  // The message focus was last in, where Tab lands coming back into the transcript (chat/feed.ts).
  const feedPlace = useRef<HTMLElement | null>(null)
  // True while the user is at the bottom: new output then scrolls into view. Scrolling up turns it off.
  const following = useRef(true)
  // The user's last push (wheel, trackpad or key) was up: until they come back down, being at the end isn't following.
  const pushedUp = useRef(false)
  // True during a jump to the bottom, so the smooth scroll's own steps don't count as scrolling up.
  const jumping = useRef(false)
  // The ↓ button's glide to the bottom while it runs (chat/glide.ts): its cancel. Following waits until it lands.
  const gliding = useRef<(() => void) | null>(null)
  /**
   * While gliding, the layout changed (a window let go of, rows in or out above): if that left the view far from the
   * bottom, it goes back to a screen above it before this frame is drawn, not a frame of empty space later.
   */
  const glideNear = () => {
    const list = listRef.current
    if (!list) return
    const top = glideFrom(list.scrollTop, list.scrollHeight - list.clientHeight, list.clientHeight)
    if (top === list.scrollTop) return
    put(top, 'glideNear')
  }
  /** Stops the ↓ button's glide or jump where it is: the user took over. */
  const stopGlide = () => {
    gliding.current?.()
    gliding.current = null
    jumping.current = false
    letGoOfShown()
  }
  /**
   * A message a reveal brought into view (a bookmark, a search match, a quote): the glide there while it runs, then
   * where it sits in the view, kept there while what's around it settles (an image loading, rows drawn in), since the
   * list doesn't anchor its scroll. settling: something around it was still on its way when last looked at, so it's
   * kept however long that takes, and `until` counts from when it's all in. Any move of the user's lets go of it.
   */
  const shown = useRef<{ node: HTMLElement; until: number; glide?: () => void; offset?: number; settling?: boolean } | null>(null)
  const letGoOfShown = () => {
    shown.current?.glide?.()
    shown.current = null
  }
  /** How far below the view's top a centred row starts: a row taller than the view shows its start instead. */
  const centreOffset = (list: HTMLElement, row: HTMLElement) =>
    row.offsetHeight > list.clientHeight - 2 * PIN_TOP_PX ? PIN_TOP_PX : list.clientHeight / 2 - row.offsetHeight / 2
  /** Where the view centres a row, as near as the list's ends let it. */
  const centreTop = (list: HTMLElement, row: HTMLElement) =>
    Math.round(Math.max(0, Math.min(topIn(list, row) - centreOffset(list, row), list.scrollHeight - list.clientHeight)))
  /**
   * Holds the shown message where it sits once its glide is done, until what's around it is in and its time is up;
   * true while it does. A page asked for while it's held can take longer than that time to be drawn on a slow device.
   */
  const keepShown = () => {
    const list = listRef.current
    const at = shown.current
    if (!list || !at || at.glide || at.offset === undefined) return
    if (!at.node.isConnected || (!at.settling && performance.now() > at.until)) return void (shown.current = null)
    const top = topIn(list, at.node) - at.offset
    const before = list.scrollTop
    if (Math.abs(top - before) >= 1) put(top, 'shown')
    // Read back: a message near the list's end can't sit where it's aimed, and that isn't a move.
    at.settling = Math.abs(list.scrollTop - before) >= 1 || held > 0 || waitingFor('before') || waitingFor('after')
    if (at.settling) at.until = performance.now() + FLASH_MS
    return true
  }
  /**
   * Brings a revealed message into view: centred, gliding there (at once with reduced motion), unless it all shows
   * already. A glide from far off starts GLIDE_VIEWS screens from it, and re-aims each frame as rows load around it.
   * It takes the view from whatever had it: following the bottom, the ↓ button's glide, the held message.
   */
  const bring = (row: HTMLElement) => {
    const list = listRef.current
    if (!list) return
    const landed = shown.current?.glide ? undefined : shown.current
    stopGlide()
    following.current = false
    if (pin.current) pin.current.held = false
    // Landed already, centred, by the page loaded for it (below): kept there, for its highlight's full time again.
    if (landed?.node === row) {
      shown.current = { ...landed, until: performance.now() + FLASH_MS }
      return void keepShown()
    }
    const setTop = (top: number) => put(top, 'reveal')
    const hold = () => {
      if (shown.current?.node !== row) return
      shown.current = { node: row, until: performance.now() + FLASH_MS, offset: topIn(list, row) - list.scrollTop, settling: true }
    }
    shown.current = { node: row, until: Infinity }
    const top = topIn(list, row)
    const inView = top >= list.scrollTop && top + row.offsetHeight <= list.scrollTop + list.clientHeight
    if (inView) return hold()
    const to = () => (row.isConnected ? centreTop(list, row) : list.scrollTop)
    if (reduceMotion) {
      setTop(to())
      return hold()
    }
    const far = list.clientHeight * GLIDE_VIEWS
    const target = to()
    if (Math.abs(target - list.scrollTop) > far) setTop(target + (target < list.scrollTop ? far : -far))
    shown.current.glide = glide({ top: () => list.scrollTop, setTop, bottom: to, height: () => list.clientHeight }, () => {
      if (shown.current?.node === row) shown.current.glide = undefined
      hold()
      measure()
    })
  }
  /**
   * Takes the view to `to()` for code elsewhere (chat/view-owner.ts: the message keys, a waiting card's key, Find):
   * gliding there when smooth, re-aimed each frame as rows load around it, else at once. It takes the view as a move of
   * the user's does, from whatever had it; landing at the bottom follows it again (scrolled).
   */
  const takeTo = (node: HTMLElement, to: () => number, smooth: boolean) => {
    const list = listRef.current
    if (!list) return
    stopGlide()
    letGo()
    following.current = false
    pushedUp.current = false
    const end = () => Math.round(Math.max(0, Math.min(to(), list.scrollHeight - list.clientHeight)))
    if (Math.abs(end() - list.scrollTop) < 1) return
    if (!smooth || reduceMotion) return put(end(), 'owner')
    shown.current = { node, until: Infinity }
    shown.current.glide = glide({ top: () => list.scrollTop, setTop: (top) => put(top, 'owner'), bottom: end, height: () => list.clientHeight }, () => {
      if (shown.current?.node === node) shown.current = null
      measure()
    })
  }
  /** Brings target into view by its nearest edge, as scrollIntoView's block: 'nearest' does, kept on it as it moves. */
  const showNearest = (target: HTMLElement, smooth: boolean) => {
    const list = listRef.current
    if (!list || !list.contains(target)) return
    const top = topIn(list, target)
    const view = list.scrollTop
    const by = top < view ? top - view : Math.max(0, Math.min(top - view, top + target.offsetHeight - view - list.clientHeight))
    takeTo(target, () => view + by + topIn(list, target) - top, smooth)
  }
  // Your latest message, held near the top while its reply grows under it: users counts the messages before it
  // (node is found once it shows), or in a chat with a log, after is the log entry it comes back as; to is its scroll
  // spot, glide stops the glide there while it runs, landed is set once it's there, and held stays true until you scroll.
  const pin = useRef<{ users: number; after?: number; node?: HTMLElement; to?: number; glide?: () => void; landed?: boolean; held: boolean } | null>(null)
  const roomRef = useRef<HTMLDivElement>(null)
  // The transcript's newest waiting card once it has been brought into view (or left for a user reading above).
  const shownCard = useRef<HTMLElement | null>(null)
  // Until when a new waiting card is brought into view wherever the view is, since one was just answered here.
  const nextCardUntil = useRef(-Infinity)
  // Whether Kothar held the view, or would bring the next card into it, as the last press began: a press lets go.
  const heldAtPress = useRef(false)
  const nextComes = () => performance.now() < nextCardUntil.current
  const [jumpShown, setJumpShown] = useState(false)
  // The newest waiting card cardBelow found, and what was drawn when it looked.
  const foundCard = useRef<{ items?: unknown; requests?: unknown; window?: unknown; card?: HTMLElement }>({})
  const reduceMotion = useReducedMotion()
  // The chat for the header and composer: the same object while only its streaming reply changes.
  const quiet = useQuiet(chat, sameButDraft)
  const line = useMemo(() => lineOf(props.chats, quiet), [props.chats, quiet])
  const usage = useMemo(() => usageFor(props.chats, quiet), [props.chats, quiet])
  const space = line.at(-1)!
  const stepsShown = useStepsShown(chat.id, ...line.slice(1).map((c) => c.id))
  const reportsShown = useReportsShown(chat.id, ...line.slice(1).map((c) => c.id))
  const editor = editorLabel(workFolder)
  const viewer = props.extensionUi?.chatId === chat.id ? props.extensionUi.fileOpener?.label : undefined
  // A paired device can't fall back to the editor, so there the viewer only gets files it shows: a git folder's.
  const repos = useMemo(() => (onPairedDevice() ? repoPaths(props.contextItems, line) : undefined), [props.contextItems, line])
  const fileLinks = useMemo(
    () => ({ chatId: chat.id, send, connected, editor, ...(viewer && { viewer }), ...(repos && { repos }) }),
    [chat.id, send, connected, editor, viewer, repos],
  )
  // Kept apart from file links, which a reply still streaming turns off: a picture shows once its ![..](..) closes.
  const images = useMemo(() => ({ chatId: chat.id, send, connected }), [chat.id, send, connected])
  const viewOnly = !!chat.worker
  // Workers never ask in their own view: their requests wait in the space above them.
  const requests = useMemo(() => (viewOnly ? [] : workerRequests(props.chats, chat.id)), [viewOnly, props.chats, chat.id])
  // A worker's waits show in its space, where the user is; its own view shows them too.
  const allWaits = viewOnly ? (chat.waits ?? []).map((wait) => ({ chat, wait })) : waitsBelow(props.chats, chat.id)
  // A wait of this chat's own whose extension has a live card in it, such as Plan's "Plan ready · Show plan" and the
  // plan's card with its Approve: the bar steps aside while the newest such card is on screen, and comes back once it
  // scrolls away, so the same choice never shows twice.
  const waitCards = useMemo(() => cardsOfWaits(chat.items, chat.waits), [chat.items, chat.waits])
  const cardsShown = useCardsInView(chat.id, waitCards)
  const waits = cardsShown ? allWaits.filter(({ chat: of, wait }) => of.id !== chat.id || !cardsShown.split('\n').includes(wait.extension)) : allWaits
  const asks = useMemo(
    () => [
      ...(viewOnly ? [] : pendingIn(chat)).map((permission) => ({
        key: `${chat.id}\u0000${permission.requestId}`,
        text: announcement({ kind: 'permission', permission, chat }),
      })),
      ...requests.map((r) =>
        r.kind === 'permission'
          ? {
              key: `${r.chat.id}\u0000${r.permission.requestId}`,
              text: announcement({ kind: 'permission', permission: r.permission, chat: r.chat, worker: true }),
            }
          : {
              key: `${r.chat.id}\u0000${r.question.requestId}`,
              text: announcement({ kind: 'question', item: r.question, chat: r.chat, worker: true }),
            },
      ),
      ...(chat.status === 'waiting' && !viewOnly ? chat.items : []).flatMap((item) =>
        item.kind === 'question' && item.outcome === 'pending'
          ? [{ key: `${chat.id}\u0000${item.requestId}`, text: announcement({ kind: 'question', item }) }]
          : [],
      ),
      ...turnEnded(chat),
    ],
    [chat, viewOnly, requests],
  )
  const said = useAskAnnouncement(asks)
  const settled = useSettled()
  const enter = settled.current && MOTION.rise.initial

  // Where the view was last seen or put, so a scroll event knows which way the user moved it.
  const lastTop = useRef(0)
  // Where the browser's own scrolling (not Kothar's) left the view at the end, if it's there: see put.
  const browserEnd = useRef<number | null>(null)
  /**
   * The one place the transcript's view is moved: every move of Kothar's, noted in lastTop so its scroll event reads as
   * Kothar's, not the user's. Who may move it is holder()'s to say; keys, Find and cards elsewhere move it through
   * chat/view-owner.ts, which lands here too.
   */
  const put = (top: number, why: string) => {
    const list = listRef.current
    if (!list) return
    const before = list.scrollTop
    // At the end where the browser's own scrolling left it: left there. At a page zoom like 90% or 110% the end isn't
    // on a device pixel, and the browser has two ends a device pixel apart: where setting the scroll puts it, and where
    // its own scrolling (a wheel or trackpad push at the bottom) clamps it. Putting it back on each streamed line while
    // the user pushed down shook the text a pixel up and down, line after line. Less than a device pixel from it is there.
    const end = list.scrollHeight - list.clientHeight
    if (before === browserEnd.current && Math.abs(Math.min(top, end) - before) < 1 / (globalThis.devicePixelRatio || 1)) {
      lastTop.current = before
      if (recording()) note('put', { why, before, to: top, after: before, atEnd: true })
      return
    }
    list.scrollTop = top
    lastTop.current = list.scrollTop
    browserEnd.current = null
    if (recording()) note('put', { why, before, to: top, after: list.scrollTop })
  }
  const toBottom = () => {
    const list = listRef.current
    if (list) put(list.scrollHeight, 'bottom')
  }
  /**
   * Who holds the view now, so every place that would move it asks the same thing: the ↓ button's jump or glide, a
   * revealed message (or a card or match the keys bring into view), the message just sent held near the top, following
   * the bottom, or else the reader, whose view stays where they put it.
   */
  const holder = (): 'jump' | 'glide' | 'shown' | 'held' | 'follow' | 'reader' =>
    jumping.current ? 'jump' : gliding.current ? 'glide' : shown.current ? 'shown' : pin.current?.held ? 'held' : following.current ? 'follow' : 'reader'
  const gapBelow = (list: HTMLElement) =>
    list.scrollHeight - list.scrollTop - list.clientHeight - (roomRef.current?.offsetHeight ?? 0)
  /** How far the bottom of the transcript's newest waiting card is below the view; 1 or less when it's in view. */
  const cardBelow = (list: HTMLElement) => {
    // Looked up again only when what's drawn may have changed: a scroll alone (most calls) changes no card.
    const was = foundCard.current
    let card = was.card
    if (was.items !== chat.items || was.requests !== requests || was.window !== windowPart || (card && !card.isConnected)) {
      card = [...(contentRef.current?.querySelectorAll<HTMLElement>(`[${WAITING_CARD}]`) ?? [])].at(-1)
      foundCard.current = { items: chat.items, requests, window: windowPart, card }
    }
    if (!card) return { card, px: 0 }
    const row = card.closest<HTMLElement>('[data-item-kind]') ?? card
    return { card, px: topIn(list, row) + row.offsetHeight + PIN_TOP_PX - list.scrollTop - list.clientHeight }
  }
  const measure = () => {
    const list = listRef.current
    if (!list) return
    // At the very end ↓ leads nowhere, and its fade would cover the card's buttons.
    const left = list.scrollHeight - list.clientHeight - list.scrollTop
    setJumpShown(gapBelow(list) > JUMP_BELOW_PX || Math.min(cardBelow(list).px, left) > 1)
  }
  const lastItem = chat.items.at(-1)
  // The turn was stopped: its Interrupted row is the newest (it lands before the chat's status says idle).
  const stopped = lastItem?.kind === 'error' && errorReason(lastItem.text, lastItem.errorKind) === 'interrupted'
  /** Lets go of the held message: with nothing held there's no room under the transcript. */
  const unpin = () => {
    pin.current?.glide?.()
    pin.current = null
    // Every layout change follows (keepRoom), mostly with nothing held: set only when there was room.
    if (roomRef.current && roomRef.current.style.height !== '0px') roomRef.current.style.height = '0px'
  }
  /**
   * Shrinks the room at once to what the view shows of it, so the scroll ends where the view is: what's out of sight
   * below goes and nothing the user sees moves (the Interrupted row landing included). Only the room's height changes;
   * the view itself isn't moved here (put).
   */
  const roomToView = (list: HTMLElement, room: HTMLElement) => {
    const content = list.scrollHeight - (parseFloat(room.style.height) || 0)
    room.style.transition = ''
    room.style.height = `${Math.max(0, Math.round(list.scrollTop + list.clientHeight - content))}px`
  }
  /** After a stop: the room goes, easing (DESIGN.md → Motion), and the view comes down with it to end at the transcript. */
  const letRoomGo = (list: HTMLElement, room: HTMLElement) => {
    roomToView(list, room)
    if (!reducedMotion()) {
      void room.offsetHeight
      room.style.transition = 'height var(--base) var(--ease)'
    }
    unpin()
    following.current = true
  }
  /** Sizes the room under the held message, and scrolls it to the top once it first shows. */
  const keepRoom = () => {
    const list = listRef.current
    const room = roomRef.current
    const held = pin.current
    if (!list || !room) return
    if (!held) return unpin()
    const fresh = !held.node
    if (fresh) {
      const users = [...list.querySelectorAll<HTMLElement>('[data-part="tail"][data-item-kind="user"]')]
      const after = held.after
      if (after !== undefined) {
        const sent = users.find((el) => Number(el.dataset.turn) >= after)
        if (!sent) return
        held.node = sent
      } else {
        if (users.length <= held.users) return
        held.node = users[users.length - 1]
      }
    }
    const node = held.node!
    if (!node.isConnected) return unpin()
    const top = topIn(list, node)
    const last = contentRef.current?.lastElementChild
    const end = last instanceof HTMLElement ? topIn(list, last) + last.offsetHeight : top + node.offsetHeight
    const below = end + parseFloat(getComputedStyle(list).paddingBottom) - top
    // Stopped (Esc, Stop): no reply comes to fill the room. While the view is where Kothar put it (held, or let go of by
    // a stray step within FOLLOW_PX, as at the bottom) it goes, and the view eases down with it to end at the
    // transcript (DESIGN.md → Motion). A user reading above keeps only the room in view, so nothing they see moves; it
    // goes once they scroll on down to it (userScrolls).
    if (stopped) {
      if (held.held || (held.to !== undefined && Math.abs(list.scrollTop - held.to) <= FOLLOW_PX)) return letRoomGo(list, room)
      roomToView(list, room)
      if (!parseFloat(room.style.height)) unpin()
      return
    }
    // Once the user took the view, the room stays as it is, so nothing they see moves. Set only when it changes: each
    // write makes the next read of the layout (the jump button's, the card's) lay the transcript out again.
    const height = `${roomBelow(list.clientHeight, below)}px`
    if (room.style.transition) room.style.transition = ''
    if (room.style.height !== height) room.style.height = height
    held.to = top - PIN_TOP_PX
    // Not once the user has taken the view, even before the message showed. It shows at once however far up the view
    // was: a jump to half a screen from it, then a short glide (chat/glide.ts SEND_GLIDE), aimed each frame at where
    // it is now, as rows on the way change size. Its steps are Kothar's (put); it has landed once it's there.
    if (fresh && held.held) {
      note('heldScroll', { to: held.to, from: list.scrollTop, smooth: !reducedMotion() })
      if (reducedMotion()) put(held.to, 'held')
      else {
        const to = () => held.to ?? list.scrollTop
        held.glide = glide({ top: () => list.scrollTop, setTop: (top) => put(top, 'held'), bottom: to, height: () => list.clientHeight, timing: SEND_GLIDE }, () => {
          held.glide = undefined
          held.landed = true
        })
      }
    }
    // Reading the layout above can clamp the scroll while the room is still short; put it back.
    else if (held.held && held.landed && Math.abs(list.scrollTop - held.to) > 1) put(held.to, 'held')
  }
  /** Brings a newly waiting card's buttons into view, letting go of the held message, unless the user scrolled away. */
  const showCard = () => {
    const list = listRef.current
    if (!list) return
    const { card, px } = cardBelow(list)
    if (!card || card === shownCard.current) return
    const brings = following.current || pin.current?.held || nextComes()
    // All in view: looked at again as the layout changes, since the words above it may still be typing out.
    if (brings && px <= 1) return
    shownCard.current = card
    if (!brings) return
    nextCardUntil.current = -Infinity
    unpin()
    following.current = true
  }
  /**
   * A card was just answered in this window. Pressing its button let go of the view, as any press on the transcript
   * does, so the next card would land out of sight: it's brought into view, until the user presses in the
   * transcript again or scrolls up (pressed, userScrolls). If they had scrolled up to read before answering, only for
   * a moment, so it doesn't pull them away later.
   */
  const answered = () => {
    nextCardUntil.current = heldAtPress.current || holder() !== 'reader' ? Infinity : performance.now() + NEXT_CARD_MS
  }
  /** Brings the card after it into view: the newest as showCard does, one between others by its nearest edge. */
  const nextCard = (card: HTMLElement) => {
    if (!nextComes()) return false
    stopGlide()
    if ([...(contentRef.current?.querySelectorAll(`[${WAITING_CARD}]`) ?? [])].at(-1) !== card) showNearest(card, true)
    return true
  }
  const follow = () => {
    keepRoom()
    showCard()
    if (gliding.current) glideNear()
    else if (shown.current) keepShown()
    else if (following.current) toBottom()
    measure()
    keepWindowSoon(true)
  }
  /**
   * While the transcript scrolls under a still pointer, a clear layer over its view takes the pointer (the shield):
   * each row sliding under it changed :hover, and the next scroll event's reads of the layout (the end, the jump
   * button's gap, the eye) restyled the transcript for it mid-frame, two thirds of plain scrolling's style work. One
   * layer switched on and off, not the rows: pointer-events set on the rows restyled every row each time it changed.
   * A sideways swipe over a code block or table that scrolls sideways is passed on to it (passSideways). Not while a
   * button is down (a text selection being dragged keeps its events) or the pointer just moved
   * (it's on its way to something); back SCROLL_HOVER_MS after the last scroll, or at once when the pointer moves.
   */
  const hover = useRef({ timer: 0, at: 0, moved: -Infinity, pressed: false, unpress: null as (() => void) | null, view: -1, rescue: null as { x: number; y: number } | null })
  const shieldRef = useRef<HTMLDivElement>(null)
  // The shield's timer and a press's window listeners live as long as the shield: cleared when it goes, so none fires
  // into a view that's gone (or a test that has finished). One function for the view's life, so React only calls its
  // cleanup when the shield leaves, never on a render.
  const [shieldMounted] = useState(() => (el: HTMLDivElement | null) => {
    shieldRef.current = el
    return () => {
      const h = hover.current
      window.clearTimeout(h.timer)
      h.timer = 0
      h.unpress?.()
      shieldRef.current = null
    }
  })
  const holdHover = () => {
    const shield = shieldRef.current
    const list = listRef.current
    const h = hover.current
    const now = performance.now()
    // A finger hovers nothing, and the layer would take a tap made just as a flick stops.
    if (BY_FINGER || !shield || !list || h.pressed || now - h.moved < SCROLL_HOVER_MS) return
    h.at = now
    if (h.timer) return
    // As tall as the view inside its padding, set when that changes: any taller and it would add room to scroll into.
    if (h.view !== list.clientHeight) {
      h.view = list.clientHeight
      const pad = getComputedStyle(list)
      const px = `${Math.max(0, h.view - (parseFloat(pad.paddingTop) || 0) - (parseFloat(pad.paddingBottom) || 0))}px`
      Object.assign(shield.style, { height: px, marginBottom: `-${px}` })
    }
    shield.style.pointerEvents = 'auto'
    const done = () => {
      const wait = h.at + SCROLL_HOVER_MS - performance.now()
      h.timer = wait > 0 ? window.setTimeout(done, wait) : 0
      if (!h.timer) releaseHover()
    }
    h.timer = window.setTimeout(done, SCROLL_HOVER_MS)
  }
  const releaseHover = () => {
    const h = hover.current
    window.clearTimeout(h.timer)
    h.timer = 0
    if (shieldRef.current?.style.pointerEvents) shieldRef.current.style.pointerEvents = ''
  }
  /** A press: rows take the pointer again at once, and it keeps them while it lasts. */
  const pressed = (e: ReactPointerEvent<HTMLElement>) => {
    const h = hover.current
    heldAtPress.current = holder() !== 'reader' || nextComes()
    nextCardUntil.current = -Infinity
    // Pressed on a row the pointer went through as the scroll stopped: its click is passed on to that row (clicked).
    h.rescue = h.timer && e.target === shieldRef.current ? { x: e.clientX, y: e.clientY } : null
    releaseHover()
    if (h.pressed) return
    h.pressed = true
    const up = () => {
      h.pressed = false
      h.unpress = null
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
    h.unpress = up
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
  }
  /** The click of a press that landed on the transcript itself while its rows ignored the pointer, given to the row. */
  const clicked = (e: ReactMouseEvent<HTMLElement>) => {
    const at = hover.current.rescue
    hover.current.rescue = null
    if (!at || e.target !== e.currentTarget) return
    const el = document.elementFromPoint(at.x, at.y)
    if (!el || el === e.currentTarget || !contentRef.current?.contains(el)) return
    // The click itself is the init: its position, keys, button and count (a click bubbles and can be cancelled).
    el.dispatchEvent(new MouseEvent('click', e.nativeEvent))
  }
  /**
   * A sideways wheel or swipe that reached the transcript itself because its rows ignored the pointer: given to the
   * code block or table under the pointer, as it would have gone with the rows taking it, for the rest of that swipe.
   */
  const sideways = useRef<{ el: HTMLElement; at: number } | null>(null)
  const passSideways = (e: ReactWheelEvent<HTMLElement>) => {
    if (e.target !== shieldRef.current || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const now = performance.now()
    let to = sideways.current
    if (!to || now - to.at > SCROLL_HOVER_MS) {
      sideways.current = null
      const content = contentRef.current
      if (!hover.current.timer || !content) return
      releaseHover()
      const under = document.elementFromPoint(e.clientX, e.clientY)
      let el = under instanceof HTMLElement && content.contains(under) ? under : null
      while (el && el !== content && el.scrollWidth <= el.clientWidth) el = el.parentElement
      if (!el || el === content) return
      to = sideways.current = { el, at: now }
    }
    to.at = now
    to.el.scrollLeft += e.deltaX
  }
  const pointerMoved = (e: ReactPointerEvent<HTMLElement>) => {
    // A move of the pointer itself, not one the browser makes up for what slid under it.
    if (!e.movementX && !e.movementY) return
    hover.current.moved = performance.now()
    if (hover.current.timer) releaseHover()
  }
  const scrolled = () => {
    const list = listRef.current
    if (!list) return
    holdHover()
    recordScroll(workFolder.debugMode === true, chat.id, send)
    const top = list.scrollTop
    const end = list.scrollHeight - list.clientHeight
    // At the bottom means at the end of what scrolls, the room under a held message included: in the room the view
    // is still above where following would put it, so it follows only once it's down there.
    const atBottom = end - top <= FOLLOW_PX
    // A move up is the user's doing (output only grows), unless it's a clamp to the end from what's below getting
    // shorter: it lets go even within FOLLOW_PX, or the next delta snaps a small trackpad step back down.
    const clamped = top >= end - 1
    const moved = top - lastTop.current
    const wentUp = moved < -0.5 && !clamped
    const wentDown = moved > 0.5
    const held = pin.current
    // Once the held message is in place, Kothar moves the view only where it notes it (lastTop): any other move is the
    // user's, even with no wheel, key or press before it (a dragged scrollbar), and lets go of it, so the next layout
    // change doesn't put the view back.
    if (held?.held && held.landed && (wentUp || wentDown)) held.held = false
    // And while the glide to it is still on its way, if a press on the transcript is held: a scrollbar grabbed before
    // Enter went down drags with no new press, and each step of the glide pulled the view back to the message. Only
    // then: Safari applies a wheel turned just before Enter after the send's jump, and that send must still land.
    else if (held?.held && held.glide && hover.current.pressed && !clamped && Math.abs(moved) > 1) letGo()
    // The view is where Kothar last put it: a browser reports a scroll on the next frame, before that frame's layout,
    // so output that went in since (a plan card, a subagent's report) can sit far below it already. That's not the user
    // leaving the bottom; the layout about to be reported follows it down.
    const ours = Math.abs(moved) <= 0.5
    if (!ours) {
      // As with the held message, a message a reveal brought into view: a move that isn't Kothar's lets go of it.
      letGoOfShown()
      movedAt.current = performance.now()
      browserEnd.current = Math.abs(end - top) <= 1 ? top : null
    }
    lastTop.current = top
    if (atBottom) jumping.current = false
    if (held?.held && !held.landed && held.to !== undefined && Math.abs(top - held.to) <= 1) held.landed = true
    // Only while nothing of Kothar's holds the view: following the bottom, or the reader's.
    if (['follow', 'reader'].includes(holder())) {
      // A move up right after answering a card, with no wheel, key or press since (those end nextComes), isn't the user's
      // either: the card folded away, the browser clamped the view to the shorter end, and more output went in before
      // that scroll was reported.
      // After a push up, still at the end isn't back at it: Safari eases a key's or a wheel's scroll in, and its first
      // step, a pixel, reads as a clamp. Following again then, the next line of output stopped that scroll there.
      following.current = atBottom ? !wentUp && (following.current || !pushedUp.current || wentDown) : following.current && (ours || nextComes())
      // Following, and the view is where Kothar put it, yet above the end: a layout read between two renders (a reply's
      // end trading its Working… row for its own foot) clamped it to a moment's shorter end, and what's below grew
      // back with no resize left to report. Put back now, before this frame is drawn, not a line low for a frame.
      if (following.current && ours && end - top > 1) toBottom()
    }
    if (recording()) note('scroll', { top, end, ours, wentUp, holder: holder(), following: following.current })
    measure()
    keepWindowSoon(false)
    seeEye()
  }
  /**
   * Back to the end if a row's size, reported after layout, left the view short of it while following, where Kothar
   * put it (chat/row-heights.ts onRowsResized: the transcript can end the frame as tall as before, so only the row
   * reports). Nothing else: the rest of follow() runs on the transcript's own reports.
   */
  const stick = () => {
    const list = listRef.current
    if (!list || holder() !== 'follow') return
    const top = list.scrollTop
    if (list.scrollHeight - list.clientHeight - top > 1 && Math.abs(top - lastTop.current) <= 0.5) toBottom()
  }
  /**
   * The row the reader's eye is on (the first reaching into the view), how far below the view's top its top was, and
   * where the view was then. Kept there when a row above it changes size with nothing else moving the view (keepEye).
   */
  const eye = useRef<{ node: HTMLElement; y: number; top: number } | null>(null)
  const seeEye = () => {
    const list = listRef.current
    const rows = contentRef.current?.children
    if (!list || !rows) return
    const top = list.scrollTop
    const node = firstInView(list, rows)
    eye.current = node ? { node, y: exactTopIn(list, node) - top, top } : null
  }
  /**
   * Back to the row the reader's eye is on, if a row above it changed size while nothing moved the view (the list
   * doesn't anchor its scroll, [overflow-anchor:none]). A row skipping drawing off screen takes its kept height
   * (chat/row-heights.ts); one drawn again as it nears the view at a different height (drawn at another width since,
   * say) moved everything below it, and on a flick up the view went down a row's difference at a time, against the
   * flick. Put back before the frame is drawn. Not while Kothar holds the view (following, a glide, a jump, a message
   * held or shown): those place it themselves.
   */
  const keepEye = () => {
    const list = listRef.current
    const at = eye.current
    const ours = holder() === 'reader'
    if (recording() && list && at?.node.isConnected) {
      const moved = exactTopIn(list, at.node) - at.top - at.y
      if (moved) note('eye', { moved, holder: holder(), top: list.scrollTop, seenAt: at.top })
    }
    if (list && at?.node.isConnected && ours && Math.abs(list.scrollTop - at.top) <= 0.5) {
      const moved = exactTopIn(list, at.node) - at.top - at.y
      if (Math.abs(moved) >= halfDevicePx()) {
        put(list.scrollTop + moved, 'eye')
        // A page going in above keeps its row in place by how far that row moved since: this is put back already.
        const kept = anchor.current
        if (kept?.node.isConnected) kept.top = exactTopIn(list, kept.node)
      }
    }
    seeEye()
  }
  /**
   * The user took the view: the held message is let go of, and if the glide that brings it to the top is still on its
   * way, it stops where it is, so it can't carry the view past where they move it.
   */
  const letGo = () => {
    const held = pin.current
    if (!held?.held) return
    held.held = false
    held.glide?.()
    held.glide = undefined
  }
  /** Which way a key scrolls the transcript, as a wheel's deltaY; 0 when it doesn't, or goes to what it's pressed in. */
  const keyScrolls = (e: KeyboardEvent<HTMLElement>) => {
    const { key } = e
    if (!UP_KEYS.test(key) && !(key === ' ' && e.shiftKey)) return DOWN_KEYS.test(key) ? 1 : 0
    return keepsKey(e) || !e.currentTarget.contains(e.target as Node) ? 0 : -1
  }
  const userScrolls = (deltaY = 0) => {
    const list = listRef.current
    stopGlide()
    letGo()
    // Scrolling up to read: the card after the one they answered no longer comes into view by itself.
    if (deltaY < 0) nextCardUntil.current = -Infinity
    if (deltaY) pushedUp.current = deltaY < 0
    // A step up (wheel, trackpad or key) lets go at once, before output arriving ahead of its scroll event pulls it back.
    if (deltaY < 0 && list?.scrollTop) following.current = false
    // After a stop, the room still in view goes once the user scrolls on down at the end: the view eases to the transcript.
    const room = roomRef.current
    if (deltaY > 0 && stopped && pin.current && list && room && list.scrollHeight - list.scrollTop - list.clientHeight <= 1) letRoomGo(list, room)
  }

  // The loaded parts of a long chat (state.ts): the latest part, from `from` to the log's end, and while the view is
  // far back, a window before it. The view keeps KEEP_VIEWS screens loaded around it and lets go of the rest, which
  // leaves empty space of the height it had (chat/transcript-window.ts). Each page is asked for once (by where the part
  // it joins starts or ends); the view stays on the row it shows while a page or the loading row goes in above it.
  const from = chat.from ?? 0
  const windowPart = chat.window
  const firstFrom = windowPart?.from ?? from
  const windowEnd = windowPart ? endOf(windowPart) : undefined
  // What was let go of, by how tall it was, and an entry's height on average, for parts never measured.
  const [gone, setGone] = useState<Gone[]>([])
  const [entryPx, setEntryPx] = useState(ENTRY_PX)
  const abovePx = Math.round(pxIn(gone, 0, firstFrom))
  const aboveFrom = gone.find((r) => r.from < firstFrom)?.from ?? firstFrom
  const gapPx = windowEnd === undefined ? 0 : Math.max(1, Math.round(pxIn(gone, windowEnd, from) + unmeasured(gone, windowEnd, from) * entryPx))
  const [askedBefore, setAskedBefore] = useState<number>()
  const [askedAfter, setAskedAfter] = useState<number>()
  // The row kept in place while what's above it changes, where it was, and which log entry it shows: a row moving from
  // the latest part into the window (what's below let go of) is drawn as a new element, found again by that.
  const anchor = useRef<Anchor | null>(null)
  // The entry a jump far back lands on: the view goes to it once its page is in.
  const landing = useRef<number | null>(null)
  // A reveal waiting for the page about its message (search.tsx's Reveal): shown once the page is in.
  const revealing = useRef<Reveal | null>(null)
  const loadingOlder = askedBefore === firstFrom && firstFrom > 0
  // While replies stream, a page of older messages is drawn a few rows a frame, the rows nearest the view first, so it
  // never holds up a scroll for one long draw (it drew as one task of 60-80 ms); while quiet, it went in as a
  // transition, which React draws between frames already (connection.ts). `held` is how many of the front part's
  // first items aren't drawn yet; a page in front adds its items to it, and anything else that changes where the part
  // starts (another chat, a jump, letting go of the front) draws everything at once.
  const frontPart = windowPart ? 'window' : 'tail'
  const frontShift = (windowPart ? windowPart.shift : chat.shift) ?? 0
  const [front, setFront] = useState(() => {
    const opening = BY_FINGER && !windowPart
    return { chatId: chat.id, part: frontPart, shift: frontShift, held: opening ? chat.items.length : 0, opening }
  })
  let held = front.held
  if (front.chatId !== chat.id || front.part !== frontPart || front.shift !== frontShift) {
    const added = front.chatId === chat.id && front.part === frontPart ? frontShift - front.shift : 0
    held = added > 0 && (held > 0 || streamingNow()) ? held + added : 0
    setFront({ chatId: chat.id, part: frontPart, shift: frontShift, held, opening: false })
  }
  // The chat's own first rows are still going in (OPENING_ROWS).
  const opening = front.opening && held > 0
  const touchStep = held && held === chat.items.length ? FIRST_STEP : TOUCH_STEP
  // The page asked for each way and not in what's drawn yet (PageAsked). One at a time each way: a page that has come in is drawn as a
  // transition (connection.ts), which a fling's scrolling puts off, and meanwhile what's drawn still showed the empty
  // space it was asked for. A fast fling down asked 16–23 times, a few rows further on each time, and each answer
  // started the waiting draw again, so for ~45 frames nothing was in view. One that never comes (the connection
  // dropped and came back) stops counting after PAGE_WAIT_MS.
  const pageAsked = useRef<{ before?: PageAsked; after?: PageAsked }>({})
  const waitingFor = (way: 'before' | 'after') => {
    const asked = pageAsked.current[way]
    return !!asked && asked[0] === (chat.paged?.[way] ?? 0) && performance.now() - asked[1] < PAGE_WAIT_MS
  }
  const askPage = (way: 'before' | 'after', entry: number) => {
    pageAsked.current[way] = [chat.paged?.[way] ?? 0, performance.now(), entry]
    if (shown.current) shown.current.settling = true
    send({ type: 'chat.history', chatId: chat.id, [way]: entry } as ClientMessage)
  }
  /**
   * The page after the window, or the one a jump far back asked for, isn't wanted any more: still on its way, it's let
   * by when it comes. It would show as a window far from the view, and every page from there to the latest part was
   * then loaded, one after another.
   */
  const skipPage = () => {
    const asked = pageAsked.current.after
    if (asked?.[0] !== (chat.paged?.after ?? 0)) return
    pageAsked.current.after = undefined
    setAskedAfter(undefined)
    props.skip?.(chat.id, asked[2])
  }
  /** Going to the latest output: a jump far back still waiting for its page is off, and a window far back goes. */
  const leaveFarBack = () => {
    skipPage()
    landing.current = null
    revealing.current = null
    if (windowPart && windowEnd !== undefined) props.unload?.(chat.id, windowPart.from, windowEnd)
  }
  const loadOlder = () => {
    const list = listRef.current
    if (firstFrom === 0 || opening || askedBefore === firstFrom || !connected || waitingFor('before')) return
    const node =
      list?.querySelector<HTMLElement>('[data-item-kind="user"],[data-item-kind="report"]') ??
      list?.querySelector<HTMLElement>('[data-item-kind]')
    anchor.current = node && list ? anchorAt(list, node) : null
    setAskedBefore(firstFrom)
    askPage('before', firstFrom)
  }
  /**
   * The page after the window, or the page about `entry` in place of it (a jump far back). Each is asked for once,
   * and only once the page asked for before it is in what's drawn, unless `again`: a reveal asks again for a page it
   * asked for before, which may have been let go of since, and takes the place of another still on its way.
   */
  const loadAfter = (entry: number, again = false) => {
    if (!connected || (!again && askedAfter === entry)) return
    if (waitingFor('after') && (!again || pageAsked.current.after![2] === entry)) return
    if (again) skipPage()
    setAskedAfter(entry)
    askPage('after', entry)
  }
  // While a page is still on its way, the view lands where it is now if that page holds it, or asks again from there
  // once it's in.
  const jumpTo = (entry: number, again = false) => {
    landing.current = entry
    following.current = false
    loadAfter(entry, again)
  }
  // About how tall a page is: what the first page drew, then what each page loaded in front added.
  const pagePx = useRef(0)
  // What the rows of a page drawn in a few at a time have moved the view by so far, the frame drawing the next few, and
  // how many items stay held after it (set below, where the rows are).
  const pageMoved = useRef(0)
  const heldFrame = useRef(0)
  // When the user last touched or scrolled the transcript (MOVING_MS).
  const movedAt = useRef(-Infinity)
  const heldStep = useRef<(n: number, rows: number) => number>(() => 0)
  // Whether what's loaded has been checked since the chat opened.
  const opened = useRef(false)
  /** The first row in view, kept in place while what's above it changes. */
  const viewAnchor = (list: HTMLElement, rows: HTMLElement[]) => {
    const node = firstInView(list, rows)
    anchor.current = node ? anchorAt(list, node) : null
  }
  /** Loads what's near the view and lets go of what's far from it, as plan() says, one step at a time. */
  const keepWindow = () => {
    const list = listRef.current
    const content = contentRef.current
    const unload = props.unload
    // Not while a page's rows are still being drawn in: the loaded edge isn't where it will be.
    if (!list || !content || held) return
    const els = [...content.querySelectorAll<HTMLElement>('[data-part]')]
    // A row's top margin comes from its classes: read once per kind of row, not once per row each time.
    const margins = new Map<string, number>()
    const margin = (el: HTMLElement) => {
      let px = margins.get(el.className)
      if (px === undefined) margins.set(el.className, (px = parseFloat(getComputedStyle(el).marginTop) || 0))
      return px
    }
    // Each row's place is read only if plan() asks for it, once: it reads the loaded edges and a few rows near the view,
    // so a step no longer reads every loaded row (topIn was plain scrolling's costliest function on a long chat).
    const rows = els.map((el, i): RowBox => {
      const turn = el.dataset.turn === undefined ? undefined : Number(el.dataset.turn)
      let top: number | undefined
      let bottom: number | undefined
      return {
        ...(turn !== undefined && { turn }),
        part: el.dataset.part === 'window' ? 'window' : 'tail',
        get top() {
          return (top ??= topIn(list, el))
        },
        get bottom() {
          return (bottom ??= this.top + el.offsetHeight)
        },
        get boxTop() {
          return turn !== undefined || i === 0 ? this.top - margin(el) : this.top
        },
      }
    })
    const aboveEl = content.querySelector<HTMLElement>('[data-gone="above"]')
    const gapEl = content.querySelector<HTMLElement>('[data-gone="gap"]')
    if (!pagePx.current) pagePx.current = content.offsetHeight
    const move = plan({
      pagePx: pagePx.current,
      top: list.scrollTop,
      view: list.clientHeight,
      rows,
      rowGap: parseFloat(getComputedStyle(content).rowGap) || 0,
      ...(aboveEl && { above: { top: topIn(list, aboveEl), px: abovePx, from: aboveFrom } }),
      ...(gapEl && { gap: { top: topIn(list, gapEl), px: gapPx } }),
      // A glide is on its way to the bottom: as good as following, so nothing is loaded for the places it passes.
      following: following.current || !!gliding.current,
      asked: { ...(askedBefore !== undefined && { before: askedBefore }), ...(askedAfter !== undefined && { after: askedAfter }) },
      ...(windowPart && windowEnd !== undefined && { window: { from: windowPart.from, to: windowEnd } }),
      tailFrom: from,
      end: endOf(chat),
      tailKeep: TAIL_KEEP,
    })
    if (!move) return
    if (move.kind === 'older') return loadOlder()
    if (move.kind === 'newer') return loadAfter(move.after)
    if (move.kind === 'jump') return jumpTo(move.after)
    if (!unload || move.px < 0) return
    if (move.where === 'above') viewAnchor(list, els)
    setGone((before) => withGone(before, { from: move.from, to: move.to, px: move.px }))
    setEntryPx((px) => Math.round((px * 3 + move.px / Math.max(1, move.to - move.from)) / 4))
    unload(chat.id, move.from, move.to)
  }
  // Checked as the view moves a quarter screen, and at most a few times a second as the layout changes.
  const keptAt = useRef({ top: -Infinity, time: -Infinity })
  const keepWindowSoon = (layout: boolean) => {
    const list = listRef.current
    if (!list) return
    const now = performance.now()
    const moved = Math.abs(list.scrollTop - keptAt.current.top) > list.clientHeight / 4
    if (!moved && !(layout && now - keptAt.current.time > 250)) return
    keptAt.current = { top: list.scrollTop, time: now }
    keepWindow()
  }
  // For effects and observers that run on fewer changes than these do.
  const latest = useRef({ loadOlder, entries: chat.entries, follow, stick, keepEye, keepShown, takeTo, showNearest, answered, nextCard, jumpTo, skipPage, window: windowPart, keepWindow })
  // oxlint-disable-next-line react/refs -- the latest values, for the effects and observers below
  latest.current = { loadOlder, entries: chat.entries, follow, stick, keepEye, keepShown, takeTo, showNearest, answered, nextCard, jumpTo, skipPage, window: windowPart, keepWindow }

  // The loading row, a page or letting go of what's far above changed what's above the view: scroll by what it moved
  // the row in view. A jump far back that landed goes to its message instead. Then the next step, if one is due (each
  // step changes what's loaded, which runs this again, until nothing is due).
  useLayoutEffect(() => {
    const list = listRef.current
    const content = contentRef.current
    const row = landing.current !== null && content ? messageRow(content, landing.current) : undefined
    const kept = anchor.current
    if (kept && content) kept.node = anchorNode(content, kept)
    if (list && row) {
      // A reveal's message lands centred, as one already loaded would show; the reveal below highlights it.
      // Its page is drawn a few rows a frame, the nearest first: it's held centred while the rest go in around it.
      const centred = revealing.current?.entry === landing.current
      landing.current = null
      anchor.current = null
      if (centred) shown.current = { node: row, until: performance.now() + FLASH_MS, offset: centreOffset(list, row), settling: true }
      put(centred ? centreTop(list, row) : Math.max(0, topIn(list, row) - PIN_TOP_PX), 'landing')
    } else if (latest.current.keepShown()) {
      // A revealed message: rows drawn or let go of around it don't move it. The row a page on its way was asked from is
      // noted where it is now, for a user who moves away before that page is in.
      if (list && kept?.node.isConnected && (loadingOlder || held)) kept.top = exactTopIn(list, kept.node)
      else anchor.current = null
    } else if (list && kept?.node.isConnected) {
      const moved = exactTopIn(list, kept.node) - kept.top
      if (Math.abs(moved) >= halfDevicePx()) put(list.scrollTop + moved, 'anchor')
      // A page that went in front: about this tall, once all its rows are drawn. The chat's own first rows aren't one:
      // counted as a page, they made it look short, and the next was asked for late, in the middle of a flick.
      if (!loadingOlder && !front.opening) pageMoved.current += Math.max(0, moved)
      if (!loadingOlder && !held) {
        if (pageMoved.current > list.clientHeight) pagePx.current = pageMoved.current
        pageMoved.current = 0
      }
      kept.top = exactTopIn(list, kept.node)
      // Kept while a page's rows are still being drawn in above it.
      if (!loadingOlder && !held) anchor.current = null
    }
    // The next few rows of a page next frame; what's loaded is checked once they're all in.
    if (held) {
      heldFrames.cancel(heldFrame.current)
      const step = () => {
        const moving = opening && !!list && performance.now() - movedAt.current < MOVING_MS
        if (moving && list.scrollTop > NEAR_VIEWS * list.clientHeight) return void (heldFrame.current = heldFrames.request(step))
        const more = (rows: number) => {
          const next = heldStep.current(held, rows)
          setFront((f) => (f.held === held ? { ...f, held: next } : f))
        }
        // The row in view stays put, scrolled up by now or not. (A page that came in has its own, from when it was asked for.)
        if (opening && list && content) viewAnchor(list, [...content.querySelectorAll<HTMLElement>('[data-part]')])
        // Each word streaming in would start a transition again, which could keep it from ever landing.
        if (opening && !moving && !streamingNow()) startTransition(() => more(touchStep))
        else more(HELD_ROWS)
      }
      heldFrame.current = heldFrames.request(step)
      return
    }
    // A chat just opened: checked once its first frame is drawn, when the layout is done already. Checked here, reading
    // where its rows sit made the browser lay the whole chat out a frame early, and again once the rest had drawn.
    if (!opened.current) {
      opened.current = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const frame = requestAnimationFrame(() => void (timer = setTimeout(() => latest.current.keepWindow())))
      return () => {
        cancelAnimationFrame(frame)
        clearTimeout(timer)
      }
    }
    latest.current.keepWindow()
  }, [firstFrom, windowEnd, from, loadingOlder, held, opening, front.opening, touchStep])

  // Opened from a message match in the search palette: show that message instead of the bottom, loading the page
  // about it first (in place of the window) if it isn't loaded.
  // A reveal for the chat that's open already (a message an extension's panel quotes, say) shows at once.
  const [revealAsked, setRevealAsked] = useState(0)
  useEffect(() => onReveal(() => setRevealAsked((n) => n + 1)), [])
  useLayoutEffect(() => {
    // A new one takes the place of one still waiting for its page.
    const reveal = takeReveal(chat.id) ?? revealing.current
    revealing.current = null
    const list = listRef.current
    if (!reveal || !list) return
    // In a chat still filling in, its message may not be drawn yet: once it has.
    if (opening) return void (revealing.current = reveal)
    const part = latest.current.window
    const partEnd = part && endOf(part)
    const inWindow = part && reveal.entry !== undefined && reveal.entry >= part.from && reveal.entry < partEnd!
    if (reveal.entry !== undefined && reveal.entry < from && !inWindow) {
      // Asked for again even if it was before: that page may have been let go of since (the ↓ button, a message sent).
      if (!connected) return
      revealing.current = reveal
      following.current = false
      return latest.current.jumpTo(reveal.entry, true)
    }
    // Loaded already, so a jump still waiting for its page is off.
    if (landing.current !== null) latest.current.skipPage()
    landing.current = null
    const { entries } = latest.current
    // A match's place among the matches loaded: the window's come first.
    const nth = (r: Extract<Reveal, { query: string }>) =>
      r.entry === undefined || !entries
        ? r.nth
        : inWindow
          ? localNth(part.entries, part.from, r)
          : (part ? localNth(part.entries, part.from, { ...r, entry: partEnd! }) : 0) + localNth(entries, from, r)
    const asked = !('query' in reveal) ? reveal : { ...reveal, nth: nth(reveal) }
    if (!revealIn(list, asked, bring)) return
    measure()
    // The view is keyed by chat id (main.tsx); it runs again when a page it asked for lands: in front of the window,
    // in place of it, or behind it (windowEnd: a message just past the window's end leaves where it starts alone).
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- measure and bring read only the layout and refs, at the moment they're called
  }, [chat.id, from, windowPart?.from, windowEnd, revealAsked, opening])

  /**
   * The transcript's one follower, set up once on the scrolling list (its content's ref is attached first). It keeps
   * the held message's room, brings a new waiting card into view, follows the bottom and places the jump button
   * whenever the layout changes: the list or the content resizing (a streamed reply growing, an image loading, the
   * window), or a row coming or going, which can leave the content's size as it was while it's shorter than the view.
   * A ResizeObserver reports after layout, so following there reads no stale layout, and once a frame however many
   * chunks arrived; a render that changes nothing on screen (most streamed chunks) does no layout work at all.
   */
  const watchList = useCallback((list: HTMLDivElement | null) => {
    listRef.current = list
    const content = contentRef.current
    if (!list || !content) return
    // Back from behind the Inbox (main.tsx): out of sight the list had no size, so some browsers forgot where it was.
    if (!following.current) put(lastTop.current, 'back')
    // Rows came or went since the last report: the content is watched again, so the observer reports on it after the
    // next layout even if its size stayed the same (a new watch always reports once).
    let rowsChanged = false
    const resized = new ResizeObserver(() => {
      rowsChanged = false
      if (recording()) note('resize', { top: list.scrollTop, height: list.scrollHeight, view: list.clientHeight })
      latest.current.follow()
      // A page too short to scroll can't be scrolled up to load more.
      if (list.scrollHeight <= list.clientHeight) latest.current.loadOlder()
    })
    resized.observe(list)
    resized.observe(content)
    // A row coming or going is followed once the browser has laid it out, in the same frame, before it's drawn. Followed
    // straight from here (a microtask right after React's commit), reading where rows sit made the browser style and
    // lay out the new rows on the spot, three times over as sending's commits landed: one long task, the moment Send
    // was pressed. Several commits in a frame are followed once.
    const rows = new MutationObserver(() => {
      if (rowsChanged) return
      rowsChanged = true
      resized.unobserve(content)
      resized.observe(content)
    })
    rows.observe(content, { childList: true })
    const stopRows = onRowsResized(() => {
      latest.current.keepEye()
      latest.current.stick()
    })
    const stopOwning = ownView(list, {
      show: (target, smooth) => latest.current.showNearest(target, smooth),
      to: (top, smooth) => latest.current.takeTo(list, () => top, smooth),
      answered: () => latest.current.answered(),
      next: (card) => latest.current.nextCard(card),
    })
    return () => {
      stopRecording()
      stopOwning()
      stopRows()
      gliding.current?.()
      gliding.current = null
      shown.current?.glide?.()
      shown.current = null
      pin.current?.glide?.()
      resized.disconnect()
      rows.disconnect()
      listRef.current = null
    }
  }, [])

  useEffect(() => {
    if (connected) send({ type: 'context.get', chatId: chat.id })
    // A page on its way when the connection dropped never comes.
    else pageAsked.current = {}
  }, [chat.id, connected, send])

  const archived = chat.archived
  const canChange = connected && chat.status === 'idle' && !archived
  const offers = engines.find((e) => e.id === chat.engine)
  const menu = useMemo(() => modelMenu(quiet, engines), [quiet, engines])
  const engineOff = !menu.runnable
  const noEngineOn = !engines.some((e) => e.enabled)
  const canSend = canChange && !engineOff
  const busy = chat.status !== 'idle'
  const asking = chat.status === 'waiting' || requests.length > 0
  const questionWaits =
    asking && (chat.items.some((i) => i.kind === 'question' && i.outcome === 'pending') || requests.some((r) => r.kind === 'question'))
  const steers = chat.steers === true
  const canQueue = connected && busy && !archived
  const showEngineNote = engineOff && !archived && chat.status === 'idle' && !viewOnly
  // What a waiting chat waits on when it isn't an approval or a question: the connection or the engine's service
  // (Reconnect holds the turn until it's back), or another wait the user can answer above the box.
  const waitsOn = waitsOnOf(chat)
  const reconnects = waitsOn === 'connection' || waitsOn === 'service'
  const canAttach = canSend || canQueue
  const { dragging, dropHandlers } = useFileDrop(canAttach, attach)
  const submit = (text: string, steer = false, own?: string[]) => {
    if (!canAttach || (text.trim() === '' && !pending.length)) return false
    const still = pending.find((p) => !uploadOf(p))
    if (still) {
      props.notify(notReadyText(still))
      return false
    }
    const attachments = pending.flatMap((p) => uploadOf(p) ?? [])
    const steering = steer && steers
    // draft: a refused message comes back (chat.refused), so nothing typed is lost.
    const message = { type: 'chat.send', chatId: chat.id, text, ...(attachments.length && { attachments }), ...(steering && { steer: true }), draft: true } as const
    // The computer says it's offline: the window holds the message and shows it queued, rather than handing it to a
    // socket that may not deliver it until the network's back (chat/outbox.ts). It goes once this window is back. One
    // too big to keep through a reload says so, never lost without a word.
    const holding = !isOnline()
    // It keeps the mode picked now (Plan first), which sending uses up. Unknown while the picker still shows another
    // chat's (stale); /usage takes none.
    const ui = props.extensionUi
    const known = ui?.chatId === chat.id && !ui.stale && !answeredByCard(text, attachments.length)
    const picked = known ? pickedOf(ui.toggles) : undefined
    // own: `/plan fix it` goes in Plan, whatever is picked.
    const modes = own ?? picked
    if (holding) {
      void outbox.hold({ ...message, ...(modes && { modes }) }).then((kept) => kept || props.notify(NOT_KEPT))
      turnOffModes(chat.id, picked ?? [], send)
    } else {
      // Picked for it here, as an older core takes only that.
      turnOnModes(chat.id, own, send)
      // Sent as it is, the core takes the mode picked; sent again after a dropped connection, it goes in this one.
      const sending = { ...message, ...(modes && { picked: modes }) }
      send(sending)
    }
    // Sending goes back to the latest output: a window far back is let go of, and whatever had the view lets go of
    // it: the ↓ button's glide, a message a bookmark, search or quote brought into view (held or still on its way), and
    // a jump far back still waiting for its page, which would otherwise pull the view back up when it lands.
    leaveFarBack()
    stopGlide()
    pushedUp.current = false
    if (answeredByCard(text, attachments.length)) {
      // A command answered by a card of its own (/usage): no message of the user's comes back to hold near the top,
      // so the view follows the bottom, where the card lands, above the message box.
      unpin()
      following.current = true
      toBottom()
    } else if (chat.status === 'idle' && !holding) {
      const users = listRef.current?.querySelectorAll('[data-part="tail"][data-item-kind="user"]').length ?? 0
      // The message comes back as the log's next entry: found by that, not by how many messages are drawn, which a
      // page of older ones loading in (or let go of) before it arrives changes.
      pin.current = { users, ...(chat.entries && { after: endOf(chat) }), held: true }
      following.current = false
    } else {
      unpin()
      following.current = true
      toBottom()
    }
    sent(pending)
    return true
  }
  const interrupt = async () => {
    if (chat.status !== 'stopping' && (await confirm(INTERRUPT_SEND_TEXT))) {
      send({ type: 'chat.interrupt', chatId: chat.id })
    }
  }
  const stop = async () => {
    if (chat.status !== 'stopping') return send({ type: 'chat.interrupt', chatId: chat.id })
    if (await confirm(FORCE_STOP_TEXT)) send({ type: 'chat.interrupt', chatId: chat.id, force: true })
  }
  const setModel = (key?: string, thinking?: ThinkingLevel) => {
    if (!key) return
    const { engine, model } = fromModelKey(key)
    // A new model keeps the chat's own thinking level only if it takes it; otherwise its list picks the level again.
    const takes = levelsOf(engines.find((e) => e.id === engine), model)
    const pinned = chat.thinking && takes.includes(chat.thinking) ? chat.thinking : undefined
    send({ type: 'chat.setModel', chatId: chat.id, engine, model, thinking: key === menu.value ? thinking : pinned })
  }
  const unarchive = () => send({ type: 'chat.archive', chatId: chat.id, archived: false })
  // The composer is memoized: its handlers keep their identity across draws (quiet.ts), and run the latest version.
  const steady = useSteady({ submit, interrupt, stop, setModel, attach, unattach, retry })
  const permissions = useMemo(
    () => ({
      above: line.slice(1),
      workFolder,
      manage: (profile: string) => openSettings(`permissions#${profile === 'custom' ? ANCHORS.profiles : settingAnchor('profile', profile)}`),
    }),
    [line, workFolder, openSettings],
  )
  // How many older items loaded pages put in front of the first one loaded; rows stay keyed from that one.
  const shift = chat.shift ?? 0
  const { revealOf, draftKey, draftRow, draftFrom } = useRevealNumbers(chat)
  // The same rows (and step lists) while the items are the same, so a streamed chunk redraws none of them.
  const rows = useMemo(() => foldSteps(chat.items, stepsShown, busy), [chat.items, stepsShown, busy])
  const windowRows = useMemo(() => (windowPart ? foldSteps(windowPart.items, stepsShown, false) : []), [windowPart, stepsShown])
  const messages = useMemo(
    () => [...windowRows, ...rows].flatMap((row) => ('item' in row && MESSAGE_KINDS.includes(row.item.kind) ? [row.item] : [])),
    [windowRows, rows],
  )
  // Only the loaded parts' count is known while other messages wait to load.
  const setSize = firstFrom > 0 || windowPart ? -1 : messages.length
  // Each message's place in the feed, counted once per change of the rows.
  const positions = useMemo(() => new Map(messages.map((item, i) => [item, i + 1])), [messages])
  const headerPanels = useMemo(
    () => (props.extensionUi?.chatId === chat.id ? props.extensionUi.panels.filter(isHeaderPanel) : NO_PANELS),
    [props.extensionUi, chat.id],
  )
  const dockPanel = useOpenDock(props.extensionUi?.chatId === chat.id ? props.extensionUi.panels : NO_PANELS, chat.id)
  // One right-hand column at a time: with the right sidebar docked in front, the dock waits out of sight.
  const dockHidden = useDock(chat.id).panel && !props.contextOverlay
  // A dock that fills the pane stops above the bars waiting on the user, so an approval is never covered.
  const bottomRef = useRef<HTMLDivElement>(null)
  const bottomPx = useHeight(bottomRef, asking || waits.length > 0)
  const failed = useFailedTurn(chat, accounts, offers, canSend && !viewOnly && !chat.queue.length && !chat.waits?.length, busy, connected, send, openSettings)
  // The transcript's rows are memoized (transcript-items.tsx, sameRow), so what they're given stays the same object
  // until it changes: chat names and which chats exist (not every streamed chunk), and a panel opener that's always
  // this render's.
  const { select } = props
  const chatList = JSON.stringify(props.chats.map((c) => [c.id, c.name]))
  const names = useMemo(() => new Map<string, string>(JSON.parse(chatList)), [chatList])
  const chatName = useCallback((chatId: string) => names.get(chatId) ?? chatId, [names])
  const openChat = useCallback((chatId: string) => (select && names.has(chatId) ? () => select(chatId) : undefined), [names, select])
  const openPanelNow = (extension: string, panel: string, action?: ExtensionAction) => {
    // The action first, so the panel draws what the note is about as it opens.
    if (action && connected) send({ type: 'extension.panel.action', chatId: chat.id, extension, panel, action })
    const placement = props.extensionUi?.panels.find((p) => p.extension === extension && p.id === panel)?.placement
    if (placement === 'popup') return openPopup(extensionTabId(extension, panel))
    if (placement === 'dock') return openDock(extensionTabId(extension, panel), chat.id)
    const tab = extensionTabId(extension, panel)
    // The tab shows in whichever sidebar the user keeps it, which opens.
    if (choosePanelTab(tab) === 'left') {
      if (!props.sidebarOpen) props.toggleSidebar()
    } else if (!props.contextOpen) props.toggleContext()
  }
  const panelOpener = useRef(openPanelNow)
  // oxlint-disable-next-line react/refs -- the latest value, for clicks after this render
  panelOpener.current = openPanelNow
  const openPanel = useCallback(
    (extension: string, panel: string, action?: ExtensionAction) => panelOpener.current(extension, panel, action),
    [],
  )
  const below = workingBelow(chat, props.chats)
  /** The one subagent it waits for, or the sidebar's list of them: opened, or with it open already, focus on the first. */
  const openBelow = () => {
    const first = below[0]!.id
    if (below.length === 1) return select?.(first)
    foldChat(chat.id, false)
    if (!props.sidebarOpen) return props.toggleSidebar()
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`nav [data-chat-id="${first}"]`)?.focus({ focusVisible: true }))
  }
  const rowChat = useRowChat(chat)
  const liveChat = useRef<ChatView | null>(chat)
  // oxlint-disable-next-line react/refs -- the chat as it is now, for clicks in rows that didn't redraw for it
  liveChat.current = chat
  const contextItems = props.contextStale ? undefined : props.contextItems
  const ui = props.extensionUi?.chatId === chat.id ? props.extensionUi : undefined
  // Each the same object while what it says is: a chat just opened shows the last chat's until its own arrive, nearly
  // always the same, and every row drew again for the new copy.
  const messageActions = useSameJson(ui?.messageActions ?? NO_ACTIONS)
  const messageDetails = useSameJson(ui?.messageDetails)
  const noteViews = useSameJson(ui?.noteViews)
  // Where a changes line's rows open: which extensions are on (by name) and the panels this chat has.
  const changeTargets = useSameJson({
    names: Object.fromEntries((props.extensions ?? []).map((e) => [e.id, e.name])),
    on: (props.extensions ?? []).filter((e) => e.enabled).map((e) => e.id),
    panels: (ui?.panels ?? NO_PANELS).map((p) => `${p.extension}/${p.id}`),
  })
  const detailViews = props.detailViews
  const rowSpace = viewOnly && space !== chat ? space : undefined
  const itemProps: ItemProps = useMemo(
    () => ({
      chat: rowChat,
      ...(failed && { failed }),
      ...(!reduceMotion && { revealOf }),
      contextItems,
      connected,
      send,
      messageActions,
      messageDetails,
      detailViews,
      noteViews,
      changeTargets,
      ...(rowSpace && { space: rowSpace, select }),
      chatName,
      openChat,
      openPanel,
    }),
    [rowChat, failed, reduceMotion, revealOf, contextItems, connected, send, messageActions, messageDetails, detailViews, noteViews, changeTargets, rowSpace, select, chatName, openChat, openPanel],
  )

  // The rows of the window and of the latest part, built again only when what they show changes: not on a streamed
  // chunk, which changes the draft alone. Only the latest part's new rows rise in: what a page brings back in front or
  // behind doesn't.
  const windowShift = windowPart?.shift ?? 0
  const windowEls = useMemo(
    () => windowRows.map((row) => transcriptRow(row, 'window', windowShift, positions, false, itemProps)),
    [windowRows, windowShift, positions, itemProps],
  )
  const tailEls = useMemo(() => rows.map((row) => transcriptRow(row, 'tail', shift, positions, enter, itemProps)), [rows, shift, positions, enter, itemProps])
  // The rows of a page still held back (above): the front part draws from the first row past them.
  const frontRows = windowPart ? windowRows : rows
  const firstRow = (n: number) => {
    const at = n ? frontRows.findIndex((row) => row.at >= n) : 0
    const first = at < 0 ? frontRows.length : at
    return opening ? Math.min(first, Math.max(0, frontRows.length - OPENING_ROWS)) : first
  }
  const shownFrom = firstRow(held)
  const shownWindowEls = windowPart && shownFrom ? windowEls.slice(shownFrom) : windowEls
  const shownTailEls = !windowPart && shownFrom ? tailEls.slice(shownFrom) : tailEls
  // So many more rows each step, nearest the view first: the items held after them.
  // oxlint-disable-next-line react/refs -- the latest rows, for the next frame's step
  heldStep.current = (n, more) => {
    const at = firstRow(n) - more
    return at <= 0 ? 0 : frontRows[at]!.at
  }

  // The waiting card sits above the message box, so Shift+Tab out of the box goes to it first.
  const backToCard = (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !e.shiftKey || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return
    if (!(e.target instanceof HTMLTextAreaElement) || !e.target.closest('[data-composer]')) return
    const card = waitingCard()
    if (!card) return
    e.preventDefault()
    focusCard(card)
  }

  return (
    // The column eases to a new width (styles.css [data-column]), except while Chat width's slider is dragged.
    <div
      className="flex min-h-0 flex-1"
      style={{ '--column': `${props.columnPx}px` } as CSSProperties}
      data-column
      data-column-live={columnLive ? '' : undefined}
    >
      {/* pane-edge: the sidebar's soft shade on the canvas's left edge (DESIGN.md → Surfaces). */}
      <div className="relative flex min-h-0 min-w-0 flex-1 pane-edge">
      <main
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        data-chat-pane
        {...dropHandlers}
        onKeyDown={(e) => tabPastFeed(e, contentRef.current, feedPlace)}
      >
        <div aria-live="polite" aria-atomic="true" className="sr-only" data-ask-announcement>
          <span key={said.n}>{said.text}</span>
        </div>
        <AnimatePresence>
          {dragging && (
            <m.div
              key="drop"
              className="pointer-events-none absolute inset-8 z-10 grid place-items-center rounded-lg border-2 border-dashed border-accent bg-bg/85 text-body text-muted"
              {...MOTION.fade}
            >
              {canAttach ? 'Drop files to attach' : "Files can't be attached here right now"}
            </m.div>
          )}
        </AnimatePresence>
        {/* Before the header, which it floats just under: it never moves the chat. */}
        <LostConnection show={props.lost === true} />
        <ChatHeader
          chat={quiet}
          line={line}
          folder={folder}
          chats={props.chats}
          items={props.contextStale ? undefined : props.contextItems}
          readOnly={archived}
          terminalErrors={props.terminalErrors}
          pickers={macPickers()}
          workFolder={workFolder}
          accounts={accounts}
          engineOff={engineOff}
          send={send}
          openSettings={openSettings}
          sidebarOpen={props.sidebarOpen}
          toggleSidebar={props.toggleSidebar}
          contextOpen={props.contextOpen}
          toggleContext={props.toggleContext}
          usage={usage}
          headerPanels={headerPanels}
          panelViews={props.panelViews}
          connected={connected}
          shieldShown={!showEngineNote && !viewOnly}
        />
        <FindInChat chatId={chat.id} connected={connected} send={send} listRef={listRef} contentRef={contentRef} />
        <div
          // Chrome's scroll anchoring would otherwise drag the view along with output added near the bottom. The
          // transcript never scrolls sideways (code blocks and tables scroll on their own), and a gutter on both
          // edges keeps the column centred under a visible scrollbar, in line with the composer below. No bounce at its
          // ends (overscroll-y-none): Chrome now gives inner scrollers the Mac's elastic overscroll, and at the bottom
          // each trackpad push stretched the transcript and sprang it back, a stutter while you read the newest reply.
          className="flex flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-y-none p-24 [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]"
          data-pane-x=""
          data-transcript-scroller=""
          // While the ↓ button shows, the transcript fades out under its lane rather than running behind it (styles.css).
          data-jump-lane={jumpShown || undefined}
          style={jumpShown ? ({ '--jump-lane': `${JUMP_LANE_PX}px` } as CSSProperties) : undefined}
          ref={watchList}
          onScroll={scrolled}
          onWheel={(event) => {
            recordScroll(workFolder.debugMode === true, chat.id, send)
            if (recording()) note('wheel', { dy: event.deltaY, mode: event.deltaMode })
            passSideways(event)
            userScrolls(event.deltaY)
          }}
          onTouchStart={() => {
            movedAt.current = performance.now()
            userScrolls()
          }}
          onKeyDown={(e) => userScrolls(keyScrolls(e))}
          // A press on the scrollbar (or anywhere in the transcript) takes over from the ↓ button's glide and the held
          // message's scroll to the top.
          onPointerDown={() => {
            stopGlide()
            letGo()
          }}
          onPointerDownCapture={pressed}
          onPointerMove={pointerMoved}
          onClick={clicked}
        >
          {/* Takes the pointer while the view scrolls (holdHover); otherwise lets it through. No height in the flow. */}
          <div ref={shieldMounted} className="pointer-events-none sticky top-0 z-30 shrink-0" aria-hidden="true" data-hover-shield="" />
          <div
            className="mx-auto flex w-full max-w-column flex-1 flex-col gap-10"
            ref={contentRef}
            role="feed"
            aria-label="Messages"
            aria-busy={busy}
            // The window lost Kothar: the reply streaming in has stopped, so its caret stops too (styles.css).
            data-disconnected={connected ? undefined : ''}
            onKeyDown={moveInFeed}
            onFocus={(e) => notePlace(e, feedPlace)}
            // Shows a reply's Copy and ⋯ while any of its rows is hovered (transcript-items.tsx, turnHover).
            onMouseOver={turnHover}
            onMouseOut={turnHover}
          >
            <ChatImages.Provider value={images}>
            <FileLinks.Provider value={fileLinks}>
            <StepsOpen.Provider value={stepsShown}>
              <ReportsOpen.Provider value={reportsShown}>
                {chat.items.length === 0 && !chat.draft && (
                  <EmptyChat
                    chatId={chat.id}
                    name={chat.name}
                    home={chat.extension === 'home'}
                    folder={folder}
                    connected={connected}
                    ask={(text) => {
                      send({ type: 'chat.send', chatId: chat.id, text })
                      focusMessageBox()
                    }}
                    cantRun={engineOff}
                    suggestions={
                      props.market && {
                        extensions: props.extensions ?? [],
                        communityExtensions: props.market.communityExtensions,
                        marketFailures: props.market.marketFailures,
                        offline: offline.offline,
                        connected,
                        send,
                      }
                    }
                  />
                )}
                {abovePx > 0 && <div className="shrink-0" style={{ height: abovePx }} aria-hidden="true" data-gone="above" />}
                {loadingOlder && (
                  // Out of sight for its first half second (styles.css .loading-later): most pages are in by then.
                  <div className="loading-later flex justify-center text-sm text-muted" data-loading-older>
                    <Dots label="Loading earlier messages" />
                  </div>
                )}
                <LiveChat.Provider value={liveChat}>
                <FeedSize.Provider value={setSize}>
                {windowPart && windowPart.items.length > 0 && shownWindowEls}
                {windowPart && <div className="shrink-0" style={{ height: gapPx }} aria-hidden="true" data-gone="gap" />}
                {shownTailEls}
                </FeedSize.Provider>
                </LiveChat.Provider>
                {/* No entering motion: the reply types itself in, and a rise moved its first line under the reader. */}
                {chat.draft && <StreamingText key={draftRow} name={draftKey} text={chat.draft} from={draftFrom} smooth={!reduceMotion} />}
                {/* At the foot for the whole turn, so nothing comes and goes there as text and steps take turns. */}
                {(chat.status === 'running' || chat.status === 'stopping') && <WorkingRow chat={chat} connected={connected} />}
                {below.length > 0 && <WaitingRow subagents={below} open={openBelow} connected={connected} />}
              </ReportsOpen.Provider>
            </StepsOpen.Provider>
            </FileLinks.Provider>
            </ChatImages.Provider>
          </div>
          <div ref={roomRef} className="shrink-0" aria-hidden="true" data-room />
        </div>
        <div ref={bottomRef} className="relative flex shrink-0 px-24 pb-16" data-pane-x="" onKeyDown={backToCard} data-toasts-above="">
          <div className="pointer-events-none absolute inset-x-24 bottom-full mx-auto flex max-w-column justify-end pb-12">
            <AnimatePresence>
              {jumpShown && (
                <Hint
                  key="jump"
                  text={
                    questionWaits
                      ? 'A question is waiting below'
                      : asking
                        ? 'A permission request is waiting below'
                        : 'Jump to the latest output'
                  }
                >
                  <m.button
                    className={`touch-hit pointer-events-auto grid size-32 place-items-center rounded-full border shadow-floating transition-colors ${
                      asking
                        ? 'border-amber bg-warning-bg text-amber hover:bg-raised'
                        : 'bg-panel text-muted hover:bg-raised hover:text-text'
                    }`}
                    aria-label={
                      questionWaits
                        ? 'Scroll to the question'
                        : asking
                          ? 'Scroll to the permission request'
                          : 'Scroll to bottom'
                    }
                    data-asking={asking || undefined}
                    onClick={() => {
                      const list = listRef.current
                      // Already on its way: a second click changes nothing.
                      if (gliding.current || !list) return
                      if (pin.current) pin.current.held = false
                      // Far back in a window: let go of it and go to the latest part, not through what's between.
                      const far = !!(windowPart && props.unload)
                      leaveFarBack()
                      if (reduceMotion) {
                        following.current = true
                        jumping.current = true
                        if (!far) toBottom()
                        return
                      }
                      // Glides down, speeding up then settling (chat/glide.ts); from a screen above the bottom when
                      // it's far. Following, which would snap there at once, takes over when it lands.
                      following.current = false
                      gliding.current = glide(
                        {
                          top: () => list.scrollTop,
                          setTop: (top) => put(top, 'glide'),
                          bottom: () => list.scrollHeight - list.clientHeight,
                          height: () => list.clientHeight,
                          ...(far && { ready: () => !contentRef.current?.querySelector('[data-gone="gap"]') }),
                        },
                        () => {
                          gliding.current = null
                          following.current = true
                          toBottom()
                          measure()
                        },
                      )
                    }}
                    {...MOTION.pop}
                  >
                    <LineIcon>
                      <path d="M8 2.5v11M3.5 9 8 13.5 12.5 9" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </LineIcon>
                  </m.button>
                </Hint>
              )}
            </AnimatePresence>
          </div>
          <ScrollbarRoom />
          <div className="min-w-0 flex-1">
            {archived && <ArchivedNote connected={connected} unarchive={unarchive} />}
            {showEngineNote && (
              <EngineNote
                chat={chat}
                offers={offers}
                noEngineOn={noEngineOn}
                modelLists={props.modelLists}
                extensions={props.extensions}
                connected={connected}
                send={send}
                openSettings={openSettings}
              />
            )}
            {/* Not while the window has lost Kothar (what it knew of the network is stale, and the top says so), nor
                while Reconnect's own bar above the box says what the turn waits for: one line, not two. */}
            {connected && !reconnects && <OfflineNote chat={chat} offline={offline} held={heldSends.length > 0} />}
            {!archived && !viewOnly && <MissingFolders chatId={chat.id} items={contextItems} connected={connected} send={send} />}
            <QueuedMessages chat={chat} connected={connected} send={send} offline={offline} held={heldSends} unhold={outbox.drop} />
            {heldSends.length > 0 && <HeldLine offline={offline} />}
            {requests.length > 0 && <WorkerRequests requests={requests} connected={connected} send={send} />}
            {waits.length > 0 && <Waits chat={chat} waits={waits} connected={connected} send={send} />}
            {viewOnly && !archived && (
              <WorkerBar
                chat={chat}
                parentName={props.chats.find((c) => c.id === chat.parentId)?.name ?? 'another chat'}
                model={runName(engines, chat.run)}
                busy={busy}
                connected={connected}
                stop={stop}
              />
            )}
            {!showEngineNote && !viewOnly && (
              <QuoteSelection within={listRef} enabled={canAttach} quote={quoteNow} />
            )}
            {!showEngineNote && !viewOnly && (
              <Composer
                quoteRef={quoteRef}
                key={`${chat.id}:${offered}`}
                chat={quiet}
                connected={connected}
                pending={pending}
                unattach={steady.unattach}
                attach={steady.attach}
                retry={steady.retry}
                canSend={canSend}
                canQueue={canQueue}
                canChange={canChange}
                steers={steers}
                questionWaits={questionWaits}
                waitsOn={waitsOn}
                menu={menu}
                setModel={steady.setModel}
                stop={steady.stop}
                submit={steady.submit}
                interrupt={steady.interrupt}
                toggles={props.extensionUi?.chatId === chat.id ? props.extensionUi.toggles : undefined}
                togglesStale={props.extensionUi?.stale || props.extensionUi?.chatId !== chat.id}
                permissions={permissions}
                send={send}
                commands={engineCommands(engines.find((e) => e.id === (chat.run?.engine ?? chat.engine)))}
              />
            )}
          </div>
          <ScrollbarRoom />
        </div>
      </main>
      <AnimatePresence initial={false}>
        {dockPanel && (
          <ExtensionDock
            key={extensionTabId(dockPanel.extension, dockPanel.id)}
            chatId={chat.id}
            panel={dockPanel}
            panelViews={props.panelViews}
            connected={connected}
            send={send}
            hidden={dockHidden}
            clearBottom={bottomPx}
          />
        )}
      </AnimatePresence>
      </div>
      <AnimatePresence initial={false}>
        {props.contextOpen && (
          <SidePanel key="context" side="right" overlay={props.contextOverlay}>
            <RightSidebar
              chatId={chat.id}
              items={props.contextItems}
              itemsStale={props.contextStale}
              chats={props.chats}
              workFolder={workFolder}
              readOnly={archived}
              connected={connected}
              send={send}
              hide={props.contextOverlay ? props.toggleContext : undefined}
              extensionUi={props.extensionUi}
              extensions={props.extensions}
              panelViews={props.panelViews}
              terminalErrors={props.terminalErrors}
              pickers={macPickers()}
            />
          </SidePanel>
        )}
      </AnimatePresence>
    </div>
  )
})

/** For each extension waiting on this chat, its newest live card in the chat, if it has one (see useCardsInView). */
export function cardsOfWaits(items: ChatView['items'], waits: ChatView['waits']): { extension: string; view: string; key: string }[] {
  const waiting = new Set((waits ?? []).map((w) => w.extension))
  const cards: { extension: string; view: string; key: string }[] = []
  for (const extension of waiting) {
    const card = items.findLast((i) => i.kind === 'note' && i.extension === extension && i.view !== undefined)
    if (card?.kind === 'note' && card.view) cards.push({ extension, view: card.view.id, key: card.view.key })
  }
  return cards
}
