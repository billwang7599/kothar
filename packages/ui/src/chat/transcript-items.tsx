// One item of a chat's transcript: a message, reply, thinking, tool call, permission, question, report or note.
import type { ExtensionAction, ExtensionNoteCard, ExtensionNoteCardButton } from '@kothar/extension-api'
import { createContext, Fragment, memo, useContext, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { AnimatePresence, m, useReducedMotionConfig } from 'motion/react'
import { CUT_OFF_BY_RESTART_START, QUIT_MID_TURN, reviewedWords, type ClientMessage, type ContextItem, type MessageActionInfo, type MessageDetailInfo, type NoteViewInfo } from '@kothar/core/shared'
import { NoteView } from './note-view.tsx'
import { WorkerReview } from './worker-review.tsx'
import { Button, CARD, Chevron, CopyBlock, CopyButton, ErrorText, Hint, MOTION, motionTransition } from '../controls.tsx'
import { LineIcon } from '../line-icon.tsx'
import { LinkedText, NoFileLinks } from '../file-links.tsx'
import { splitByRefs } from '../file-refs.ts'
import { PanelIcon, useExtensionIcon } from '../panel-icons.tsx'
import { formatBinding, matches, useShortcuts } from '../shortcuts.ts'
import { usableKeys } from '../actions-list.tsx'
import { Markdown } from '../markdown.tsx'
import { ToolImages } from '../chat-image.tsx'
import { ToolFrameView } from './tool-frame-late.tsx'
import { failureLine, kotharToolName, rawArguments, stepLabel, toolLabel } from '../tool-labels.ts'
import { latestThought, stepSummary } from '../step-summary.ts'
import { LiveTime } from '../live-time.tsx'
import { UserText } from '../lists.tsx'
import { useReveal, type RevealFrom } from '../smooth.ts'
import { openReportCard, reportCardKey, ReportsOpen, useReportCardChoice } from '../steps.ts'
import { deniedStep, failedStep, type ChatView, type Item, type PanelView, type Permission } from '../state.ts'
import { SentAttachments } from './attachments.tsx'
import { MessageActions } from './message-actions.tsx'
import { deleteItem, EditBox, editItem, isLastMessage, MessageMenu, undoItem, type MessageMenuItem } from './message-menu.tsx'
import { detailsFor, MessageDetails } from './message-details.tsx'
import { ASSISTANT, BODY, Dots, InSteps, Row } from './parts.tsx'
import { foldKey } from './folds.ts'
import { AnsweredElsewhere, blockedOutside, OutsideLine, PermissionPrompt, PILL, Verdict, VERDICT_COLORS, VERDICT_TEXT, VERDICTS } from './permission.tsx'
import { QuestionCard } from './question.tsx'
import { QuoteCards, showQuoted, splitQuotes } from './quote.tsx'
import { ReplyActionsScope, replyMessage, replyOutcome } from './reply-actions.tsx'
import { engineTooOld, errorReason, errorWords } from './error-words.ts'
import { CommandLine } from '../engine-state.tsx'
import { SignInAgain } from '../sign-in-again.tsx'
import { UsageCard } from './usage-card.tsx'
import { ChangesLine, type ChangeTargets } from './changes-line.tsx'
import { DiffCounts, EditDiffs } from './edit-diff.tsx'
import { showInMarketplace } from '../market-shared.tsx'
import { editKey, editing as editingMessages, LiveChat, liveFacts, MESSAGE_KINDS, replyText, sameInfo, sameStanding, STARTS_SUBAGENT, startedReported } from './row-facts.ts'
import { showNearest } from './view-owner.ts'
import { ROW_GAP6, STACK_FILL } from '../shared-classes.ts'

const INTERRUPTED = 'Interrupted'
/** What the user's own Stop reads as; the log keeps "Interrupted", which code matches and other stops share. */
const STOPPED_BY_USER = 'You stopped this'

// A name or label never wraps: one too long for the row ends in "…", once what's beside it has given way first (that
// takes flex-1 from a zero basis, so it only gets the room left over). With a detail beside it, a label stops at 70%
// of the row (45% when the detail says why it failed), so the detail keeps some room (as a tool's real name always
// does); a short label is never cut.
const TOOL_NAME = 'min-w-0 max-w-[70%] truncate font-mono text-sm leading-[normal] font-semibold'
const TOOL_INPUT = 'min-w-0 flex-1 truncate font-mono text-sm leading-[normal] text-muted'
// An engine's tool in plain words: a few of them, never cut.
const STEP_LABEL = 'shrink-0 text-sm leading-[normal] font-semibold'
// A known Kothar tool: a plain label, what it was about, and its real name kept in view beside them.
const TOOL_LABEL = 'min-w-0 truncate text-sm leading-[normal] font-semibold'
const SHARES_ROW = 'max-w-[70%]'
// A failed call's detail is why it failed, which is what the user needs there: its label gives way sooner.
const SHARES_ROW_WITH_WHY = 'max-w-[45%]'
const TOOL_DETAIL = 'min-w-0 flex-1 truncate text-sm leading-[normal] text-muted'
const TOOL_REAL_NAME = `${BODY} border-t pl-26 font-mono text-xs text-faint`
const TOOL_STATE_WORDS = { waiting: 'Waiting for approval', error: 'Failed', stopped: 'Stopped' }
const TOOL_STATES: Record<string, string> = {
  waiting: 'text-amber',
  error: 'text-red',
}
const STATE_MARK = 'flex shrink-0 items-center gap-6 text-sm before:size-6 before:rounded-full before:bg-current'

const MCP_TOOL = /^mcp__.+?__(.+)$/

/** A readable name for a tool an MCP server offers (mcp__github__get_pull_request: "Get pull request"). */
export function mcpToolTitle(name: string): string | undefined {
  const bare = MCP_TOOL.exec(name)?.[1]?.replace(/[_-]+/g, ' ').trim()
  return bare ? bare[0]!.toUpperCase() + bare.slice(1) : undefined
}

/**
 * A call Kothar let through without asking in a chat set to Allow all: every call is, so a green "Allowed
 * automatically" on each step says nothing (and green reads as done). Denied and hand-approved calls keep their pill.
 */
const quietlyAllowed = (chat: ChatView, permission: NonNullable<Extract<Item, { kind: 'tool' }>['permission']>) =>
  !!permission.auto && permission.outcome === 'allowed' && (chat.allowAll === true || chat.profile === 'allow-all')

/** Whether a tool's summary names a path, which its unfolded row then shows as a link. */
const namesPath = (summary: string) => splitByRefs(summary).some((part) => typeof part !== 'string')

/**
 * When each thought was seen arriving, by chat: its text so far, its first and its latest chunk. A thought grows into a
 * new item with every chunk, so it's found by its text: the one the new text goes on from. Only the window's own view:
 * a thought isn't logged, so one loaded from history has no time and just says Thought.
 */
const thoughts = new Map<string, { text: string; from: number; to: number }[]>()
const THOUGHTS_KEPT = 50

/** Notes that the thought is arriving now (called as its row draws while it's the running turn's newest item). */
function noteThinking(chatId: string, text: string, at = Date.now()) {
  const kept = thoughts.get(chatId) ?? []
  const was = kept.findLast((t) => text.startsWith(t.text))
  if (was) Object.assign(was, { text, to: at })
  else kept.push({ text, from: at, to: at })
  if (kept.length > THOUGHTS_KEPT) kept.shift()
  thoughts.set(chatId, kept)
}

/**
 * When each running call was first seen, by chat and call, for one whose item has no time of its own (built without its
 * log entry): its live time then counts from when this window saw it.
 */
const toolsSeen = new Map<string, number>()
const TOOLS_KEPT = 200
function toolSince(chatId: string, item: Extract<Item, { kind: 'tool' }>): number {
  if (item.since !== undefined) return item.since
  const key = `${chatId}\n${item.toolId}`
  let at = toolsSeen.get(key)
  if (at === undefined) {
    toolsSeen.set(key, (at = Date.now()))
    if (toolsSeen.size > TOOLS_KEPT) toolsSeen.delete(toolsSeen.keys().next().value!)
  }
  return at
}

/**
 * "Thought for 12s", from when it was seen arriving; "Thought" for one that arrived before this window saw it, or took
 * under a second (often a single chunk, whose length the window can't tell).
 */
function thoughtFor(chatId: string, text: string): string {
  const seen = thoughts.get(chatId)?.findLast((t) => text.startsWith(t.text))
  const s = seen ? Math.round((seen.to - seen.from) / 1000) : 0
  if (s < 1) return 'Thought'
  return `Thought for ${s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`}`
}

/**
 * What the chat's latest failed turn offers under its error. retry: sends it again, absent while it can't run now or
 * can only fail (a usage limit before its known reset, on the account it hit).
 * switchAccount: opens Settings at the engine's accounts, for a usage limit. useReset: opens the engine maker's usage
 * page, after asking, to spend a free limit reset there.
 */
export type FailedTurnActions = {
  entry: number
  resetsAt?: string
  /** The chat isn't idle: Reconnect carries the turn on by itself, or may be about to (its wait lands a moment later). */
  goesOn?: boolean
  retry?: () => void
  switchAccount?: () => void
  useReset?: () => void
  // The turn failed for its account's login, and that account is signed out: Sign in again, in place of Try again.
  signIn?: ComponentProps<typeof SignInAgain>
  // The command that updates the turn's engine, shown when it seems too old for Kothar.
  update?: string
  // That account is signed in again: the note just says Signed in!, with no Try again.
  signedIn?: true
}

/**
 * Try again (Send again after a Stop), and Switch account and Use a reset beside it for a usage limit. For an expired
 * login, Sign in again instead.
 */
function RetryButtons({ stopped, actions, className = '' }: { stopped: boolean; actions: FailedTurnActions; className?: string }) {
  const { retry, switchAccount, useReset, signIn } = actions
  if (signIn) {
    return (
      <div className={`flex flex-wrap items-center gap-6 ${className}`} data-sign-in-again>
        <SignInAgain {...signIn} />
      </div>
    )
  }
  if (!retry && !switchAccount && !useReset) return null
  return (
    <div className={`flex flex-wrap items-center gap-6 ${className}`} data-retry>
      {retry && (
        <Button size="small" onClick={retry}>
          {stopped ? 'Send again' : 'Try again'}
        </Button>
      )}
      {switchAccount && (
        <Button size="small" variant="ghost" onClick={switchAccount}>
          Switch account
        </Button>
      )}
      {useReset && (
        <Button size="small" variant="ghost" onClick={useReset}>
          Use a reset
        </Button>
      )}
    </div>
  )
}

/**
 * A turn's error: a plain sentence, with the engine's own words folded under it. live: it just arrived in this view,
 * so screen readers announce it; one loaded from history isn't. failed: set on the chat's latest failed turn only.
 * closed: what to say instead when Kothar closing ended it, not an error or a Stop (closedWords).
 */
function TurnError({ item, live, failed, tooOld, closed }: { item: Extract<Item, { kind: 'error' }>; live: boolean; failed?: FailedTurnActions; tooOld: boolean; closed?: string }) {
  const [announce] = useState(live)
  const reduced = useReducedMotionConfig()
  const { sentence, details, quiet } = errorWords(item.text, item.errorKind, failed?.resetsAt, undefined, !failed || failed.goesOn, tooOld)
  if (failed?.signedIn) {
    // The expired login is back: a quiet line in its place, faded in over the error it replaces.
    return (
      <m.div
        key="signed-in"
        className="text-sm text-muted"
        role="status"
        initial={MOTION.rise.initial}
        animate={MOTION.rise.animate}
        transition={motionTransition(reduced)}
      >
        Signed in!
      </m.div>
    )
  }
  if (closed) return <div className="text-sm text-muted">{closed}</div>
  if (sentence === INTERRUPTED) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-8 text-sm text-muted">
        {item.byUser ? STOPPED_BY_USER : sentence}
        {failed && <RetryButtons stopped actions={failed} />}
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-4" role={announce ? 'alert' : undefined}>
      <ErrorText quiet={quiet}>{sentence}</ErrorText>
      {tooOld && failed?.update && (
        <div className="ml-15 flex max-w-full pb-2">
          <CommandLine command={failed.update} does="updates the engine" />
        </div>
      )}
      {failed && <RetryButtons stopped={false} actions={failed} className="ml-15" />}
      {details && (
        <details className="group ml-15 min-w-0">
          <summary className="flex min-h-24 w-fit list-none items-center gap-6 text-sm text-muted hover:text-text">
            <Chevron />
            Details
          </summary>
          <CopyBlock label="Copy error" text={details} className="mt-6">
            <pre className={`${BODY} rounded border bg-bg pr-40 pl-10 whitespace-pre-wrap wrap-anywhere`}>{details}</pre>
          </CopyBlock>
        </details>
      )}
    </div>
  )
}

/**
 * What the end of a cut-off subagent's chat says: Kothar closed (cutOff, from the core), which nobody stopped, and the
 * lead can carry it on. A quit logs "Interrupted" as a Stop does; a crash is logged at the next start (QUIT_MID_TURN).
 */
function closedWords(chat: ChatView, item: Extract<Item, { kind: 'error' }>, chatName?: (chatId: string) => string): string | undefined {
  if (!chat.cutOff || !(errorReason(item.text, item.errorKind) === 'interrupted' || item.text === QUIT_MID_TURN)) return undefined
  if (chat.items.findLast((i) => i.kind === 'error') !== item) return undefined
  const lead = chat.parentId && chatName?.(chat.parentId)
  return `Kothar closed while it was working. Ask ${lead && lead !== chat.parentId ? `“${lead}”` : 'its lead'} to carry it on.`
}

/** How a streamed text is named across elements and where it starts typing; undefined shows it whole. */
export type RevealOf = (item: Item) => { key: string; from: RevealFrom } | undefined

type RevealedProps = { item: Item & { text: string }; revealOf?: RevealOf; children: (text: string) => ReactNode }

/** A reply or thinking text, typed out while it arrives live. Its paths become links once it's all shown. */
function Revealed({ item, revealOf, children }: RevealedProps) {
  const reveal = revealOf?.(item)
  const text = useReveal(reveal?.key ?? '', item.text, reveal?.from ?? 'none', !!reveal)
  return text === item.text ? children(text) : <NoFileLinks>{children(text)}</NoFileLinks>
}

/** Whether the reply is the chat's last word: its newest reply, nothing sent after it, and its turn over. */
const isLatestReply = (chat: ChatView, item: Item) => liveFacts(chat).latestReply === item

type ItemProps = {
  item: Item
  chat: ChatView
  contextItems?: ContextItem[]
  connected: boolean
  send: (m: ClientMessage) => void
  space?: ChatView
  select?: (chatId: string) => void
  // Opens a chat that still exists, for a worker's report.
  openChat?: (chatId: string) => (() => void) | undefined
  // A chat's name from its id, for tool rows that name a chat (Sent message to …); the id when it's unknown.
  chatName?: (chatId: string) => string
  revealOf?: RevealOf
  // Opens an extension's panel (a tab, a popup or a dock), for an extension's note, then sends it the note's action.
  openPanel?: (extension: string, panel: string, action?: ExtensionAction) => void
  // The item's index in the chat, for choices kept per item (a report card's fold).
  at?: number
  // Extensions' buttons on messages, such as Pin.
  messageActions?: readonly MessageActionInfo[]
  // Extensions' folded rows under messages, such as What was sent, and the views of those the user unfolded.
  messageDetails?: readonly MessageDetailInfo[]
  detailViews?: Record<string, PanelView>
  // Extensions' live cards the chat can draw now (ExtensionNoteView); their views are in detailViews.
  noteViews?: readonly NoteViewInfo[]
  // Where a changes line's extension rows can open: extensions on, their names, the chat's panels.
  changeTargets?: ChangeTargets
  failed?: FailedTurnActions
}

/**
 * Why an extension's card can't open now: its extension is off, or no longer installed (uninstalled since it made the
 * card). Unknown while the core hasn't said which extensions there are, so a card never flashes as gone while it loads.
 */
type CardInactive = { why: 'off' | 'missing'; name: string }
export function cardInactive(extension: string | undefined, targets: ChangeTargets | undefined): CardInactive | undefined {
  if (!extension || !targets || !Object.keys(targets.names).length || targets.on.includes(extension)) return undefined
  const name = targets.names[extension]
  return name === undefined ? { why: 'missing', name: capitalized(extension) } : { why: 'off', name }
}
const capitalized = (id: string) => id.charAt(0).toUpperCase() + id.slice(1)

/**
 * An extension's note drawn as a card, such as an artifact an agent made, wearing the extension's icon: click to open it
 * in the extension's panel. Its icon buttons (ExtensionNoteCard.buttons), such as an artifact's Expand and Open in
 * browser, sit at its end; the click on the rest of it still opens the panel. While its extension is off or not
 * installed (inactive), it's a calm, quiet card: no click and no buttons, its line saying why instead, and Install…
 * when the extension is gone, which opens the Marketplace on it.
 */
function NoteCard({
  card,
  text,
  extension,
  open,
  press,
  inactive,
}: {
  card: ExtensionNoteCard
  text: string
  extension?: string
  open?: () => void
  press?: (button: ExtensionNoteCardButton) => void
  inactive?: CardInactive
}) {
  const icon = useExtensionIcon(extension)
  if (inactive) {
    open = undefined
    press = undefined
    text = inactive.why === 'missing' ? `${inactive.name} isn’t installed` : `${inactive.name} is off`
  }
  const body = (
    <>
      <span aria-hidden="true" className="grid size-32 shrink-0 place-items-center rounded bg-raised text-muted" data-card-icon={icon}>
        {icon ? (
          <PanelIcon icon={icon} title={card.title} />
        ) : (
          <LineIcon width="16" height="16" strokeWidth="1.3">
            <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
            <path d="M5 6h6M5 8.5h6M5 11h3.5" />
          </LineIcon>
        )}
      </span>
      <span className={STACK_FILL}>
        <span className={ROW_GAP6}>
          <Hint text={card.title} whenCut>
            <span className="min-w-0 truncate font-semibold">
              {card.title}
            </span>
          </Hint>
          {card.badge && <span className="shrink-0 rounded-full bg-raised px-8 py-1 text-xs text-muted">{card.badge}</span>}
          {card.detail && <span className="shrink-0 font-mono text-xs text-faint">{card.detail}</span>}
        </span>
        <span className="min-w-0 truncate text-sm text-muted">{text}</span>
      </span>
    </>
  )
  const box = 'flex w-full max-w-420 min-w-0 items-center gap-10 rounded-lg border bg-elevated px-10 py-8 text-left shadow-raised'
  const buttons = press ? (card.buttons ?? []) : []
  if (buttons.length) {
    // A button's keys press it while focus is on the card or its buttons (ExtensionNoteCardButton.keys).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.nativeEvent.isComposing) return
      const button = buttons.find((b) => matches(e, usableKeys(b.keys) ?? null))
      if (!button) return
      e.preventDefault()
      press!(button)
    }
    const hintOf = (button: ExtensionNoteCardButton) => {
      const keys = usableKeys(button.keys)
      return `${button.hint ? `${button.label}: ${button.hint}` : button.label}${keys ? ` (${formatBinding(keys)})` : ''}`
    }
    // The card's own click is a button that covers it all; its icon buttons sit above that, at its end.
    return (
      <div className={`${box} relative transition-colors has-[[data-card-open]:hover]:bg-hover`} data-note-card onKeyDown={onKeyDown}>
        {open ? (
          <button className="flex min-w-0 flex-1 items-center gap-10 text-left after:absolute after:inset-0 after:rounded-lg" data-card-open onClick={open}>
            {body}
          </button>
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-10">{body}</span>
        )}
        <span className="relative flex shrink-0 items-center gap-2" data-card-buttons>
          {buttons.map((button) => (
            <Hint key={button.label} text={hintOf(button)}>
              <Button variant="ghost" size="icon" className="grid place-items-center" aria-label={button.label} data-card-button={button.icon} onClick={() => press!(button)}>
                <PanelIcon icon={button.icon} title={button.label} />
              </Button>
            </Hint>
          ))}
        </span>
      </div>
    )
  }
  if (inactive) {
    return (
      <div className={box} data-note-card data-card-inactive={inactive.why}>
        <span className="flex min-w-0 flex-1 items-center gap-10 opacity-70">{body}</span>
        {inactive.why === 'missing' && extension && (
          <Button variant="ghost" size="small" className="shrink-0" onClick={() => showInMarketplace('extension', extension)}>
            Install…
          </Button>
        )}
      </div>
    )
  }
  return open ? (
    <button className={`${box} transition-colors hover:bg-hover`} data-note-card onClick={open}>
      {body}
    </button>
  ) : (
    <div className={box} data-note-card>
      {body}
    </div>
  )
}

type Report = Extract<Item, { kind: 'report' }>

/**
 * A subagent report's ⋯ item to its chat. Subagents close once they report, so it's there only until then; after
 * that it says why there's nowhere to go, rather than the name just stopping being a link.
 */
export const SUBAGENT_CLOSED = 'Subagents close once they report. This report is what stays.'
export const SPACE_GONE = 'That space was deleted.'

/**
 * A message between spaces (space-messages.ts in the core): "From" when another space's agent sent it here, "Reply
 * from" when it answers one this chat sent. Never drawn as the user's words.
 */
const spaceKicker = (item: Report) => (item.space ? (item.space.reply ? 'Reply from' : 'From') : undefined)

/** A ⋯ item to another chat, there while that chat is; `gone` says why not once it isn't. */
const openItem = (label: string, gone: string) => (open: (() => void) | undefined): MessageMenuItem => ({
  label,
  local: true,
  run: () => open?.(),
  ...(!open && { disabledReason: gone }),
})
/** A space message's ⋯ item to that space, there while the space is. */
export const openSpaceItem = openItem('Open space', SPACE_GONE)
export const openSubagentItem = openItem('Open subagent chat', SUBAGENT_CLOSED)

/**
 * A subagent's whole task, for its report's heading when its name is that task cut short (it ends in …): the one the
 * core kept with the report, else (reports from before it kept one) its chat's name while it still has the whole task,
 * else the task its Started subagent row in the loaded part of the chat started it with.
 */
export function reportTask(item: Report, items: readonly Item[] = [], chatName?: (chatId: string) => string): string | undefined {
  if (item.from !== undefined || item.space) return undefined
  if (item.task) return item.task
  if (!item.name.endsWith('…')) return undefined
  const cut = item.name.slice(0, -1).trim()
  const whole = (text: unknown) => {
    const one = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
    return one && one !== item.name && one.startsWith(cut) ? one : undefined
  }
  const named = chatName && whole(chatName(item.chatId))
  if (named) return named
  const started = items.find(
    (i): i is Extract<Item, { kind: 'tool' }> => i.kind === 'tool' && STARTS_SUBAGENT.has(kotharToolName(i.name) ?? '') && i.output.includes(item.chatId),
  )
  return whole((started?.input as { task?: unknown } | undefined)?.task)
}

/** Why a report ended early, for the user: a restart's is written for the lead, whose tools it names. */
const endedWhy = (error: string) =>
  error.startsWith(CUT_OFF_BY_RESTART_START) ? 'Kothar closed before it finished. Its work is kept.' : error

/** How a subagent's report heads its card: only one that ran to its end reported; "Interrupted" is the user's Stop. */
const endedHow = (error: string | undefined) =>
  !error ? 'reported' : error === INTERRUPTED || error.startsWith(CUT_OFF_BY_RESTART_START) ? 'stopped' : 'failed'

/**
 * The line under a report that ended early. A subagent's heading already says "failed" or "stopped", so a reason that's
 * a sentence of its own ("Claude Code stopped before it finished.") stands alone; a bare one ("Interrupted") says what
 * it is. A space's reply with nothing said: why no answer came.
 */
const endedLine = (item: Report & { error: string }) => {
  const why = endedWhy(item.error)
  if (item.space?.reply && !item.text) return `No reply: ${why}`
  if (item.from !== undefined) return `Failed: ${why}`
  return !item.space && /^\p{Lu}.* .*[.!?]$/su.test(why.trim()) ? why : `Ended early: ${why}`
}

/** A worker's report: unfolded or folded by the chat's setting until the user opens or closes it. */
// review: a worker's changes waiting on its own branch (WorkerReview), shown folded or not.
// id: what its open or closed choice is kept under: its log entry, else its place in the items.
// task: the subagent's whole task, when its name is that task cut short: the heading shows it, cut only at the card's
// edge, with all of it in a hint then.
type ReportProps = { item: Report; chatId: string; id?: string; open?: () => void; actions?: ReactNode; review?: ReactNode; task?: string }

function ReportCard({ item, chatId, id, open, actions, review, task }: ReportProps) {
  const opens = useContext(ReportsOpen)
  const key = id === undefined ? undefined : reportCardKey(chatId, id)
  const chosen = useReportCardChoice(key ?? '')
  const [local, setLocal] = useState<boolean>()
  const shown = (key ? chosen : local) ?? opens
  const toggle = () => (key ? openReportCard(key, !shown) : setLocal(!shown))
  const title = task ?? item.name
  // One line that takes the room it needs and is cut (…) only at the card's edge, all of it in a hint then. Never
  // narrower than 16ch: what follows (the preview first) gives up its room before the name does.
  const nameClass = 'block min-w-0 truncate text-left font-medium text-text'
  const shownName =
    open && item.from === undefined ? (
      <button type="button" className={`${nameClass} hover:underline`} data-report-name onClick={open}>
        {title}
      </button>
    ) : (
      <span className={nameClass} data-report-name>
        {title}
      </span>
    )
  const name = (
    <Hint text={title} whenCut>
      {shownName}
    </Hint>
  )
  const preview = item.text.split('\n').find((l) => l.trim())?.replace(/[*_`#>]/g, '').trim() || 'No reply'
  const fromSpace = spaceKicker(item)
  const subagent = item.from === undefined && !fromSpace
  const label = fromSpace
    ? `${item.space?.reply ? 'Reply from' : 'Message from'} space ${item.name}`
    : subagent
      ? `Report from subagent ${item.name}`
      : `Report: ${item.name}`
  return (
    <section aria-label={label} data-space-message={fromSpace ? (item.space?.reply ? 'reply' : 'message') : undefined} className={`flex flex-col gap-4 px-12 py-8 ${CARD}`}>
      <div className="flex min-w-0 items-center gap-6 text-sm text-muted">
        <button
          type="button"
          className="group -ml-4 flex h-24 min-w-24 items-center justify-center rounded px-4 hover:bg-raised touch-hit"
          aria-label={shown ? 'Fold report' : 'Unfold report'}
          aria-expanded={shown}
          data-open={shown || undefined}
          onClick={toggle}
        >
          <Chevron />
        </button>
        {/* The heading comes first: "Subagent" as a kicker, the name on one line, then "· reported". Only the name
            shrinks. The heading keeps about 34ch (room for the kicker, 16ch of name and "· reported"), so the preview
            gives up its room first and the name never collapses into a column; less on a phone, where the arrow and the
            buttons beside it (144 px by touch) need theirs, and the name has a line of its own. Its min-width is set, not
            automatic: a one-line name's natural minimum is all of it, which would push the card's edge out instead of
            cutting. The spaces between the parts are for screen readers and copying; the gap draws them. */}
        <span className="flex min-w-[min(34ch,calc(100%-144px))] items-baseline gap-x-4 max-[480px]:flex-wrap" data-report-heading>
          {(subagent || fromSpace) && (
            <>
              <span className="label-k shrink-0 text-faint">{fromSpace ?? 'Subagent'}</span>{' '}
            </>
          )}
          <span className="flex min-w-0 max-[480px]:order-1 max-[480px]:w-full">{name}</span>
          {subagent && (
            <>
              {' '}
              <span className="shrink-0 whitespace-nowrap">· {endedHow(item.error)}</span>
            </>
          )}
        </span>
        {actions}
        {/* The preview gets only what's left (basis 0), so it's cut off or gone before the name gives up any room. */}
        {!shown && (
          <button type="button" className="min-w-0 flex-1 basis-0 truncate text-left text-faint hover:text-muted" data-report-preview onClick={toggle}>
            {preview}
          </button>
        )}
      </div>
      {/* Why it ended early on its own line, whole: it's what the user needs to read, so it never shares the heading's cut. */}
      {item.error && (
        <div className="text-sm text-muted" data-report-error>
          {endedLine({ ...item, error: item.error })}
        </div>
      )}
      {review}
      <AnimatePresence initial={false}>
        {shown && (
          <m.div {...MOTION.collapse}>
            {item.text ? (
              <Markdown className={ASSISTANT} text={item.text} />
            ) : (
              <div className="text-sm text-muted">No reply</div>
            )}
          </m.div>
        )}
      </AnimatePresence>
    </section>
  )
}

