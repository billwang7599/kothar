// The message box: typing (with its draft kept), attachments, model and thinking pickers, and Send, Steer, Queue or Stop.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { DropdownMenu } from 'radix-ui'
import { AnimatePresence, m } from 'motion/react'
import { THINKING_LABELS, type ChatStatus, type ClientMessage, type ComposerToggleInfo, type Setup, type ThinkingLevel, type WorkFolder } from '@kothar/core/shared'
import { Button, Hint, MOTION, Select } from '../controls.tsx'
import { formatBinding } from '../shortcuts.ts'
import { draftOf, flushDrafts, saveDraft, saveDraftSoon } from '../drafts.ts'
import { applyEdit, continueList, indentList } from '../lists.tsx'
import { modelKey, type ChatView, type modelMenu } from '../state.ts'
import { FILE_CHIP, PaperclipIcon, type Pending } from './attachments.tsx'
import { attachmentNotes, isLarge } from './use-attachments.ts'
import { formatBytes } from '../format.ts'
import { ModePicker } from './mode-picker.tsx'
import { cycleProfile, PermissionChip, ProfileNotice } from './permission-chip.tsx'
import { withQuote } from './quote.tsx'
import { takeComposerFocus } from '../composer-focus.ts'
import { matchingSkills, slashQuery, SlashPicker, useSlashSkills, withSkill } from './slash-skills.tsx'

const SEND_HINT = 'Enter to send · Shift+Enter for a new line'
const QUEUE_HINT = 'Sends it when this turn ends'
const STEER_HINT = 'Hands it to the running turn, which reads it at its next step'
export const FORCE_STOP_HINT = 'Click Stopping… again to force stop'
const MODEL_HINT = 'Model'
const THINKING_HINT = 'Thinking level'

const WAITING_ON: Record<ChatStatus, string> = {
  idle: 'Message',
  running: 'Working…',
  waiting: 'Waiting for your approval…',
  stopping: 'Stopping…',
}

export type ComposerWords = {
  placeholder: string
  /** The button that does what Enter does. */
  button: 'Send' | 'Steer' | 'Queue'
  /** One faint line above the box teaching the other key, shown only while a turn runs. */
  teach?: string
}

/**
 * What Enter does in each state, said the same way by the placeholder, the button and the teaching line. A steering
 * engine takes a message into a running or waiting turn; while stopping, or on one that can't steer, it's queued.
 */
export function composerWords(
  { status, steers, questionWaits, queued = 0, typed = false }: { status: ChatStatus; steers: boolean; questionWaits: boolean; queued?: number; typed?: boolean },
  mac?: boolean,
): ComposerWords {
  if (status === 'idle') return { placeholder: WAITING_ON.idle, button: 'Send' }
  const waitingOn = questionWaits ? 'Waiting for your answer…' : WAITING_ON[status]
  if (status === 'stopping') return { placeholder: `${waitingOn} Enter queues it for the next turn`, button: 'Queue' }
  const interrupt = formatBinding('Mod+Enter', mac)
  const cardWaits = steers && (questionWaits || status === 'waiting')
  const teach =
    !typed && queued > 0
      ? `Enter in the empty box stops the turn and sends what's queued`
      : cardWaits
        ? `The turn is paused until you answer the ${questionWaits ? 'question' : 'card'} above`
        : steers
        ? `${formatBinding('Alt+Enter', mac)} to queue it for after this turn instead`
        : `${interrupt} to interrupt and send instead`
  return steers
    ? { placeholder: `${waitingOn} Enter steers it in at the next step`, button: 'Steer', teach }
    : { placeholder: `${waitingOn} Enter queues it for after this turn`, button: 'Queue', teach }
}

/** The placeholder for a narrow box: what Enter does, without when. */
export const briefPlaceholder = (placeholder: string) => placeholder.replace(/ (at the next step|for after this turn|for the next turn)$/, '')

