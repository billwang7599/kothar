// The message box: typing (with its draft kept), attachments, model and thinking pickers, and one round Send-or-Stop button.
import { memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { m } from 'motion/react'
import { type ChatStatus, type ClientMessage, type ComposerToggleInfo, type QueuedMessage, type ThinkingLevel, type WorkFolder } from '@kothar/core/shared'
import { Button, Hint, MOTION, showToast, useEdgeFade } from '../controls.tsx'
import { blockedWords, EngineBlockContext } from '../engine-state.tsx'
import { Menu, MoreButton } from '../menu.tsx'
import { Icon } from '../panel-icons.tsx'
import { bindingOf, formatBinding, useBindings, useShortcuts } from '../shortcuts.ts'
import { draftOf, draftQuotesOf, flushDrafts, saveDraft, saveDraftQuotes, saveDraftSoon, setStashInBox, stashFromBox, takeStashedDraft, useStashedCount } from '../drafts.ts'
import { ESC_TAKERS, escStops, plainEsc } from '../esc-stops.ts'
import { applyEdit, continueList, indentList } from '../lists.tsx'
import { type ChatView, type modelMenu } from '../state.ts'
import { FILE_CHIP, FileName, PaperclipIcon, type Pending } from './attachments.tsx'
import { attachmentNotes, isLarge } from './use-attachments.ts'
import { formatBytes } from '../format.ts'
import { ModePicker } from './mode-picker.tsx'
import { ModelPicker } from './model-picker.tsx'
import { cycleProfile, PermissionChip, ProfileNotice } from './permission-chip.tsx'
import { useSteady } from '../quiet.ts'
import { QuoteCards, quoted, showQuoted, splitQuotes, withQuotes, type Quote } from './quote.tsx'
import { historyStep, sentMessages } from './message-history.ts'
import { isBigPaste, pasteName } from './big-paste.ts'
import { takeComposerFocus } from '../composer-focus.ts'
import { BY_FINGER, typesByTouch } from '../layout.ts'
import { reducedMotion } from '../reduced-motion.ts'

import { SettingsLinkContext } from '../extension-links.ts'
import { late } from '../late.ts'
import type { KnownBox, KnownRow, Sending } from './known-commands.ts'
import { matchingSkills, slashQuery, SlashPicker, useSlashSkills, withSkill, type SlashSkill } from './slash-skills.tsx'

// The toolbar's parts and the box's other neighbours, memoized: what's typed reaches none of them, so with the steady
// handlers below a keystroke draws only the box (and Send, the moment it turns on or off), never a picker, menu or hint.
const QuietModelPicker = memo(ModelPicker)
const QuietPermissionChip = memo(PermissionChip)
const QuietModePicker = memo(ModePicker)
const QuietProfileNotice = memo(ProfileNotice)
const QuietQuoteCards = memo(QuoteCards)

/** The box itself, shared with the Inbox's (inbox-compose.tsx): a raised sheet that lifts to the floating shadow while you
 * type (DESIGN.md → Surfaces). The border turns accent at once (focus never animates), the shadow follows over --base. */
export const BOX = '@container relative z-1 rounded-xl border transition-[box-shadow] duration-(--base) has-[textarea:focus]:border-accent'
export const BOX_READY = 'bg-elevated shadow-raised has-[textarea:focus]:shadow-floating'
/** The text in it. */
export const BOX_TEXT =
  'block max-h-[calc(12lh+16px)] min-h-[calc(1lh+16px)] w-full resize-none border-none bg-transparent px-12 shadow-none py-8 text-body leading-[1.5] field-sizing-content'
/** The row under the text. */
export const BOX_ROW = 'flex flex-wrap items-center gap-x-4 gap-y-4 px-6 pb-6'

export const SEND_HINT = 'Enter to send · Shift+Enter for a new line'
export const FORCE_STOP_HINT = 'Click Stopping… again to force stop'
/**
 * Stop's hint while the turn runs. Stop ends this reply only: what waits in the queue goes at once after it, which the
 * hint says. Not while a waiting message is open to edit, as that holds the queue (turn-queue.ts).
 */
export function stopHint(queue: readonly Pick<QueuedMessage, 'byUser' | 'editing'>[] = []) {
  if (!queue.length || queue.some((q) => q.editing)) return 'Stops this reply · Esc'
  return `Stops this reply · Esc. ${queue.length === 1 && queue[0]!.byUser ? 'Your waiting message' : 'What’s waiting'} goes next`
}

const WAITING_ON: Record<ChatStatus, string> = {
  idle: 'Message',
  running: 'Working…',
  waiting: 'Waiting for your approval…',
  stopping: 'Stopping…',
}

/**
 * What a waiting chat waits on, when it isn't an approval card or a question: the connection to come back (a turn cut
 * off by a network error, held until it's back), the engine's service (one cut off as it was overloaded or down), or
 * something else the user can answer above the box.
 */
export type WaitsOn = 'connection' | 'service' | 'paused' | 'you'
const WAITS_ON: Record<WaitsOn, string> = { connection: 'Waiting for the connection…', service: 'Waiting for the service…', paused: 'Paused…', you: 'Waiting for you…' }

/** Paused until it goes on by itself (a usage limit's reset, said in the line above): a message goes now instead. */
export const PAUSED_WORDS = { placeholder: 'Paused. Enter sends it now', hint: 'Sends it now, instead of waiting to resume' } as const

/**
 * An extension waits on the user (a plan to approve, Chrome handed over), not on an approval card or a question: the
 * agent isn't working, so the box reads as the user's turn. A message answers what waits and goes to the agent (core
 * turn.ts: it ends the wait), so the words say that, with no "when" for a narrow box to cut off (sweep2 PL-04, PL-05).
 */
export const WAITS_ON_YOU_WORDS = { placeholder: 'Write back, or answer above', hint: 'Goes to the agent as your answer · Esc stops' } as const

/** The box while the window has lost its connection to Kothar: still typeable, and the draft is kept. */
export const RECONNECTING_PLACEHOLDER = 'Reconnecting to Kothar… Type now, send once it’s back'
const RECONNECTING_HINT = 'Sends once Kothar reconnects'
/** Said under the text, once Enter is pressed while the window can't reach Kothar: the placeholder that said so is gone. */
export const CANT_SEND_YET = 'Can’t send until Kothar reconnects. Your message stays here.'

/** A refused key press visibly lands: one small sideways nudge of the box (INTERACTIONS.md 11); none with reduced motion. */
function nudge(el: Element | null | undefined) {
  if (!el?.animate || reducedMotion()) return
  el.animate([{ translate: '0' }, { translate: '3px' }, { translate: '-3px' }, { translate: '3px' }, { translate: '-3px' }, { translate: '0' }], {
    duration: 240,
    easing: 'ease-out',
  })
}

type ComposerWords = {
  placeholder: string
  /** Send's hover hint: what Send (and Enter) does now, and the other key. Send itself never changes. */
  hint: string
}

/**
 * What Enter and Send do in each state, said the same way by the placeholder and Send's hint. A steering engine takes
 * a message into a running or waiting turn; while stopping, or on one that can't steer (or whose session hasn't opened
 * yet, as when a subagent's report wakes its lead), or in a mode the turn isn't in, it's sent after the turn. The
 * placeholder uses the hint's own verb, so the two states read as the same sentence with a different when. The box never
 * grows a button or a line of text for this: Send's short hint says it, and that Esc stops the turn. waitsOn: a waiting
 * chat held for the connection or the service, where a message is sent now, in place of continuing the cut-off turn.
 */
export function composerWords(
  { status, steers, questionWaits, waitsOn }: { status: ChatStatus; steers: boolean; questionWaits: boolean; waitsOn?: WaitsOn },
  mac?: boolean,
): ComposerWords {
  if (status === 'idle') return { placeholder: WAITING_ON.idle, hint: SEND_HINT }
  if (status === 'waiting' && (waitsOn === 'connection' || waitsOn === 'service') && !questionWaits) {
    return { placeholder: `${WAITS_ON[waitsOn]} Enter sends it now`, hint: 'Sends it now, instead of continuing the cut-off turn' }
  }
  if (status === 'waiting' && waitsOn === 'you' && !questionWaits) return WAITS_ON_YOU_WORDS
  if (status === 'waiting' && waitsOn === 'paused' && !questionWaits) return PAUSED_WORDS
  const waitingOn = questionWaits ? 'Waiting for your answer…' : status === 'waiting' && waitsOn ? WAITS_ON[waitsOn] : WAITING_ON[status]
  if (status === 'stopping') return { placeholder: `${waitingOn} Enter sends it once it’s stopped`, hint: 'Sends it once the turn stops' }
  const esc = 'Esc'
  if (!steers) {
    return {
      placeholder: `${waitingOn} Enter sends it after this turn`,
      hint: `Sends it after this turn · ${formatBinding('Mod+Enter', mac)} sends now · ${esc} stops`,
    }
  }
  // Plain words for steering: what's typed joins the running turn. No "steers": that's our word, not the user's.
  const cardWaits = questionWaits || status === 'waiting'
  const steer = cardWaits ? `Adds it to this turn once you answer the ${questionWaits ? 'question' : 'card'}` : 'Adds it to this turn'
  return {
    placeholder: questionWaits ? 'Answer above, or type to add to this turn' : `${waitingOn} Type to add to this turn`,
    hint: `${steer} · ${formatBinding('Alt+Enter', mac)} queues · ${esc} stops`,
  }
}

/** The placeholder for a narrow box: what Enter does, without when. */
export const briefPlaceholder = (placeholder: string) => placeholder.replace(/ (at the next step|after this turn|once it’s stopped|now|to this turn)$/, '')

type ComposerProps = {
  chat: ChatView
  connected: boolean
  pending: Pending[]
  unattach: (removed: Pending[]) => void
  attach: (files: File[]) => Promise<void>
  /** Uploads a file whose upload failed again, in its chip. */
  retry?: (file: Pending) => void
  canSend: boolean
  canQueue: boolean
  canChange: boolean
  steers: boolean
  /** A question card waits for the user's answer. */
  questionWaits: boolean
  /** What a waiting chat waits on, when it's neither an approval nor a question (composerWords). */
  waitsOn?: WaitsOn
  menu: ReturnType<typeof modelMenu>
  setModel: (key?: string, thinking?: ThinkingLevel) => void
  stop: () => void
  /** Sends the text with the pending attachments; false when it can't be sent now, so the text stays. */
  /** modes: what the text goes in, when that isn't what's picked (`/plan fix it`), as QueuedMessage.modes. */
  submit: (text: string, steer?: boolean, modes?: string[]) => boolean
  /** Offers to stop the turn, so what's queued sends now. */
  interrupt: () => void
  /** Extensions' modes for this chat, in the mode picker beside the thinking level. */
  toggles?: readonly ComposerToggleInfo[]
  /** The modes aren't this chat's yet: the last chat's, drawn until this one's arrive (state.ts follow), or none. */
  togglesStale?: boolean
  send?: (m: ClientMessage) => void
  /** The permission chip's view: the chats above this one (nearest first) and Settings' work folder, with its switches. */
  permissions?: { above: ChatView[]; workFolder: WorkFolder; manage?: (profile: string) => void }
  /** The chat's setup choices, in the model menu's Setup group (not for a worker, which uses its space's). */
  /** Set to a function that adds text selected in the transcript to the box as a quote card (chat/quote.tsx). */
  quoteRef?: RefObject<((quote: Quote) => void) | null>
  /** The engine's own commands `/` offers before the skills, such as /usage (slash-skills.ts engineCommands). */
  commands?: readonly SlashSkill[]
}

/**
 * The message box. It keeps what's typed in its own state, so a keystroke re-renders only the box, never the
 * transcript above it, and the draft is written to localStorage once typing pauses.
 */
// Memoized: its chat and handlers stay the same while a reply streams (quiet.ts), so a streamed word skips it.
export const Composer = memo(function Composer(props: ComposerProps) {
  const { chat, connected, pending, unattach, attach, canSend, canQueue, canChange, steers, questionWaits, menu } = props
  const { setModel, stop } = props
  const [text, setTyped] = useState(() => draftOf(chat.id))
  const setText = (typed: string) => {
    setTyped(typed)
    saveDraftSoon(chat.id, typed)
  }
  // Quote cards above the text, kept with the draft. Each change is saved at once: they change only on a click or key.
  const [quotes, setQuotesNow] = useState<Quote[]>(() => draftQuotesOf(chat.id))
  const setQuotes = (next: Quote[]) => {
    setQuotesNow(next)
    saveDraftQuotes(chat.id, next)
  }
  useEffect(() => flushDrafts, [])
  const box = useRef<HTMLTextAreaElement>(null)
  const touched = useRef(false)
  /** Adds a quote card (not twice), and puts the cursor in the box, where it was left or after what's typed. */
  const addQuote = (quote: Quote) => {
    if (!quoted(quotes, quote.text)) flushSync(() => setQuotes([...quotes, quote]))
    const node = box.current
    if (!node) return
    node.focus()
    if (!touched.current) node.setSelectionRange(node.value.length, node.value.length)
  }
  const removeQuote = (index: number) => setQuotes(quotes.filter((_, at) => at !== index))
  /** Puts in a skill: the text renders at once (flushSync), then the caret goes after what went in. */
  const put = (next: { value: string; caret: number }) => {
    flushSync(() => setText(next.value))
    const node = box.current
    if (!node) return
    node.focus()
    node.setSelectionRange(next.caret, next.caret)
  }
  // ↑ and ↓ through the messages sent in this chat (message-history.ts): which one the box shows, and the box as it
  // was before the first ↑, which ↓ past the newest brings back. Typing ends it: what's in the box is the draft then.
  const browsing = useRef<{ at: number; draft: { text: string; quotes: Quote[] } } | undefined>(undefined)
  /** Steps through the history from a key press; false when there's nowhere to step, so the key moves the caret. */
  const browseHistory = (direction: -1 | 1) => {
    const sent = sentMessages(chat.items)
    const step = historyStep(sent.length, browsing.current?.at, direction)
    if (step === undefined) return false
    const draft = browsing.current?.draft ?? { text, quotes }
    const shown = step === 'draft' ? draft : (({ quotes: back, rest }) => ({ text: rest, quotes: back.map((q) => ({ text: q })) }))(splitQuotes(sent[step]!))
    browsing.current = step === 'draft' ? undefined : { at: step, draft }
    flushSync(() => {
      setText(shown.text)
      setQuotes(shown.quotes)
    })
    const node = box.current
    const caret = direction < 0 ? 0 : shown.text.length
    node?.setSelectionRange(caret, caret)
    return true
  }
  // A very large paste just attached as a file (big-paste.ts): its file's name, its text, and the box and selection it
  // was pasted into. Until the box changes, ⌘Z takes the file back and pastes the text into the box instead.
  type BigPaste = { name: string; text: string; value: string; start: number; end: number }
  const [bigPaste, setBigPaste] = useState<BigPaste>()
  const pasteAsFile = (node: HTMLTextAreaElement, pasted: string) => {
    const name = pasteName([...pending.map((p) => p.name), ...(bigPaste ? [bigPaste.name] : [])])
    setBigPaste({ name, text: pasted, value: node.value, start: node.selectionStart, end: node.selectionEnd })
    void attach([new File([pasted], name, { type: 'text/plain' })])
  }
  /** ⌘Z right after a large paste: the file goes and its text goes into the box, where it was pasted. */
  const pasteAsText = (node: HTMLTextAreaElement) => {
    const file = bigPaste && node.value === bigPaste.value ? pending.findLast((p) => p.name === bigPaste.name) : undefined
    if (!bigPaste || !file) return false
    setBigPaste(undefined)
    unattach([file])
    const caret = bigPaste.start + bigPaste.text.length
    applyEdit(node, { from: bigPaste.start, to: bigPaste.end, insert: bigPaste.text, selStart: caret, selEnd: caret })
    return true
  }
  const pastedFileShown = !!bigPaste && pending.some((p) => p.name === bigPaste.name)
  // Drafts set aside (drafts.ts), with ⌘S or by taking back a waiting message while the box holds something.
  const stashed = useStashedCount(chat.id)
  /** ⌘S: sets what's typed, its quote cards and its mode aside and empties the box; on an empty box, takes the newest back. */
  const toggleStash = (fromKeys = false) => {
    const node = box.current
    // Keys pressed while typing somewhere else, such as a note, are that field's ⌘S, not the chat's draft.
    const at = document.activeElement
    if (fromKeys && at !== node && at instanceof HTMLElement && (at.isContentEditable || at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement)) return
    const stashing = text.trim() !== '' || quotes.length > 0
    const modes = { send: props.send, toggles: props.togglesStale ? undefined : props.toggles }
    const back = stashing ? { text: '', quotes: [] } : takeStashedDraft(chat.id, modes)
    if (!back) return
    if (stashing) stashFromBox(chat.id, { text, quotes }, modes)
    browsing.current = undefined
    setBigPaste(undefined)
    flushSync(() => {
      setText(back.text)
      setQuotes(back.quotes)
    })
    node?.focus()
    node?.setSelectionRange(back.text.length, back.text.length)
  }
  // The latest ⌘S, for the command palette's Stash after this render (drafts.ts stashInOpenBox); none while it can't.
  const latestStash = useRef<(() => void) | undefined>(undefined)
  const canStash = (canSend || canQueue) && !chat.archived
  // The Switch permissions key (⌘⇧P, remappable): Always ask ⇄ Read only, with a toast and Undo. Shift+Tab is left
  // alone, so it always moves focus back, as in every other field.
  const { permissions, send } = props
  const canSwitch = !!permissions && !!send && connected && !chat.archived
  useShortcuts({
    stashDraft: canStash ? () => toggleStash(true) : undefined,
    switchPermissions: canSwitch ? () => cycleProfile({ chat, ...permissions, send }, true) : undefined,
  })
  // oxlint-disable-next-line react/refs -- the latest handler, for the palette's command after this render
  latestStash.current = canStash ? () => toggleStash() : undefined
  const keys = useBindings()
  // After a chat switch, the cursor goes in here (composer-focus.ts).
  useEffect(() => takeComposerFocus(chat.id, () => box.current, () => touched.current), [chat.id])
  // oxlint-disable-next-line react/refs -- the latest addQuote, for Quote's click after this render
  const latestQuote = useRef(addQuote)
  // oxlint-disable-next-line react/refs -- see above
  latestQuote.current = addQuote
  // The box, and how the chat's Quote adds a card to it, handed over once as the box mounts.
  const { quoteRef } = props
  // When an Esc last went to something other than the box, such as a popup it closed (esc-stops.ts).
  const escElsewhereAt = useRef(-Infinity)
  const attachBox = useCallback(
    (node: HTMLTextAreaElement | null) => {
      box.current = node
      if (!node) return
      const noteEsc = (e: globalThis.KeyboardEvent) => {
        if (e.key === 'Escape' && e.target !== node) escElsewhereAt.current = performance.now()
      }
      // Capture, so a popup that stops the key still gets noted before it closes.
      window.addEventListener('keydown', noteEsc, true)
      if (quoteRef) quoteRef.current = (quote: Quote) => latestQuote.current(quote)
      const letGoStash = setStashInBox(() => latestStash.current?.())
      return () => {
        window.removeEventListener('keydown', noteEsc, true)
        letGoStash()
        if (quoteRef) quoteRef.current = null
        box.current = null
      }
    },
    [quoteRef],
  )
  const fileInput = useRef<HTMLInputElement>(null)
  const slash = useSlashPicker(text, put, props.commands, {
    chat,
    menu,
    canChange,
    toggles: props.togglesStale || !connected ? undefined : (props.toggles ?? []),
    permissions: !!permissions && !!send,
    put,
    box,
    setMode: (mode, on) => steady.setMode(mode, on),
    usage: pending.length ? undefined : () => props.submit('/usage'),
    settings: useContext(SettingsLinkContext),
  })
  const archived = chat.archived
  const busy = chat.status !== 'idle'
  // Waiting on the user for something an extension asks above (a plan): nothing is working, so no "working" shimmer
  // and no red Stop; Send shows, ready once something's typed (Esc still stops).
  const yourTurn = chat.status === 'waiting' && (props.waitsOn === 'you' || props.waitsOn === 'paused') && !questionWaits
  const working = busy && !archived && !text && connected && !yourTurn
  const canAttach = canSend || canQueue
  const hasContent = text.trim() !== '' || pending.length > 0 || quotes.length > 0
  // Lost connection to Kothar: the box stays typeable and keeps its draft; Send waits until it's back. Nothing is
  // working that this window can see, so "Working…" and its shimmer give way to that.
  const reconnecting = !connected && !archived
  // Enter pressed while reconnecting: it can't send, so a quiet line under the text says so (once, however many
  // presses) until the connection's back. Never a toast, and what's typed stays.
  const [cantSend, setCantSend] = useState(false)
  if (cantSend && !reconnecting) setCantSend(false)
  // The chat's engine is on but not installed or not signed in (the banner above says so, with the way to fix it):
  // the box stays typeable and keeps the draft, but it looks unready, says why, and Send waits. Enter says why too,
  // rather than letting the core fail with something unrelated.
  const block = useContext(EngineBlockContext)(chat.run?.engine ?? chat.engine)
  const blocked = block && block.state !== 'off' && !busy && !archived && connected && canChange ? blockedWords(block) : undefined
  const sendable = canSend && !blocked
  // One in a mode the running turn isn't in (Plan first) waits for a turn of its own (the core's turn-queue.ts takesIn).
  const startsOwn = !props.togglesStale && props.toggles?.some((t) => t.on && !chat.turnModes?.includes(`${t.extension}\n${t.id}`))
  const statusWords = composerWords({ status: chat.status, steers: steers && !startsOwn, questionWaits, waitsOn: props.waitsOn })
  const words = reconnecting ? { placeholder: RECONNECTING_PLACEHOLDER, hint: RECONNECTING_HINT } : blocked ?? statusWords
  // By touch there's no Enter to press, and no room to say what typing does: only what the chat is doing.
  const placeholder = BY_FINGER ? words.placeholder.replace(/ (Enter|Type) .*/, '') : words.placeholder
  const canStop = busy && !archived && connected
  // One round button: Stop while a turn runs and the box is empty, Send otherwise (Send steers or queues mid-turn; by
  // touch, Stop then stays beside it).
  const sendShown = !busy || archived || hasContent || yourTurn
  const canInterruptAndSend = canQueue && chat.status !== 'stopping' && (hasContent || chat.queue.length > 0)
  // The agent gets each quote as a Markdown blockquote before the text, as when quotes went into the text itself.
  // Gives whether the text was a command of Kothar's own (/model): run here, with nothing sent.
  const submit = (steer = false) => {
    const sending = slash.toSend(text)
    if (!sending) return true
    if (blocked) {
      showToast({ message: blocked.toast })
      return
    }
    const { modes } = sending
    const words = withQuotes(quotes, sending.text)
    if (!(modes ? props.submit(words, steer, modes) : props.submit(words, steer))) return
    browsing.current = undefined
    setTyped('')
    saveDraft(chat.id, '')
    if (quotes.length) setQuotes([])
  }
  // Nothing to send (an empty or all-whitespace box, no files, nothing queued): ⌘Enter does nothing, so it never stops a turn.
  const interruptAndSend = () => {
    if (!canInterruptAndSend) return
    if (!submit()) props.interrupt()
  }
  // What the toolbar, the quote cards and Send are handed: the same functions every draw, each running the latest
  // version, so their memo holds while typing.
  const steady = useSteady({
    pickFiles: () => fileInput.current?.click(),
    setMode: (mode: ComposerToggleInfo, on: boolean) => props.send?.({ type: 'extension.toggle', chatId: chat.id, extension: mode.extension, toggle: mode.id, on }),
    openQuote: (index: number, from: HTMLElement) => {
      const quote = quotes[index]
      if (quote) showQuoted(chat.id, quote.text, from, { entry: quote.entry })
    },
    removeQuote,
    leaveQuotes: () => box.current?.focus(),
    send: () => submit(busy && steers),
  })
  const quoteTexts = useMemo(() => quotes.map((q) => q.text), [quotes])
  return (
    <div data-composer className="mx-auto max-w-column">
      {props.send && <QuietProfileNotice chat={chat} send={props.send} />}
      {/* The box and the `/` tray that grows out of its top edge, tucked behind it (SlashPicker). */}
      <div className="relative z-20">
      {slash.open && <SlashPicker {...slash.picker} />}
      <div
        className={`${BOX} ${sendable || canQueue || reconnecting ? BOX_READY : 'bg-bg'}`}
        // The intro's dots draw this box's border as the app comes in (intro-field.ts).
        data-hairline="outline"
      >
        {pending.length > 0 && <PendingFiles pending={pending} unattach={unattach} retry={props.retry} />}
        {pastedFileShown && (
          <p className="px-8 pt-6 text-sm text-faint" role="status" data-big-paste>
            Pasted as a file · {formatBinding('Mod+Z')} puts it in the box
          </p>
        )}
        <QuietQuoteCards quotes={quoteTexts} className="px-6" cardClassName="pt-6" open={steady.openQuote} remove={steady.removeQuote} leave={steady.leaveQuotes} />
        <div className="relative">
          {working && (
            <span
              className="shimmer pointer-events-none absolute inset-x-12 top-8 truncate text-body leading-[1.5] @max-[480px]:before:content-[attr(data-brief)]"
              data-status={chat.status}
              data-brief={briefPlaceholder(placeholder)}
              aria-hidden="true"
            >
              <span className="@max-[480px]:hidden">{placeholder}</span>
            </span>
          )}
          {/* dir="auto": Arabic or Hebrew runs right to left, from its first strong letter. Empty, it's left to right,
              so the placeholder and the working layer above still line up with the caret. */}
          <textarea
            ref={attachBox}
            aria-label="Message"
            dir="auto"
            {...slash.boxProps}
            onFocus={() => {
              touched.current = true
            }}
            className={BOX_TEXT}
            value={text}
            rows={1}
            placeholder={working ? undefined : archived ? 'Archived' : placeholder}
            aria-placeholder={working ? placeholder : undefined}
            disabled={!(canSend || canQueue || reconnecting)}
            data-engine-blocked={blocked ? '' : undefined}
            onChange={(e) => {
              browsing.current = undefined
              if (bigPaste) setBigPaste(undefined)
              slash.moved(e.target.selectionStart, e.target.value)
              setText(e.target.value)
            }}
            onSelect={(e) => slash.moved(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              const { types, files } = e.clipboardData
              const pasted = types.includes('text/plain') ? e.clipboardData.getData('text/plain') : ''
              if (isBigPaste(pasted)) {
                e.preventDefault()
                pasteAsFile(e.currentTarget, pasted)
                return
              }
              if (types.includes('text/plain') || !files.length) return
              e.preventDefault()
              void attach([...files])
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              // ↑ from an empty box (caret at the start) brings back the last message sent here, and further ones;
              // ↓ (caret at the end) steps forward, then back to what was in the box. Before the `/` picker while
              // browsing, so a past message that starts with / doesn't take the arrows.
              if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                const node = e.currentTarget
                const { selectionStart: start, selectionEnd: end, value } = node
                const up = e.key === 'ArrowUp'
                const from = up ? start === 0 && end === 0 && (!!browsing.current || !value) : !!browsing.current && start === value.length && end === value.length
                if (from && browseHistory(up ? -1 : 1)) {
                  e.preventDefault()
                  return
                }
              }
              if (slash.key(e)) return
              // ⌘Z (Ctrl+Z) right after a large paste puts its text in the box instead of the file; another ⌘Z then
              // takes that back as usual.
              if (bindingOf(e) === 'Mod+Z' && pasteAsText(e.currentTarget)) {
                e.preventDefault()
                return
              }
              // Backspace in an empty box takes back the last quote.
              if (e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.currentTarget.value && quotes.length) {
                e.preventDefault()
                removeQuote(quotes.length - 1)
                return
              }
              // Lists: a new line (Shift+Enter) continues one, Tab and Shift+Tab nest a list line.
              const listKey = e.key === 'Tab' ? !e.altKey && !e.metaKey && !e.ctrlKey : e.key === 'Enter' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey
              if (listKey) {
                const box = e.currentTarget
                const { value, selectionStart, selectionEnd } = box
                const edit = e.key === 'Tab' ? indentList(value, selectionStart, selectionEnd, e.shiftKey) : continueList(value, selectionStart, selectionEnd)
                if (edit) {
                  e.preventDefault()
                  applyEdit(box, edit)
                  return
                }
              }
              // Esc stops the turn, since Stop gives its place to Send while something is typed. Not while stopping (a
              // second Stop force-stops, which takes a click) or when a menu, dialog or sheet should take the key. Nor
              // just after an Esc closed a popup and put the cursor back here: a quick double Esc only closes it.
              if (plainEsc(e)) {
                if (!canStop || chat.status === 'stopping' || document.querySelector(ESC_TAKERS)) return
                if (!escStops(escElsewhereAt.current, performance.now())) return
                e.preventDefault()
                stop()
                return
              }
              if (e.key !== 'Enter' || e.shiftKey) return
              // On a touch keyboard Return adds a line and Send sends: there's no Shift+Return to type a second line,
              // and a stray Return would start an agent working. ⌘Return (a tablet's keyboard) still sends.
              if (typesByTouch() && !e.metaKey && !e.ctrlKey) return
              e.preventDefault()
              if (reconnecting) {
                if (!hasContent) return
                nudge(e.currentTarget.closest('[data-hairline]'))
                setCantSend(true)
                return
              }
              const emptyWithQueue = !hasContent && chat.queue.length > 0
              if (busy && (e.metaKey || e.ctrlKey || emptyWithQueue)) interruptAndSend()
              else submit(steers && !e.altKey)
            }}
          />
        </div>
        {cantSend && reconnecting && (
          <m.p className="px-12 pb-4 text-sm text-muted" role="status" data-cant-send {...MOTION.rise}>
            {CANT_SEND_YET}
          </m.p>
        )}
        {/*
          One calm row: Attach on the left; the model chip, permissions, mode, Stop and Send on the right. Only the model
          chip has words, and they're never cut short. Below 380 px of composer (its @container), Attach and the mode
          move into one ⋯ menu instead of squeezing; should the row still not fit, the right group wraps onto a line of
          its own, whole.
        */}
        <div className={BOX_ROW} data-composer-toolbar>
          <AttachButton canAttach={canAttach} pick={steady.pickFiles} />
          <ComposerMore
            canAttach={canAttach}
            attach={steady.pickFiles}
            modes={props.send ? props.toggles : undefined}
            modesDisabled={!connected || archived}
            setMode={steady.setMode}
          />
          {stashed > 0 && !text.trim() && !quotes.length && canAttach && !archived && (
            <Hint text={['Bring back the newest', formatBinding(keys.stashDraft ?? null)].filter(Boolean).join(' · ')}>
              <Button variant="ghost" size="small" className="shrink-0 text-muted" onClick={() => toggleStash()} data-stashed>
                {stashed > 1 ? `${stashed} stashed` : 'Stashed'}
              </Button>
            </Hint>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              void attach([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
          <span className="ml-auto flex shrink-0 items-center gap-4" data-composer-right>
            <QuietModelPicker menu={menu} disabled={!canChange} setModel={setModel} />
            {props.permissions && props.send && (
              <QuietPermissionChip
                chat={chat}
                above={props.permissions.above}
                workFolder={props.permissions.workFolder}
                manage={props.permissions.manage}
                disabled={!connected || archived}
                send={props.send}
              />
            )}
            {props.toggles && props.send && (
              <QuietModePicker
                modes={props.toggles}
                chatId={chat.id}
                disabled={!connected || archived}
                send={props.send}
                className="@max-[380px]:hidden"
              />
            )}
            <SendOrStop
              stopping={busy && !sendShown}
              status={chat.status}
              keepStop={BY_FINGER && canStop && !yourTurn}
              hint={sendShown ? words.hint : chat.status === 'stopping' ? FORCE_STOP_HINT : stopHint(chat.queue)}
              canSend={(busy ? canQueue : sendable) && hasContent}
              canStop={canStop}
              send={steady.send}
              stop={stop}
            />
          </span>
        </div>
      </div>
      </div>
    </div>
  )
})

type SendOrStopProps = {
  /** Stop, rather than Send, has the slot. */
  stopping: boolean
  /** By touch, while a turn runs: Stop stays beside Send, as there's no Esc to stop with. */
  keepStop: boolean
  status: ChatStatus
  hint: string
  canSend: boolean
  canStop: boolean
  send: () => void
  stop: () => void
}

const ROUND =
  'relative grid size-26 place-items-center rounded-full touch-hit transition-[background-color,color] duration-(--base) motion-reduce:transition-none disabled:pointer-events-none'
const stopLook = (status: ChatStatus) =>
  `bg-transparent text-red enabled:hover:bg-red/10 disabled:text-faint ${status === 'stopping' ? 'enabled:motion-safe:animate-[blink_1.4s_steps(28)_infinite]' : ''}`
const stopName = (status: ChatStatus) => (status === 'stopping' ? 'Stopping…' : 'Stop')

/**
 * Send and Stop share one round slot: Stop while a turn runs and the box is empty, Send once something is typed or
 * attached (it steers or queues, as Enter does; Esc still stops). One button, so focus stays and the slot never changes
 * width; the two faces crossfade with a small scale. A click on Send keeps Send in the slot, greyed, until the pointer
 * leaves or a moment passes, so the Stop that follows never lands under a second click. By touch (keepStop) there's no
 * Esc, so while Send has the slot Stop sits to its left, until the slot is Stop again.
 */
export const SendOrStop = memo(function SendOrStop({ stopping, keepStop, status, hint, canSend, canStop, send, stop }: SendOrStopProps) {
  // Whether Send is held in the slot after a click, and whether Stop sat beside it then (so it stays there meanwhile).
  const [held, setHeld] = useState<false | 'alone' | 'beside'>(false)
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const release = () => {
    clearTimeout(holdTimer.current)
    setHeld(false)
  }
  // The hold ends with the button: its chat closed within the second, nothing is left to let go.
  const slot = useCallback(() => () => clearTimeout(holdTimer.current), [])
  const isStop = stopping && !held
  const beside = keepStop && (!stopping || held === 'beside')
  const face = 'absolute inset-0 grid place-items-center transition-[opacity,scale] duration-(--base) ease-(--ease) motion-reduce:transition-none'
  const on = 'scale-100 opacity-100'
  const off = 'scale-60 opacity-0'
  return (
    <>
      {beside && (
        <span className="flex shrink-0" data-stop-beside>
          <button type="button" data-send-or-stop="stop" data-stop className={`${ROUND} ${stopLook(status)}`} onClick={stop}>
            <StopIcon />
            <span className="sr-only">{stopName(status)}</span>
          </button>
        </span>
      )}
      <Hint text={held ? undefined : hint}>
        <span ref={slot} className="flex shrink-0" onPointerLeave={held ? release : undefined}>
          <button
            type="button"
            data-send-or-stop={isStop ? 'stop' : 'send'}
            {...(isStop ? { 'data-stop': '' } : { 'data-send': '' })}
            className={`${ROUND} ${isStop ? stopLook(status) : 'bg-accent text-on-accent enabled:hover:bg-accent-hover disabled:bg-raised disabled:text-faint'}`}
            disabled={!!held || !(isStop ? canStop : canSend)}
            onClick={() => {
              if (isStop) return stop()
              send()
              setHeld(beside ? 'beside' : 'alone')
              clearTimeout(holdTimer.current)
              holdTimer.current = setTimeout(release, 1000)
            }}
          >
            <span className={`${face} ${isStop ? off : on}`} aria-hidden="true">
              <ArrowUpIcon />
            </span>
            <span className={`${face} ${isStop ? on : off}`} aria-hidden="true">
              <StopIcon />
            </span>
            <span className="sr-only">{isStop ? stopName(status) : 'Send'}</span>
          </button>
        </span>
      </Hint>
    </>
  )
})

/** Attach, left of the toolbar, outside the box: above it, the tooltip covered the placeholder and what's typed. */
const AttachButton = memo(function AttachButton({ canAttach, pick }: { canAttach: boolean; pick: () => void }) {
  return (
    <Hint text="Attach files" side="left">
      <Button
        variant="ghost"
        size="none"
        className="grid size-26 shrink-0 place-items-center touch-hit @max-[380px]:hidden"
        aria-label="Attach files"
        disabled={!canAttach}
        onClick={pick}
      >
        <PaperclipIcon />
      </Button>
    </Hint>
  )
})

const ICON = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'aria-hidden': true } as const

function ArrowUpIcon() {
  return (
    <svg {...ICON}>
      <path d="M8 13V3.5M3.8 7.5L8 3.3l4.2 4.2" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg {...ICON}>
      <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />
    </svg>
  )
}

type MoreProps = {
  canAttach: boolean
  attach: () => void
  modes?: readonly ComposerToggleInfo[]
  modesDisabled: boolean
  setMode: (mode: ComposerToggleInfo, on: boolean) => void
}

/**
 * The ⋯ a narrow composer shows (below 380 px) in place of Attach and the mode picker: one menu with both, so the row
 * keeps its few buttons whole instead of squeezing them. A picked mode tints it, as it tints the mode picker.
 */
const ComposerMore = memo(function ComposerMore({ canAttach, attach, modes = [], modesDisabled, setMode }: MoreProps) {
  const picked = modes.find((m) => m.on)
  return (
    <Menu
      hint={picked ? `More: ${picked.label} is on` : 'Attach files and modes'}
      side="top"
      items={[
        { label: 'Attach files…', icon: BY_FINGER ? <PaperclipIcon /> : undefined, disabled: !canAttach, run: attach },
        ...(modes.length ? [{ type: 'separator' } as const, { type: 'heading', label: 'For your next message' } as const] : []),
        ...modes.map((mode) => ({
          label: mode.label,
          icon: BY_FINGER && mode.icon ? <Icon icon={mode.icon} size={20} /> : undefined,
          checked: !!mode.on,
          disabled: modesDisabled,
          data: { 'data-mode': `${mode.extension}\n${mode.id}` },
          run: () => setMode(mode, !mode.on),
        })),
      ]}
    >
      <MoreButton label="More" size="normal" active={!!picked} className="hidden @max-[380px]:grid" data-composer-more />
    </Menu>
  )
})

/** A waiting file's size, or how far its upload has got; amber once it's large. */
function sizeText(p: Pending) {
  if (p.lost) return 'Not uploaded'
  if (p.failed) return 'Couldn’t upload'
  return p.progress === undefined ? formatBytes(p.size) : `Uploading ${Math.floor(p.progress * 100)}% of ${formatBytes(p.size)}`
}

/** What the box says of a file whose upload a reload cut off, when its file couldn't be found again. */
export const lostText = (name: string) => `${name} didn't finish uploading before the reload. Attach it again.`

/** What the box says of a file whose upload failed: the core's reason when it refused it. */
export const failedText = ({ name, failed }: Pick<Pending, 'name' | 'failed'>) =>
  `Couldn’t upload ${name}.${failed?.reason ? ` ${failed.reason}` : ''}`

/** Why a message can't go yet, said of the first waiting file that holds it back (never "still uploading" of one that failed). */
export function notReadyText(p: Pending) {
  if (p.lost) return lostText(p.name)
  if (p.failed) return `${p.name} didn’t upload. ${p.failed.retry ? 'Try again or remove it' : 'Remove it'} to send; your message stays in the box.`
  return `${p.name} is still uploading. Send once it's done.`
}

type PendingFilesProps = { pending: Pending[]; unattach: (removed: Pending[]) => void; retry?: (file: Pending) => void }

/**
 * The files waiting to be sent: each with its size, their total when there are several, and warnings for large ones.
 * Past two rows the list scrolls in place (fading at the edge where there's more, a Tab stop then), so many files
 * never push the chat away. It's padded by the 4 px its × buttons stick out, so none is cut off.
 */
const PendingFiles = memo(function PendingFiles({ pending, unattach, retry }: PendingFilesProps) {
  const { total, warnings } = attachmentNotes(pending)
  const [fade, overflows] = useEdgeFade<HTMLUListElement>('y')
  return (
    <div className="flex flex-col gap-6 px-8 pt-4">
      <ul
        ref={fade}
        className="edge-fade-y flex max-h-[calc(2*48px+6px+4px)] flex-wrap gap-6 overflow-y-auto overscroll-contain rounded-lg px-4 pt-4 [--fade-size:16px] focus-visible:outline-2 focus-visible:-outline-offset-2"
        aria-label={overflows ? `Attachments, ${pending.length} files, scrolls` : 'Attachments'}
        tabIndex={overflows ? 0 : undefined}
        data-attachments
      >
        {pending.map((p) => (
          <li key={p.id} className="relative min-w-0" data-file-id={p.id}>
            {p.preview ? (
              <Hint text={p.name}>
                <div className="relative size-48">
                  <img src={p.preview} alt={p.name} className={`block size-48 rounded-lg border object-cover shadow-raised ${p.lost || p.failed ? 'border-red' : ''}`} />
                  <span
                    className={`absolute inset-x-2 bottom-2 truncate rounded bg-elevated px-3 text-center text-[10px] leading-[1.4] ${isLarge(p) ? 'text-amber' : 'text-text'}`}
                    data-size
                  >
                    {p.lost ? 'Not uploaded' : p.failed ? 'Failed' : p.progress === undefined ? formatBytes(p.size) : `${Math.floor(p.progress * 100)}%`}
                  </span>
                </div>
              </Hint>
            ) : (
              <Hint text={p.name} whenCut>
                <div className={`${FILE_CHIP} min-h-48 bg-bg py-4 pr-20 shadow-raised ${p.lost || p.failed ? 'border-red' : ''}`}>
                  <span className="flex min-w-0 flex-1 flex-col gap-2 leading-[1.35]">
                    <FileName name={p.name} className="text-ui" />
                    <span className={`truncate text-sm ${p.lost || p.failed ? 'text-red' : isLarge(p) ? 'text-amber' : 'text-faint'}`} data-size>
                      {sizeText(p)}
                    </span>
                  </span>
                </div>
              </Hint>
            )}
            <Hint text="Remove">
              <button
                className="absolute -top-4 -right-4 grid size-18 place-items-center rounded-full border bg-panel-solid text-[12px] leading-none text-muted shadow-raised before:absolute before:-inset-3 before:content-[''] hover:text-text"
                aria-label={`Remove ${p.name}`}
                onClick={() => unattach([p])}
              >
                ×
              </button>
            </Hint>
          </li>
        ))}
      </ul>
      {pending.length > 1 && (
        <p className="px-4 text-sm text-faint" data-total>
          {pending.length} files · {formatBytes(total)}
        </p>
      )}
      {warnings.map((warning) => (
        <p key={warning} className="px-4 text-sm text-amber" role="status">
          {warning}
        </p>
      ))}
      {/* One line under the files for each that didn't upload, outside their scrolling list so it's never out of sight:
          why, and Try again while the same file can still go (a picture's chip is too small to hold it). */}
      {pending
        .filter((p) => p.lost || p.failed)
        .map((p) => (
          <div key={p.id} className="flex min-w-0 items-center gap-8 px-4" role="status" data-unsent>
            <p className="min-w-0 flex-1 text-sm text-red wrap-break-word">{p.lost ? lostText(p.name) : failedText(p)}</p>
            {p.failed?.retry && retry ? (
              <Button
                size="small"
                variant="ghost"
                className="shrink-0"
                aria-label={`Try uploading ${p.name} again`}
                onClick={(e) => {
                  // The button goes as the upload starts: its chip comes into view (it may be below the list's fold),
                  // and focus goes to the message box rather than the page (never to ×, where a second Enter would remove it).
                  const at = e.currentTarget.closest('[data-composer]')
                  retry(p)
                  at?.querySelector(`[data-file-id="${CSS.escape(p.id)}"]`)?.scrollIntoView?.({ block: 'nearest' })
                  at?.querySelector('textarea')?.focus()
                }}
              >
                Try again
              </Button>
            ) : (
              <Button size="small" variant="ghost" className="shrink-0" aria-label={`Remove ${p.name}`} onClick={() => unattach([p])}>
                Remove
              </Button>
            )}
          </div>
        ))}
    </div>
  )
})

// Other agents' commands (known-commands.ts), loaded the first time the box starts with /. Two letters are needed before
// any is listed, so they're in by then.
export const knownCommands = late(() => import('./known-commands.ts'))

/**
 * The `/` picker's state for the box: open while the box starts with / and a skill that's on, or a known command, matches, the highlighted
 * row, and what the keys do. Esc closes it for the text as it is; typing on opens it again.
 */
function useSlashPicker(text: string, put: (next: { value: string; caret: number }) => void, commands: readonly SlashSkill[] = [], at: KnownBox) {
  const { skills: installed, browse } = useSlashSkills()
  const known = knownCommands.use(text.startsWith('/'))
  const skills = commands.length ? [...commands, ...installed] : installed
  const listId = useId().replace(/:/g, '')
  const [caretAt, setCaretAt] = useState(text.length)
  const [closedFor, setClosedFor] = useState<string>()
  const [active, setActive] = useState(0)
  const query = slashQuery(text, caretAt)
  const shown: (SlashSkill | KnownRow)[] = query === undefined ? [] : [...matchingSkills(skills, query), ...(known?.knownRows(query, skills, at) ?? [])]
  const open = shown.length > 0 && closedFor !== text
  const [shownFor, setShownFor] = useState(query)
  if (query !== shownFor) {
    setShownFor(query)
    setActive(0)
  }
  const rows = shown.length + (browse ? 1 : 0)
  const pick = (index: number) => {
    if (index >= shown.length) return browse?.()
    const row = shown[index]!
    if ('known' in row) return known?.runKnown(row.known, at)
    const next = withSkill(text, row.name)
    setCaretAt(next.caret)
    put(next)
  }
  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || e.altKey || e.metaKey || e.ctrlKey) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((at) => (at + (e.key === 'ArrowDown' ? 1 : rows - 1)) % rows)
    else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) pick(active)
    else if (e.key === 'Escape') {
      setClosedFor(text)
      e.stopPropagation()
    } else return false
    e.preventDefault()
    return true
  }
  return {
    open,
    key,
    toSend: (value: string): Sending | undefined => {
      // Closed with Esc, a command goes as typed.
      if (closedFor === value) return { text: value }
      // A /plan never goes without Plan: it waits here until the commands and the chat's modes are in.
      const ready = at.toggles && (known || !at.toggles.some((mode) => mode.extension === 'plan'))
      if (!ready && /^\/plan(\s|$)/.test(value) && !skills.some((s) => s.name === 'plan')) {
        // A load that failed is tried again.
        knownCommands.start().catch(() => {})
        showToast({ message: 'Plan isn’t ready yet. Your message is still here; try again in a moment.' })
        return undefined
      }
      return known && value.startsWith('/') ? known.toSend(value, skills, at) : { text: value }
    },
    // Only a caret move that changes what `/` looks up draws the box again; any other (every plain keystroke's) is
    // dropped, as the query it gives is the one already shown. value: the box's text after the key, when it changed.
    moved: (at: number, value = text) => {
      if (slashQuery(value, at) !== slashQuery(value, caretAt)) setCaretAt(at)
    },
    picker: { shown, active, pick, browse, setActive, listId },
    boxProps: {
      // No aria-expanded: a textarea is a textbox, which can't have one (axe's aria-allowed-attr). aria-controls and
      // the active option say the list is there.
      'aria-autocomplete': 'list' as const,
      ...(open && { 'aria-controls': listId, 'aria-activedescendant': `${listId}-${active}` }),
    },
  }
}