type UserItemProps = {
  item: Extract<Item, { kind: 'user' }>
  chat: ChatView
  contextItems?: ContextItem[]
  connected: boolean
  send: (m: ClientMessage) => void
  menu: (className: string | undefined, more: () => MessageMenuItem[]) => ReactNode
  actions: ReactNode
  // The marks extensions keep on the message (a pin), drawn against its bubble.
  marks: ReactNode
  details: ReactNode
}

/** The user's message: its attachments, its text, and Edit (in place), Undo (the last one) and Delete in its ⋯. */
function UserItem({ item, chat, contextItems, connected, send, menu, actions, marks, details }: UserItemProps) {
  const [editing, setEditingNow] = useState(false)
  const live = useContext(LiveChat)
  const { entry } = item
  // Noted for the row's memo too (row-facts.ts): while it's being edited, the chat's status decides whether it can be.
  const setEditing = (on: boolean) => {
    if (entry !== undefined) editingMessages[on ? 'add' : 'delete'](editKey(chat.id, entry))
    setEditingNow(on)
  }
  // Read as the menu opens, from the chat as it is then: this row doesn't redraw when only the chat's status changes.
  const more = () => {
    const now = live.current ?? chat
    return entry === undefined ? [] : [editItem(now, () => setEditing(true)), ...(isLastMessage(chat, entry) ? [undoItem(now, entry, send)] : [])]
  }
  const editable = editing && entry !== undefined && chat.status === 'idle'
  // Quotes it starts with show as cards above its text, as they did in the message box.
  const { quotes, rest } = splitQuotes(item.text)
  // The box stays open with what was typed: an accepted edit removes this message (and this row with it), while a
  // refused one (the chat can't start, messages queued) leaves it here beside the toast saying why, to send again.
  const save = (text: string) => send({ type: 'chat.editMessage', chatId: chat.id, entry: entry!, text })
  return (
    <>
      <div className={`flex flex-col items-end gap-6 self-end ${editable ? 'w-full max-w-[85%]' : 'max-w-[85%]'}`}>
        {item.attachments && (
          <div className="flex flex-wrap items-center justify-end gap-6">
            {!item.text && !editable && menu(undefined, more)}
            <SentAttachments chat={chat} attachments={item.attachments} contextItems={contextItems} connected={connected} send={send} />
          </div>
        )}
        {item.midTurn && <span className="text-xs text-faint">Sent while it worked</span>}
        {editable ? (
          <EditBox
            text={item.text}
            save={save}
            cancel={() => setEditing(false)}
            canSave={(text) => connected && (text.trim() !== '' || !!item.attachments?.length)}
          />
        ) : (
          item.text && (
            // On a touch screen the icons sit 44 px apart, and on a phone under the bubble (touch.css).
            <div data-bubble-row className="flex items-start gap-6">
              {actions}
              {menu('mt-6', more)}
              <CopyButton label="Copy message" text={item.text} className={`mt-6 ${ROW_BUTTON_HOVER}`} />
              {marks}
              <div className="min-w-0 rounded-[12px_12px_4px_12px] bg-raised px-12 py-8 text-body shadow-raised leading-[1.5] whitespace-pre-wrap [word-break:break-word]" data-find-text>
                {quotes.length > 0 && (
                  <QuoteCards
                    quotes={quotes}
                    className={`-mx-4 whitespace-normal ${rest.trim() ? 'mb-6' : ''}`}
                    open={(index, from) => showQuoted(chat.id, quotes[index]!, from, { before: entry })}
                  />
                )}
                {/* Its own direction from its first letter (U-05): Arabic or Hebrew reads right to left, and a quote card
                    above doesn't decide it. */}
                {rest.trim() && (
                  <div dir="auto">
                    <UserText text={rest} />
                  </div>
                )}
              </div>
            </div>
          )
        )}
      </div>
      {details}
    </>
  )
}