type ComposerProps = {
  chat: ChatView
  connected: boolean
  pending: Pending[]
  unattach: (removed: Pending[]) => void
  attach: (files: File[]) => Promise<void>
  canSend: boolean
  canQueue: boolean
  canChange: boolean
  steers: boolean
  /** A question card waits for the user's answer. */
  questionWaits: boolean
  menu: ReturnType<typeof modelMenu>
  setModel: (key?: string, thinking?: ThinkingLevel) => void
  stop: () => void
  /** Sends the text with the pending attachments; false when it can't be sent now, so the text stays. */
  submit: (text: string, steer?: boolean) => boolean
  /** Offers to stop the turn, so what's queued sends now. */
  interrupt: () => void
  /** Extensions' modes for this chat, in the mode picker beside the thinking level. */
  toggles?: readonly ComposerToggleInfo[]
  send?: (m: ClientMessage) => void
  /** The permission chip's view: the chats above this one (nearest first) and Settings' work folder, with its switches. */
  permissions?: { above: ChatView[]; workFolder: WorkFolder; manage?: (profile: string) => void }
  /** The chat's setup choices, in the model menu's Setup group (not for a worker, which uses its space's). */
  setups?: { list: Setup[]; edit?: () => void }
  /** Set to a function that puts text selected in the transcript into the box as a quote (chat/quote.tsx). */
  quoteRef?: RefObject<((text: string) => void) | null>
}

/**
 * The message box. It keeps what's typed in its own state, so a keystroke re-renders only the box, never the
 * transcript above it, and the draft is written to localStorage once typing pauses.
 */