export { MESSAGE_KINDS }

/**
 * Takes the newest message's place in the transcript for the "Go to the newest message" shortcut, which focuses that
 * message's row and brings it into view.
 */
function NewestMessageKey() {
  const mark = useRef<HTMLSpanElement>(null)
  useShortcuts({
    newestMessage: () => {
      const row = mark.current?.closest<HTMLElement>('[data-item-kind]')
      if (!row) return
      if (!row.hasAttribute('tabindex')) row.tabIndex = -1
      row.focus({ preventScroll: true, focusVisible: true })
      showNearest(row)
    },
  })
  return <span ref={mark} hidden data-newest-message />
}

// A turn's steps, opened: one card of their rows under the count (DESIGN.md → Surfaces), so tool calls read as work done
// rather than more of the reply's text.
const STEP_LIST = `mt-4 mb-4 ml-13 flex flex-col gap-2 px-8 py-6 text-text ${CARD}`

/** True inside a turn's opened (or pinned) steps' card, whose rows leave the reply's Copy and ⋯ to the steps' row. */
const InStepList = createContext(false)

function StepList({ children }: { children: ReactNode }) {
  return (
    <InSteps.Provider value>
      <InStepList.Provider value>{children}</InStepList.Provider>
    </InSteps.Provider>
  )
}