export function Composer(props: ComposerProps) {
  const { chat, connected, pending, unattach, attach, canSend, canQueue, canChange, steers, questionWaits, menu } = props
  const { setModel, stop } = props
  const [text, setTyped] = useState(() => draftOf(chat.id))
  const setText = (typed: string) => {
    setTyped(typed)
    saveDraftSoon(chat.id, typed)
  }
  useEffect(() => flushDrafts, [])
  const box = useRef<HTMLTextAreaElement>(null)
  // Where the caret goes once a quote put in has rendered.
  const caret = useRef<number | undefined>(undefined)
  const touched = useRef(false)
  useLayoutEffect(() => {
    const node = box.current
    if (caret.current === undefined || !node) return
    node.focus()
    node.setSelectionRange(caret.current, caret.current)
    caret.current = undefined
  }, [text])
  // After a chat switch, the cursor goes in here (composer-focus.ts).
  useEffect(() => takeComposerFocus(chat.id, () => box.current, () => touched.current), [chat.id])
  useLayoutEffect(() => {
    const ref = props.quoteRef
    if (!ref) return
    ref.current = (quote: string) => {
      const node = box.current
      if (!node) return
      const value = node.value
      // The caret stays put when the box loses focus, so a quote goes where it was left; a box never focused has its
      // caret at the start, so the quote goes after what's typed.
      const used = touched.current
      const start = used ? node.selectionStart : value.length
      const end = used ? node.selectionEnd : value.length
      const next = withQuote(value, start, end, quote)
      caret.current = next.caret
      setText(next.value)
    }
    return () => {
      ref.current = null
    }
  })
  const fileInput = useRef<HTMLInputElement>(null)
  const slash = useSlashPicker(text, (next) => {
    caret.current = next.caret
    setText(next.value)
  })
  const archived = chat.archived
  const busy = chat.status !== 'idle'
  const working = busy && !archived && !text
  const canAttach = canSend || canQueue
  const hasContent = text.trim() !== '' || pending.length > 0
  const words = composerWords({ status: chat.status, steers, questionWaits, queued: chat.queue.length, typed: hasContent })
  const placeholder = words.placeholder
  const teach = archived ? undefined : words.teach
  const canInterruptAndSend = canQueue && chat.status !== 'stopping' && (hasContent || chat.queue.length > 0)
  const submit = (steer = false) => {
    if (!props.submit(text, steer)) return
    setTyped('')
    saveDraft(chat.id, '')
  }
  const interruptAndSend = () => {
    if (!canQueue) return
    submit()
    props.interrupt()
  }
  return (
    <div data-composer className="mx-auto max-w-column">
      <AnimatePresence initial={false}>
        {teach && (
          <Hint key="teach" text={teach} whenCut>
            <m.p {...MOTION.collapse} className="truncate px-12 text-sm text-faint" data-composer-teach>
              <span className="block pb-4">{teach}</span>
            </m.p>
          </Hint>
        )}
      </AnimatePresence>
      {props.send && <ProfileNotice chat={chat} send={props.send} />}
      <div
        className={`@container rounded-lg border transition-[border-color,box-shadow] has-[textarea:focus]:border-accent ${canSend || canQueue ? 'bg-panel shadow-raised has-[textarea:focus]:shadow-floating' : 'bg-bg'}`}
      >
        {pending.length > 0 && <PendingFiles pending={pending} unattach={unattach} />}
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
          {slash.open && <SlashPicker {...slash.picker} />}
          <textarea
            ref={box}
            aria-label="Message"
            {...slash.boxProps}
            onFocus={() => {
              touched.current = true
            }}
            className="block max-h-[calc(12lh+16px)] min-h-[calc(1lh+16px)] w-full resize-none border-none bg-transparent px-12 shadow-none py-8 text-body leading-[1.5] field-sizing-content"
            value={text}
            rows={1}
            placeholder={working ? undefined : archived ? 'Archived' : placeholder}
            aria-placeholder={working ? placeholder : undefined}
            disabled={!(canSend || canQueue)}
            onChange={(e) => {
              slash.moved(e.target.selectionStart)
              setText(e.target.value)
            }}
            onSelect={(e) => slash.moved(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              const { types, files } = e.clipboardData
              if (types.includes('text/plain') || !files.length) return
              e.preventDefault()
              void attach([...files])
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (slash.key(e)) return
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
              // Shift+Tab off a list line switches the chat between Always ask and Read only. While a card waits for an
              // answer, it still leaves the box backwards, which reaches the card (as the wiki says).
              const waits = chat.status === 'waiting' || questionWaits
              if (e.key === 'Tab' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !waits && props.permissions && props.send && connected && !archived) {
                e.preventDefault()
                cycleProfile({ chat, ...props.permissions, send: props.send })
                return
              }
              if (e.key !== 'Enter' || e.shiftKey) return
              e.preventDefault()
              const emptyWithQueue = !hasContent && chat.queue.length > 0
              if (busy && (e.metaKey || e.ctrlKey || emptyWithQueue)) interruptAndSend()
              else submit(steers && !e.altKey)
            }}
          />
        </div>
        {/*
          The toolbar narrows in steps, by the composer's width (its @container), never by drawing one thing over another:
          1. The mode picker shows only its icon (mode-picker.tsx).
          2. The model name is cut short with an ellipsis; the thinking level, Send and Attach keep their size.
          3. When the right-hand group would get narrower than its floor, it wraps onto a line of its own.
          The left group is never squeezed beside the right one, so its chips can't spill under it; alone on a line, its
          chips wrap.
        */}
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4 px-6 pb-6" data-composer-toolbar>
          <span className="flex min-w-0 flex-wrap items-center gap-6">
            <Hint text="Attach files">
              <Button
                variant="ghost"
                size="icon"
                className="grid shrink-0 place-items-center"
                aria-label="Attach files"
                disabled={!canAttach}
                onClick={() => fileInput.current?.click()}
              >
                <PaperclipIcon />
              </Button>
            </Hint>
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
          </span>
          <span
            className={`ml-auto flex min-w-0 grow items-center justify-end gap-6 ${busy && hasContent ? 'basis-280' : 'basis-200'}`}
          >
            {menu.value && (
              <Select
                variant="chip"
                className="shrink"
                label="Model"
                hint={MODEL_HINT}
                value={menu.value}
                disabled={!canChange}
                options={[
                  ...menu.choices.map((c) => ({ value: modelKey(c), label: c.label, group: c.group })),
                  ...setupOptions(chat, props.setups),
                ]}
                onChange={(key) => {
                  if (!pickSetup(key, chat, props.setups, props.send)) setModel(key, menu.thinking)
                }}
              />
            )}
            {menu.levels.length > 0 && (
              <Select
                variant="chip"
                className="shrink-0"
                label="Thinking"
                hint={THINKING_HINT}
                value={menu.thinking ?? ''}
                placeholder="Thinking"
                disabled={!canChange}
                options={menu.levels.map((l) => ({ value: l, label: THINKING_LABELS[l] }))}
                onChange={(thinking) => setModel(menu.value, thinking as ThinkingLevel)}
              />
            )}
            {props.permissions && props.send && (
              <PermissionChip
                chat={chat}
                above={props.permissions.above}
                workFolder={props.permissions.workFolder}
                manage={props.permissions.manage}
                disabled={!connected || archived}
                send={props.send}
              />
            )}
            {props.toggles && props.send && (
              <ModePicker modes={props.toggles} chatId={chat.id} disabled={!connected || archived} send={props.send} />
            )}
            {busy ? (
              <>
                {hasContent && (
                  <Hint text={words.button === 'Steer' ? STEER_HINT : QUEUE_HINT}>
                    <Button size="small" className="shrink-0" disabled={!canQueue} onClick={() => submit(words.button === 'Steer')}>
                      {words.button}
                    </Button>
                  </Hint>
                )}
                <SendMenu
                  disabledReason={
                    chat.status === 'stopping'
                      ? 'The turn is already stopping'
                      : canInterruptAndSend
                        ? undefined
                        : 'Type a message first'
                  }
                  disabled={!canQueue}
                  interruptAndSend={interruptAndSend}
                />
                <Hint text={chat.status === 'stopping' && FORCE_STOP_HINT}>
                  <Button
                    variant="danger"
                    className={`shrink-0 ${chat.status === 'stopping' ? 'enabled:motion-safe:animate-[blink_1.4s_ease-in-out_infinite]' : ''}`}
                    disabled={!connected}
                    onClick={stop}
                  >
                    {chat.status === 'stopping' ? 'Stopping…' : 'Stop'}
                  </Button>
                </Hint>
              </>
            ) : (
              <Hint text={SEND_HINT}>
                <span className="flex shrink-0">
                  <Button
                    variant="primary"
                    className="disabled:pointer-events-none"
                    disabled={!canSend || !hasContent}
                    onClick={() => submit()}
                  >
                    Send
                  </Button>
                </span>
              </Hint>
            )}
          </span>
        </div>
      </div>
    </div>
  )
}