type ReplyEndProps = Pick<ItemProps, 'chat' | 'connected' | 'send' | 'messageActions'> & {
  // The reply's last text: what Copy starts from and what its ⋯ and extensions' buttons act on. None: a reply with no
  // words (only steps or an error) still ends its turn, with nothing to copy.
  text: Extract<Item, { kind: 'text' }> | undefined
  children: ReactNode
}

/** A message's Copy takes the same `--raised` fill under the pointer as the ⋯ and extensions' buttons beside it, not the
 * fainter ink wash Copy uses on lifted surfaces (a code block, a card), so the row lights one way. */
const ROW_BUTTON_HOVER = 'hover:bg-raised!'

/**
 * A reply's Copy and ⋯ show while any row of that reply is hovered (DESIGN.md → A reply's Copy and ⋯): the row that
 * holds them by CSS (`[data-item-kind]:hover .reply-bar`), a row before it with no message or report between by this
 * mark, `data-turn-hover` on the bar. It was two `:hover ~` rules, and each change of :hover (rows sliding under a still
 * pointer as the view scrolls, the scroll's hover shield) made the browser restyle every later row: ~9× the style work
 * of a wheel scroll. Now the transcript's one mouseover/mouseout pair (the events that follow :hover, a tap's sticky
 * hover and the browser's own re-hover after a scroll or a row going) moves the mark, and only when the reply changes.
 * One pointer, so one mark for the whole window.
 */
let hoverFrom: Element | null = null
let hoverBars: Element[] = []
const startsTurn = (row: Element) => /^(user|report)$/.test(row.getAttribute('data-item-kind')!)
/**
 * The bars in `from` (a transcript row) and the rows after it up to the next message or report: what hovering `from`
 * shows. Its own too (CSS shows that anyway), so moving between rows of one reply leaves the same bars and writes nothing.
 */
function barsAfter(from: Element | null) {
  const bars: Element[] = []
  for (let row = from && !startsTurn(from) ? from : null; row && (row === from || !startsTurn(row)); row = row.nextElementSibling) {
    bars.push(...row.querySelectorAll('[data-reply-bar]'))
  }
  return bars
}
function markTurn(from: Element | null) {
  if (from === hoverFrom) return
  const bars = barsAfter(from)
  // toggleAttribute leaves an attribute that's already as asked alone: no write, no restyle.
  for (const bar of hoverBars) bar.toggleAttribute('data-turn-hover', bars.includes(bar))
  for (const bar of bars) bar.toggleAttribute('data-turn-hover', true)
  hoverFrom = from
  hoverBars = bars
}
/**
 * The transcript feed's mouseover and mouseout: the row the pointer is now on (a child of the feed with data-item-kind),
 * or none when it went into the feed's gaps or left for something else (the hover shield, the message box, a menu's
 * popup, outside the window).
 */
export function turnHover(event: { type: string; currentTarget: Element; target: EventTarget | null; relatedTarget: EventTarget | null }) {
  let row = (event.type === 'mouseout' ? event.relatedTarget : event.target) as Element | null
  while (row && row.parentElement !== event.currentTarget) row = row.parentElement
  markTurn(row?.hasAttribute('data-item-kind') ? row : null)
}
/** A bar that comes while its reply is already hovered (the turn just ended under a still pointer) shows at once. */
function barMounted(bar: HTMLDivElement | null) {
  const from = hoverFrom
  hoverFrom = null
  if (bar) markTurn(from)
  else hoverFrom = from
}

/**
 * A finished reply's last row, with the reply's Copy, ⋯ and extensions' buttons at its foot, after whatever ends it (an
 * error, Interrupted, a card, its steps). They float over the space under the reply (DESIGN.md → A reply's Copy and ⋯),
 * which every reply's end keeps inside its own box (`--reply-end-room`, 26 px at the default text size, the turn's rhythm; a row skipping drawing off screen clips
 * what hangs outside it), so they take no room of their own and nothing moves when they show.
 */
function ReplyEnd({ text, chat, connected, send, messageActions, children }: ReplyEndProps) {
  const live = useContext(LiveChat)
  return (
    <div className="relative flex flex-col pb-(--reply-end-room)" data-reply-end>
      {children}
      {text && <div ref={barMounted} className="reply-bar absolute bottom-0 left-0 flex h-24 items-center gap-2" data-reply-bar>
        <CopyButton label="Copy reply" side="bottom" className={ROW_BUTTON_HOVER} text={() => replyText(live.current ?? chat, text)} />
        {text.entry !== undefined && (
          <MessageMenu label="More for this reply" items={[deleteItem(chat, text.entry, 'talk', send)]} connected={connected} />
        )}
        {messageActions?.length ? (
          <MessageActions actions={messageActions} chatId={chat.id} entry={text.entry} kind="talk" connected={connected} send={send} only="unmarked" />
        ) : null}
      </div>}
    </div>
  )
}

/** Denied by Kothar or an extension, without asking the user. */
const blockedStep = (item: Item) => deniedStep(item) && !!(item.kind === 'tool' ? item.permission : item.kind === 'permission' ? item : undefined)?.auto

/** One count after the steps' summary: a dot, a comma for screen readers, and the words in their colour (none: the row's own). */
function StepCount({ className, count, children }: { className?: string; count: 'failed' | 'denied'; children: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className="text-faint">
        ·
      </span>
      <span className="sr-only">, </span>
      <span className={className ? `${STATE_MARK} ${className}` : 'shrink-0'} data-failed-count={count === 'failed' || undefined} data-denied-count={count === 'denied' || undefined}>
        {children}
      </span>
    </>
  )
}

/**
 * "Edited 2 files, ran 1 command · 2 failed · 1 denied" (stepSummary), read with commas; denied (by the user) and
 * blocked (by Kothar) in their verdict pills' colours. Failed is red only when the turn ended on it (stuck): one the
 * agent got past is part of the work. The words give way first (cut, with the whole in a hint) so the
 * counts stay in view.
 */