type SendMenuProps = { disabled: boolean; disabledReason?: string; interruptAndSend: () => void }

/** The ⋯ beside Stop: Interrupt and send, with its keys, so it can be found without hovering. */
function SendMenu({ disabled, disabledReason, interruptAndSend }: SendMenuProps) {
  return (
    <DropdownMenu.Root modal={false}>
      <Hint text="More ways to send">
        <DropdownMenu.Trigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="grid shrink-0 place-items-center data-[state=open]:bg-raised data-[state=open]:text-text"
            aria-label="More ways to send"
            disabled={disabled}
            data-send-menu
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <circle cx="3.5" cy="8" r="1.25" />
              <circle cx="8" cy="8" r="1.25" />
              <circle cx="12.5" cy="8" r="1.25" />
            </svg>
          </Button>
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content asChild align="end" side="top" sideOffset={4}>
          <m.div
            className="z-20 flex min-w-160 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none"
            initial={MOTION.menu.initial}
            animate={MOTION.menu.animate}
            transition={MOTION.menu.transition}
          >
            <Hint text={disabledReason} side="left">
              <DropdownMenu.Item
                disabled={!!disabledReason}
                onSelect={interruptAndSend}
                className="flex h-26 items-center gap-16 rounded-sm px-12 text-sm whitespace-nowrap outline-none data-disabled:text-faint data-highlighted:bg-raised"
              >
                <span className="flex-1">Interrupt and send</span>
                <kbd className="font-sans text-faint">{formatBinding('Mod+Enter')}</kbd>
              </DropdownMenu.Item>
            </Hint>
          </m.div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

const SETUP = 'setup:'
const EDIT_SETUPS = 'setup-edit:'

/** The model menu's Setup group: None, each setup (the chat's says in use), then Edit setups… or Make a setup…. */
export function setupOptions(chat: ChatView, setups?: { list: Setup[]; edit?: () => void }) {
  if (!setups) return []
  // The menu's own ✓ marks the model; the setup in use says so in words, so the two don't read as one choice.
  const tick = (id?: string) => (chat.setup === id || (!id && !setups.list.some((s) => s.id === chat.setup)) ? ' (in use)' : '')
  return [
    { value: SETUP, label: `None${tick()}`, group: 'Setup' },
    ...setups.list.map((s) => ({ value: `${SETUP}${s.id}`, label: `${s.name}${tick(s.id)}`, group: 'Setup' })),
    ...(setups.edit ? [{ value: EDIT_SETUPS, label: setups.list.length ? 'Edit setups…' : 'Make a setup…', group: 'Setup' }] : []),
  ]
}

/** Handles a Setup group pick from the model menu; false for a model, which the caller sets. */
export function pickSetup(key: string, chat: ChatView, setups?: { edit?: () => void }, send?: (m: ClientMessage) => void) {
  if (key === EDIT_SETUPS) return setups?.edit?.(), true
  if (!key.startsWith(SETUP)) return false
  const setup = key.slice(SETUP.length)
  send?.({ type: 'chat.setSetup', chatId: chat.id, ...(setup && { setup }) })
  return true
}

/** A waiting file's size, or how far its upload has got; amber once it's large. */
function sizeText(p: Pending) {
  if (p.lost) return 'Not uploaded'
  return p.progress === undefined ? formatBytes(p.size) : `Uploading ${Math.floor(p.progress * 100)}% of ${formatBytes(p.size)}`
}

/** What the box says of a file whose upload a reload cut off, when its file couldn't be found again. */
export const lostText = (name: string) => `${name} didn't finish uploading before the reload. Attach it again.`

/** The files waiting to be sent: each with its size, their total when there are several, and warnings for large ones. */
function PendingFiles({ pending, unattach }: { pending: Pending[]; unattach: (removed: Pending[]) => void }) {
  const { total, warnings } = attachmentNotes(pending)
  return (
    <div className="flex flex-col gap-6 px-8 pt-8">
      <ul className="flex flex-wrap gap-6" aria-label="Attachments">
        {pending.map((p) => (
          <li key={p.id} className="relative min-w-0">
            {p.preview ? (
              <Hint text={p.name}>
                <div className="relative size-48">
                  <img src={p.preview} alt={p.name} className="block size-48 rounded-lg border object-cover shadow-raised" />
                  <span
                    className={`absolute inset-x-2 bottom-2 truncate rounded bg-backdrop px-3 text-center text-[10px] leading-[1.4] ${isLarge(p) ? 'text-amber' : 'text-white'}`}
                    data-size
                  >
                    {p.lost ? 'Not uploaded' : p.progress === undefined ? formatBytes(p.size) : `${Math.floor(p.progress * 100)}%`}
                  </span>
                </div>
              </Hint>
            ) : (
              <Hint text={p.name} whenCut>
                <div className={`${FILE_CHIP} h-48 bg-bg pr-20 shadow-raised`}>
                  <span className="flex min-w-0 flex-col leading-[1.35]">
                    <span className="truncate text-ui">{p.name}</span>
                    <span className={`truncate text-sm ${p.lost ? 'text-red' : isLarge(p) ? 'text-amber' : 'text-faint'}`} data-size>
                      {sizeText(p)}
                    </span>
                  </span>
                </div>
              </Hint>
            )}
            <Hint text="Remove">
              <button
                className="absolute -top-4 -right-4 grid size-18 place-items-center rounded-full border bg-raised text-[12px] leading-none text-muted shadow-raised before:absolute before:-inset-3 before:content-[''] hover:text-text"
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
        <p className="text-sm text-faint" data-total>
          {pending.length} files · {formatBytes(total)}
        </p>
      )}
      {warnings.map((warning) => (
        <p key={warning} className="text-sm text-amber" role="status">
          {warning}
        </p>
      ))}
      {pending
        .filter((p) => p.lost)
        .map((p) => (
          <div key={p.id} className="flex min-w-0 items-center gap-8" role="status">
            <p className="min-w-0 flex-1 text-sm text-red wrap-anywhere">{lostText(p.name)}</p>
            <Button size="small" variant="ghost" className="shrink-0" aria-label={`Remove ${p.name}`} onClick={() => unattach([p])}>
              Remove
            </Button>
          </div>
        ))}
    </div>
  )
}

/**
 * The `/` picker's state for the box: open while the box starts with / and a skill that's on matches, the highlighted
 * row, and what the keys do. Esc closes it for the text as it is; typing on opens it again.
 */
function useSlashPicker(text: string, put: (next: { value: string; caret: number }) => void) {
  const { skills, browse } = useSlashSkills()
  const listId = useId().replace(/:/g, '')
  const [caretAt, setCaretAt] = useState(text.length)
  const [closedFor, setClosedFor] = useState<string>()
  const [active, setActive] = useState(0)
  const query = skills.length ? slashQuery(text, caretAt) : undefined
  const shown = query === undefined ? [] : matchingSkills(skills, query)
  const open = shown.length > 0 && closedFor !== text
  const [shownFor, setShownFor] = useState(query)
  if (query !== shownFor) {
    setShownFor(query)
    setActive(0)
  }
  const rows = shown.length + (browse ? 1 : 0)
  const pick = (index: number) => {
    if (index >= shown.length) return browse?.()
    const next = withSkill(text, shown[index]!.name)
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
    moved: (at: number) => setCaretAt(at),
    picker: { shown, active, pick, browse, setActive, listId },
    boxProps: {
      'aria-autocomplete': 'list' as const,
      'aria-expanded': open,
      ...(open && { 'aria-controls': listId, 'aria-activedescendant': `${listId}-${active}` }),
    },
  }
}