function StepCounts({ summary, failed, stuck, denied, blocked }: { summary: string; failed: number; stuck: boolean; denied: number; blocked: number }) {
  return (
    <span className={ROW_GAP6}>
      <Hint text={summary} whenCut>
        <span className="min-w-0 truncate" data-step-summary>
          {summary}
        </span>
      </Hint>
      {failed > 0 && (
        <StepCount className={stuck ? 'text-red' : undefined} count="failed">
          {failed} failed
        </StepCount>
      )}
      {denied > 0 && (
        <StepCount className={VERDICT_TEXT.denied} count="denied">
          {denied} denied
        </StepCount>
      )}
      {blocked > 0 && (
        <StepCount className={VERDICT_TEXT.blocked} count="denied">
          {blocked} blocked
        </StepCount>
      )}
    </span>
  )
}

/**
 * Whether a transcript row draws the same as before: every prop the same, where the chat counts as the same while
 * nothing a row reads of it changed (row-facts.ts): a streamed chunk, a new step or message, or a page loaded or let go
 * of redraws only the rows whose items stand differently now (the newest, the last reply…), not every loaded row. A
 * row's items count as the same when they're the same items, though folding them made a new row or list; `enter`, the
 * motion a row mounts with, is read only as it mounts.
 */
export function sameRow<P extends { chat: ChatView }>(before: P, after: P) {
  const keys = Object.keys(after) as (keyof P)[]
  if (keys.length !== Object.keys(before).length) return false
  const ok = keys.every((key) => {
    if (key === 'chat' || key === 'enter') return true
    if (key === 'row') return sameFold(before[key] as Fold, after[key] as Fold)
    if (key === 'steps') return sameItems(before[key] as Item[], after[key] as Item[])
    // Only a message's attached files read the context (whether each is pinned): it arrives just after a chat opens,
    // and every other row drew again for it.
    // Only a changes line and an extension's card read which extensions are on (where its rows open, whether it can).
    if (key === 'changeTargets') return Object.is(before[key], after[key]) || !itemsOfRow(after).some(readsTargets)
    if (key === 'contextItems') return Object.is(before[key], after[key]) || !itemsOfRow(after).some(hasAttachments)
    // A row draws only the details offered for its own messages: a chat just opened borrows the last chat's until its
    // own arrive, which differ only in which messages they're for.
    if (key === 'messageDetails') {
      const [was, now] = [before[key], after[key]] as (readonly MessageDetailInfo[] | undefined)[]
      return Object.is(was, now) || detailsOfRow(was, itemsOfRow(after)) === detailsOfRow(now, itemsOfRow(after))
    }
    return Object.is(before[key], after[key])
  })
  return ok && sameInfo(before.chat, after.chat) && sameStanding(before.chat, after.chat, itemsOfRow(after))
}

type Fold = { at: number; item: Item; step?: true } | { at: number; steps: Item[] }
const readsTargets = (item: Item) => item.kind === 'changes' || (item.kind === 'note' && !!item.card && !!item.extension)
const hasAttachments = (item: Item) => item.kind === 'user' && !!item.attachments?.length
/** The details as these items' row sees them (detailsFor): each with only the entries among the items'. */
function detailsOfRow(details: readonly MessageDetailInfo[] | undefined, items: readonly Item[]) {
  const entries = new Set(items.flatMap((item) => ('entry' in item && item.entry !== undefined ? [item.entry] : [])))
  return JSON.stringify(details?.map((d) => (d.entries ? { ...d, entries: d.entries.filter((e) => entries.has(e)) } : d)))
}
const sameItems = (a: readonly Item[], b: readonly Item[]) => a === b || (a.length === b.length && a.every((item, i) => item === b[i]))
function sameFold(a: Fold, b: Fold) {
  if (a === b) return true
  if (a.at !== b.at) return false
  if ('steps' in a || 'steps' in b) return 'steps' in a && 'steps' in b && sameItems(a.steps, b.steps)
  return a.item === b.item && a.step === b.step
}
/** The items a row's props draw: a row's item or steps, a step list's steps, or an item. */
function itemsOfRow(props: object): readonly Item[] {
  const p = props as { row?: Fold; steps?: Item[]; item?: Item }
  if (p.row) return 'steps' in p.row ? p.row.steps : [p.row.item]
  return p.steps ?? (p.item ? [p.item] : [])
}

/** What names an item however much of its chat is loaded: its log entry, or a tool call's id; none for streamed thinking. */
export const itemId = (item: Item) =>
  'entry' in item && item.entry !== undefined ? String(item.entry) : item.kind === 'tool' ? `tool:${item.toolId}` : undefined

/** A turn's steps folded into one row with their counts; denied steps, and failed ones the turn ended on, stay in view under it while folded. */
export const TurnSteps = memo(function TurnSteps({ steps, ...props }: Omit<ItemProps, 'item' | 'at'> & { steps: Item[] }) {
  const blocked = steps.filter(blockedStep).length
  // The steps end their reply (a tool call after its last words): the reply's Copy and ⋯ go under them.
  const { replyTails, stuck } = liveFacts(props.chat)
  const pinned = steps.flatMap((item, i) => (stuck.has(item) || deniedStep(item) ? [{ item, i }] : []))
  const ends = replyTails.has(steps.at(-1)!)
  const text = replyTails.get(steps.at(-1)!)
  const row = (
    <Row
      quiet
      fold={foldKey(props.chat.id, 'steps', steps.map(itemId).find(Boolean))}
      summary={<StepCounts summary={stepSummary(steps)} failed={steps.filter(failedStep).length} stuck={steps.some((s) => stuck.has(s))} denied={steps.filter(deniedStep).length - blocked} blocked={blocked} />}
      closed={
        pinned.length > 0 && (
          <StepList>
            <div className={STEP_LIST} data-failed-steps>
              {pinned.map(({ item, i }) => (
                <ItemView key={i} item={item} {...props} />
              ))}
            </div>
          </StepList>
        )
      }
    >
      <StepList>
        <div className={STEP_LIST}>
          {steps.map((item, i) => (
            <ItemView key={i} item={item} {...props} />
          ))}
        </div>
      </StepList>
    </Row>
  )
  return ends ? (
    <ReplyEnd text={text} {...props}>
      {row}
    </ReplyEnd>
  ) : (
    row
  )
}, sameRow)

/** One transcript row. Memoized (sameRow): a streamed chunk doesn't redraw it. */
export const ItemView = memo(function ItemView(props: ItemProps) {
  const facts = liveFacts(props.chat)
  const newest = facts.newest === props.item
  // A step inside a turn's opened steps leaves the reply's foot to the steps' row (TurnSteps).
  const ends = !useContext(InStepList) && facts.replyTails.has(props.item)
  const text = facts.replyTails.get(props.item)
  const body = <ItemBody {...props} />
  return (
    <>
      {newest && <NewestMessageKey />}
      {ends ? (
        <ReplyEnd text={text} {...props}>
          {body}
        </ReplyEnd>
      ) : (
        body
      )}
    </>
  )
}, sameRow)

function ItemBody(props: ItemProps) {
  const { item, chat, contextItems, connected, send, space, select, openChat, chatName, revealOf, openPanel, failed } = props
  const promptProps = { chat, connected, send, space, select }
  const live = useContext(LiveChat)
  const listed = useContext(InStepList)
  const actions = (kind: 'user' | 'work' | 'talk', entry?: number, className?: string, only: 'marked' | 'unmarked' = 'unmarked') =>
    props.messageActions?.length ? (
      <MessageActions
        actions={props.messageActions}
        chatId={chat.id}
        entry={entry}
        kind={kind}
        connected={connected}
        send={send}
        className={className}
        only={only}
      />
    ) : null
  // The ⋯ with what the user can do to the message itself.
  const menu = (kind: 'user' | 'work' | 'talk', entry: number | undefined, label: string, className?: string, more?: () => MessageMenuItem[]) =>
    entry === undefined ? null : (
      <MessageMenu
        label={label}
        items={more ? () => [...more(), deleteItem(chat, entry, kind, send)] : [deleteItem(chat, entry, kind, send)]}
        connected={connected}
        className={className}
      />
    )
  // The folded rows under a message, full width so an unfolded one has room.
  const details = (kind: 'user' | 'work' | 'talk', entry?: number) => {
    const offered = detailsFor(props.messageDetails, kind, entry)
    return offered.length && entry !== undefined ? (
      <div className="flex w-full flex-col">
        <MessageDetails details={offered} chatId={chat.id} entry={entry} connected={connected} send={send} views={props.detailViews} />
      </div>
    ) : null
  }
  // The log's own word on it never changes, so a row drawn once has it.
  // oxlint-disable-next-line react/refs -- the latest chat has the entry whenever its item is here to draw
  const outsideOf = (permission?: Permission) => blockedOutside(live.current ?? chat, permission)
  switch (item.kind) {
    case 'report': {
      const branch = item.from === undefined ? chat.workerBranches?.[item.chatId] : undefined
      return (
        <>
          <ReportCard
            item={item}
            chatId={chat.id}
            id={item.entry !== undefined ? `e${item.entry}` : props.at === undefined ? undefined : String(props.at)}
            open={openChat?.(item.chatId)}
            {...(reportTask(item, chat.items, chatName) && { task: reportTask(item, chat.items, chatName) })}
            review={
              branch ? (
                <WorkerReview spaceId={chat.id} workerId={item.chatId} branch={branch} connected={connected} send={send} />
              ) : item.reviewed ? (
                // Its changes were merged, squashed or discarded: that, not where they waited.
                <div className="text-sm text-muted" data-worker-reviewed>
                  {reviewedWords(item.reviewed)}
                </div>
              ) : (
                // Its copy is gone (its work sent for review): what it changed, as it reported it.
                item.summary && (
                  <div className="flex flex-col text-sm text-muted" data-worker-summary>
                    {item.summary.map((line) => (
                      <span key={line}>{line}</span>
                    ))}
                  </div>
                )
              )
            }
            actions={
              <>
                {actions('work', item.entry, undefined, 'marked')}
                {actions('work', item.entry)}
                {menu(
                  'work',
                  item.entry,
                  item.space ? 'More for this message' : 'More for this report',
                  undefined,
                  item.space
                    ? () => [openSpaceItem(openChat?.(item.chatId))]
                    : item.from === undefined
                      ? () => [openSubagentItem(openChat?.(item.chatId))]
                      : undefined,
                )}
              </>
            }
          />
          {details('work', item.entry)}
        </>
      )
    }
    case 'user':
      return (
        <UserItem
          item={item}
          chat={chat}
          contextItems={contextItems}
          connected={connected}
          send={send}
          menu={(className, more) => menu('user', item.entry, 'More for this message', className, more)}
          actions={actions('user', item.entry, 'mt-6')}
          marks={actions('user', item.entry, 'mt-6', 'marked')}
          details={details('user', item.entry)}
        />
      )
    case 'text':
      // A retry that started its reply over draws nothing in place of the repeated words (liveFacts.repeats).
      if (liveFacts(chat).repeats.has(item)) return <span hidden data-repeat />
      return (
        // Wraps so a bookmark's mark sits in one line under the text. The reply's Copy and ⋯ are at its foot (ReplyEnd).
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
          <div className="w-full min-w-0">
            <ReplyActionsScope
              canSend={connected && !chat.archived && !chat.worker}
              latest={isLatestReply(chat, item)}
              sendText={(text) => {
                // The chat as it is now: this row doesn't redraw when only the chat's status changes.
                const now = live.current ?? chat
                send(replyMessage(now, text))
                return replyOutcome(now)
              }}
            >
              <Revealed item={item} revealOf={revealOf}>
                {/* Still being typed out, it's drawn as a reply still arriving is, so half a code block or a lone ** never shows. */}
                {(text) => <Markdown className={ASSISTANT} text={text} draft={text !== item.text} />}
              </Revealed>
            </ReplyActionsScope>
          </div>
          {actions('talk', item.entry, undefined, 'marked')}
          {details('talk', item.entry)}
        </div>
      )
    case 'error':
      return (
        <TurnError
          item={item}
          live={liveFacts(chat).last === item && chat.status !== 'idle'}
          tooOld={engineTooOld(chat.items, item)}
          closed={closedWords(chat, item, chatName)}
          {...(failed && item.entry === failed.entry && { failed })}
        />
      )
    case 'usage':
      return <UsageCard item={item} />
    case 'changes':
      return (
        <ChangesLine
          chatId={chat.id}
          changeKey={item.key}
          items={item.items}
          {...(props.changeTargets && { targets: props.changeTargets })}
          connected={connected}
          send={send}
          {...(openPanel && { openPanel })}
          {...(props.noteViews && { noteViews: props.noteViews })}
          {...(props.detailViews && { detailViews: props.detailViews })}
        />
      )
    case 'note': {
      const { extension, panel, card } = item
      if (extension && item.view) {
        return (
          <NoteView
            chatId={chat.id}
            extension={extension}
            view={item.view}
            text={item.text}
            offered={props.noteViews}
            views={props.detailViews}
            connected={connected}
            send={send}
          />
        )
      }
      const open = extension && panel && openPanel ? () => openPanel(extension, panel, item.action) : undefined
      // A card's button sends its action to its panel (the note's), then opens that panel, unless it says not to.
      const press =
        extension && openPanel
          ? (button: ExtensionNoteCardButton) => {
              const to = button.panel ?? panel
              if (!to) return
              if (button.open !== false) return openPanel(extension, to, button.action)
              if (connected) send({ type: 'extension.panel.action', chatId: chat.id, extension, panel: to, action: button.action })
            }
          : undefined
      const inactive = cardInactive(extension, props.changeTargets)
      if (card) return <NoteCard card={card} text={item.text} extension={extension} open={open} press={press} {...(inactive && { inactive })} />
      if (!open || inactive) return <div className="text-sm text-muted">{item.text}</div>
      return (
        <button
          className="w-fit text-left text-sm text-muted underline decoration-faint underline-offset-2 hover:text-text"
          onClick={open}
        >
          {item.text}
        </button>
      )
    }
    case 'thinking': {
      const now = liveFacts(chat).thinking === item
      // A cache of when it arrived, not state: the row draws again with every chunk while it's the newest.
      if (now) noteThinking(chat.id, item.text)
      return (
        <Row
          quiet
          summary={
            now ? (
              // While it arrives: Thinking… with the Working… shimmer, and its newest line beside it, cut to one line.
              <>
                <span className="shimmer shrink-0 italic">Thinking…</span>
                <span className="min-w-0 flex-1 basis-0 truncate text-faint" data-thought-line>
                  {latestThought(item.text)}
                </span>
              </>
            ) : (
              <span className="italic">{thoughtFor(chat.id, item.text)}</span>
            )
          }
        >
          <div className="mt-2 mb-4 ml-13 max-h-320 overflow-y-auto border-l-2 pl-12 text-sm leading-[1.5] whitespace-pre-wrap">
            <Revealed item={item} revealOf={revealOf}>
              {(text) => text}
            </Revealed>
          </div>
        </Row>
      )
    }
    case 'tool': {
      const mcpTitle = mcpToolTitle(item.name)
      // Only a done call says what it did ("Started process web"); one running, waiting, failed, denied or stopped
      // says what it was asked to do ("Start process web").
      const said = toolLabel(item.name, item.input, chatName, item.state === 'done')
      // A failed call's row says why (the error's first line), in place of its arguments, which open the row still shows.
      const why = said && failedStep(item) ? failureLine(item.output) : undefined
      const named = (said && why ? { label: said.label, detail: why } : said) ?? (mcpTitle && { label: mcpTitle, detail: item.summary })
      // Its subagent reported: the report's heading names the task, so the step doesn't say it again (opened, the call's
      // arguments still show it whole).
      const label = named && startedReported(chat, item) ? { label: named.label } : named
      // An engine's own tool in plain words, its command or path beside it as it's typed; opened, the row names the tool.
      const step = label ? undefined : stepLabel(item.name, item.toolKind, item.summary, item.state === 'done')
      // A running call's name carries the Working… shimmer (stepped, paused while the window is in the background).
      const running = item.state === 'running' ? 'shimmer' : ''
      // What an edit changes, while it runs or waits for a yes and once done; a failed, denied or stopped edit changed
      // nothing, so it shows none.
      const diffs = item.diffs?.length && (item.state === 'running' || item.state === 'waiting' || item.state === 'done') ? item.diffs : undefined
      // Blocked for being outside the folders: said under the row in the user's words, in place of the agent's advice.
      const outside = outsideOf(item.permission)
      // An edit's own word that it's done ("Edited") says nothing its diff below doesn't; a longer output still shows.
      const saidByDiff = !!diffs && item.state === 'done' && namesPath(item.summary) && !item.output.trim().includes('\n')
      const row = (
        <Row
          // Starting a subagent is a step like any other, not a filled bar between the reply and its report card.
          quiet={STARTS_SUBAGENT.has(kotharToolName(item.name) ?? '')}
          fold={foldKey(chat.id, 'tool', itemId(item))}
          summary={
            <>
              {label ? (
                <>
                  <span className={`${TOOL_LABEL} ${label.detail ? (why ? SHARES_ROW_WITH_WHY : SHARES_ROW) : ''} ${running}`}>{label.label}</span>
                  <span className={TOOL_DETAIL}>{label.detail}</span>
                </>
              ) : (
                <>
                  <span className={`${step ? STEP_LABEL : TOOL_NAME} ${running}`}>{step ?? item.name}</span>
                  <span className={TOOL_INPUT}>
                    {item.summary}
                  </span>
                </>
              )}
              {diffs && <DiffCounts diffs={diffs} />}
              {item.permission && !quietlyAllowed(chat, item.permission) && <Verdict permission={item.permission} />}
              {item.state === 'running' ? (
                // How long it's run, ticking in place (LiveTime): the row doesn't render again each second.
                <span className="shrink-0 text-sm text-muted" data-running-time>
                  <span className="sr-only">Running for </span>
                  <LiveTime since={toolSince(chat.id, item)} />
                </span>
              ) : (
                item.state !== 'done' &&
                !(item.state === 'error' && deniedStep(item)) && (
                  // A lone failed step the agent got past is as quiet as a folded one; in an opened list, red says which it was.
                  <span className={`${STATE_MARK} ${item.state === 'error' && !listed && !liveFacts(chat).stuck.has(item) ? 'text-muted' : (TOOL_STATES[item.state] ?? 'text-faint')}`}>{TOOL_STATE_WORDS[item.state]}</span>
                )
              )}
            </>
          }
        >
          {(label || step) && (
            <div className={TOOL_REAL_NAME} data-testid="tool-real-name">
              {item.name}
            </div>
          )}
          {!label && namesPath(item.summary) && (
            <pre className={`${BODY} border-t pl-26 whitespace-pre-wrap wrap-anywhere`} data-testid="tool-summary">
              <LinkedText text={item.summary} />
            </pre>
          )}
          {label && (
            <CopyBlock label="Copy arguments" text={rawArguments(item.input, item.summary)}>
              <pre className={`${BODY} border-t pl-26 text-muted`} data-testid="tool-arguments">
                <LinkedText text={rawArguments(item.input, item.summary)} />
              </pre>
            </CopyBlock>
          )}
          {!saidByDiff && !outside && (
            <CopyBlock label="Copy output" text={item.output}>
              <pre className={`${BODY} border-t pl-26`}>
                {(item.output && <LinkedText text={item.output} />) ||
                  (item.state === 'running' ? (
                    <Dots label="running" />
                  ) : item.state === 'waiting' ? (
                    'Waiting for approval…'
                  ) : item.images?.length ? (
                    'No text output'
                  ) : (
                    'No output'
                  ))}
              </pre>
            </CopyBlock>
          )}
        </Row>
      )
      const shown =
        item.images?.length || item.frame || diffs || outside ? (
          <div className="flex flex-col gap-4">
            {row}
            {outside && <OutsideLine chat={chat} />}
            {diffs && <EditDiffs diffs={diffs} chatId={chat.id} toolId={item.toolId} />}
            {!!item.images?.length && <ToolImages paths={item.images} />}
            {item.frame && <ToolFrameView chatId={chat.id} frame={item.frame} send={send} connected={connected} running={chat.status === 'running'} />}
          </div>
        ) : (
          row
        )
      if (item.permission?.outcome !== 'pending') return shown
      // The card right under it asks the same thing in full, so the step waits to show until it's answered. Not one that
      // carries more than the card does: what an edit would change, a picture, an app.
      const carries = !!diffs || !!item.images?.length || !!item.frame
      return (
        <div className="flex flex-col gap-6">
          {carries && shown}
          <PermissionPrompt permission={item.permission} {...promptProps} />
        </div>
      )
    }
    case 'question': {
      if (item.outcome === 'pending') {
        return <QuestionCard key={item.requestId} item={item} {...promptProps} />
      }
      const answerOf = (question: string) => item.answers?.[question]?.join(', ')
      return (
        <Row
          summary={
            <>
              <span className="min-w-0 flex-1 truncate">
                {item.questions.map((q, i) => (
                  <Fragment key={i}>
                    {i > 0 && <span className="text-faint"> · </span>}
                    <span className="font-semibold">{q.header}</span>
                    {item.outcome === 'answered' && (
                      <>
                        <span className="text-faint"> → </span>
                        {answerOf(q.question)}
                      </>
                    )}
                  </Fragment>
                ))}
              </span>
              {item.outcome !== 'answered' && (
                <span data-verdict className={`${PILL} ${VERDICT_COLORS.cancelled}`}>
                  {item.outcome === 'skipped' ? 'Skipped' : VERDICTS.cancelled}
                </span>
              )}
              {item.elsewhere && <AnsweredElsewhere />}
            </>
          }
        >
          <div className={`${BODY} flex flex-col gap-6 border-t pl-26`}>
            {item.questions.map((q, i) => (
              <div key={i}>
                <div>{q.question}</div>
                <div className="text-text">{answerOf(q.question) ?? '—'}</div>
              </div>
            ))}
          </div>
        </Row>
      )
    }
    case 'permission':
      if (item.outcome === 'pending') {
        return <PermissionPrompt permission={item} {...promptProps} />
      }
      // What it asked to do: whether it then did, only its step (it has none here) would say.
      const asked = stepLabel(item.name, item.toolKind, item.summary, false)
      return (
        <div className="flex flex-col gap-4">
          <Row
            summary={
              <>
                <span className={asked ? STEP_LABEL : TOOL_NAME}>{asked ?? item.name}</span>
                <span className={TOOL_INPUT}>
                  {item.summary}
                </span>
                <Verdict permission={item} />
              </>
            }
          >
            {asked && (
              <div className={TOOL_REAL_NAME} data-testid="tool-real-name">
                {item.name}
              </div>
            )}
            <CopyBlock label="Copy input" text={JSON.stringify(item.input, null, 2)}>
              <pre className={`${BODY} border-t pl-26`}>
                <LinkedText text={JSON.stringify(item.input, null, 2)} />
              </pre>
            </CopyBlock>
          </Row>
          {outsideOf(item) && <OutsideLine chat={chat} />}
        </div>
      )
  }
}

/** The reply as it streams in, typed out rather than shown in the bursts the engine sends. */
export function StreamingText(props: { name: string; text: string; from: RevealFrom; smooth: boolean }) {
  const text = useReveal(props.name, props.text, props.from, props.smooth)
  // Paths in a reply still streaming aren't links: a half-typed one would be asked about.
  return (
    <NoFileLinks>
      <Markdown className={`streaming ${ASSISTANT}`} text={text} draft />
    </NoFileLinks>
  )
}
