// A permission request waiting in the chat (or a worker's, in its space), and the verdict pill once it's answered.
import { useCallback, useContext, useId, useRef } from 'react'
import type { ClientMessage, ToolKind } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, Hint } from '../controls.tsx'
import { Menu } from '../menu.tsx'
import type { ChatView, Permission } from '../state.ts'
import { BODY } from './parts.tsx'
import { EditDiffs } from './edit-diff.tsx'
import { formatBinding, useBindings } from '../shortcuts.ts'
import { askReason, askWords, diffsAsked, CARD_CLASS, CARD_FOCUS, handOnFrom, PermissionViewContext, takeHandOn, WAITING_CARD } from './waiting-card.ts'
import { cardAnswered } from './view-owner.ts'
import { openFoldersPanel } from './space-folders.tsx'
import { onPairedDevice } from '../paired-device.ts'
import { Text } from '../text-row.tsx'
import { MUTED_ROW, ROW_GAP6 } from '../shared-classes.ts'

/** What the user answered, in the words of the buttons (Approve, Deny). */
export const VERDICTS = { allowed: 'Approved', denied: 'Denied', cancelled: 'Cancelled', blocked: 'Blocked' }
export const PILL = 'shrink-0 rounded-full px-6 text-xs leading-[1.6]'
/** Each verdict's text colour, which its pill and the steps fold's count share. */
export const VERDICT_TEXT = { allowed: 'text-green', denied: 'text-red', cancelled: 'text-muted', blocked: 'text-muted' }
export const VERDICT_COLORS = {
  allowed: `bg-green/10 ${VERDICT_TEXT.allowed}`,
  denied: `bg-red/10 ${VERDICT_TEXT.denied}`,
  cancelled: `bg-raised ${VERDICT_TEXT.cancelled}`,
  blocked: `bg-raised ${VERDICT_TEXT.blocked}`,
}
const AUTO_HINTS: Record<'allowed' | 'denied', Partial<Record<ToolKind, string>>> = {
  allowed: {
    edit: 'This chat lets agents edit here without asking',
    shell: 'This chat lets commands like this run without asking',
  },
  denied: {
    edit:
      'Outside the folders agents may change here. Set what they may change in the space’s folders panel.',
  },
}

/** What Kothar let through without asking, as the space's own setting says to. */
const autoAllowed = (permission?: Permission) => !!permission?.auto && permission.outcome === 'allowed'

/** Whether a step's row carries a verdict: the user's own answer, or Kothar's no. What it let through itself is an ordinary step. */
export const showsVerdict = (permission?: Permission) => !!permission && permission.outcome !== 'pending' && !autoAllowed(permission)

/** The first line of an opened step: the engine's own name for its tool (none when the row says it), and that Kothar let it through. */
export function StepFacts({ name, permission }: { name?: string; permission?: Permission }) {
  const auto = autoAllowed(permission)
  if (!name && !auto) return null
  return (
    <div className={`${BODY} border-t pl-26 font-mono text-xs text-faint`}>
      {name && <span data-testid="tool-real-name">{name}</span>}
      {name && auto && ' · '}
      {auto && (
        <Hint text={AUTO_HINTS.allowed[permission!.toolKind]}>
          <span className="font-sans" data-auto-allowed>
            Allowed automatically
          </span>
        </Hint>
      )}
    </div>
  )
}

export function Verdict({ permission: { outcome, auto, toolKind, elsewhere } }: { permission: Permission }) {
  if (outcome === 'pending') return null
  // Refused without asking: the user never said no, so it doesn't read as their Denied.
  const verdict = auto && outcome === 'denied' ? 'blocked' : outcome
  const hint = verdict === 'blocked' ? AUTO_HINTS.denied[toolKind] : undefined
  return (
    <>
      <Hint text={hint}>
        <span data-verdict className={`${PILL} ${VERDICT_COLORS[verdict]} ${hint ? 'cursor-help' : ''}`}>
          {VERDICTS[verdict]}
        </span>
      </Hint>
      {elsewhere && <AnsweredElsewhere />}
    </>
  )
}

/** Whether Kothar blocked an edit because its file is in none of the chat's folders: the log says so (outside). */
export const blockedOutside = (chat: Pick<ChatView, 'entries' | 'window'>, permission: Permission | undefined) =>
  permission?.outcome === 'denied' &&
  !!permission.auto &&
  [chat.window?.entries, chat.entries].some((entries) =>
    entries?.some((e) => e.type === 'permission.resolved' && e.requestId === permission.requestId && e.outside),
  )

/**
 * Under a step Kothar blocked for that: why, for the user (the agent got its own words), and the way out. Add folder…
 * only opens the space's folders panel, where the user adds one or not; left out where that can't add any: a subagent's
 * chat, an extension's own and a paired device.
 */
export function OutsideLine({ chat }: { chat: ChatView }) {
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-4 pl-26 text-sm text-muted" data-blocked-outside>
      <Text kind="name">This file is outside the space's folders</Text>
      {!chat.worker && !chat.extension && !onPairedDevice() && (
        <Button size="small" onClick={openFoldersPanel}>
          Add folder…
        </Button>
      )}
    </div>
  )
}

/**
 * Why a card this window clicked shows someone else's answer: another window answered it first. A quiet line that
 * eases in beside the verdict (answered-elsewhere in styles.css), never an error. The same words on every card: beside the answer, they read as where it came from.
 */
export function AnsweredElsewhere() {
  return (
    <span role="status" className="answered-elsewhere shrink-0 text-xs text-muted">
      in another window
    </span>
  )
}

export type PromptProps = {
  permission: Permission
  chat: ChatView
  connected: boolean
  send: (m: ClientMessage) => void
  // Set in a worker's own view: its requests are answered in this chat, its space, not here.
  space?: ChatView
  select?: (chatId: string) => void
  // Set in a space, on the requests of a worker below it.
  fromWorker?: boolean
  // Drawn away from its step (the Inbox, a subagent's card over the message box): the card shows the edit's diff
  // itself, as the step does above it in the chat.
  apart?: boolean
}

/** A command longer than this, or of several lines, gets a block of its own rather than running on in the sentence. */
const LONG_COMMAND = 60

/**
 * The characters that don't show but change which way the text around them reads (core's withoutBidiControls): with one,
 * a command can read differently from what runs.
 */
const TURNS = /([\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069])/

/**
 * Text with each such character shown by its code, and held so it turns nothing: what's read is what's there, in its
 * own order. The code isn't part of the text: copying leaves it out.
 */
function Unturned({ text }: { text: string }) {
  return text.split(TURNS).map((part, i) =>
    i % 2 ? (
      <Hint key={i} text="Hidden character that can reorder text">
        <span className="inline-block cursor-help rounded-sm bg-red/10 px-4 text-red" data-hidden-character>
          <bdi>{part}</bdi>
          <span style={{ userSelect: 'none', WebkitUserSelect: 'none' }}>U+{part.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}</span>
        </span>
      </Hint>
    ) : (
      part
    ),
  )
}

/**
 * A command, whole, breaking only between its words: browsers also break after a hyphen, which cut "-X POST" in two
 * where the user decides whether it's safe. Each word that could break holds together, and breaks inside itself only when
 * it's wider than the card. Its text is the command's exactly, spaces and lines too.
 *
 * Right-to-left words stay in the line's own text: held apart, a phrase of them read in the wrong order.
 */
const holds = (word: string) => !/^\w*$|^[ \t\n]|[\u0590-\u08FF\uFB1D-\uFEFC]/.test(word)
function CommandWords({ command }: { command: string }) {
  return command.split(/([ \t\n]+)/).map((word, i) =>
    holds(word) ? (
      <span key={i} className="inline-block max-w-full">
        <Unturned text={word} />
      </span>
    ) : (
      <Unturned key={i} text={word} />
    ),
  )
}

/**
 * A request's own words. Long ones scroll in a box of their own, so what they lead with (a new space's folders) and
 * what the card asks stay in view with its buttons, however much an agent wrote below them. The keyboard scrolls it too.
 */
const isLong = (text: string) => text.length > 600 || text.split('\n').length > 12
function Summary({ text }: { text: string }) {
  const long = isLong(text)
  return (
    <pre className={`rounded border bg-bg px-10 py-8 ${long ? 'max-h-320 overflow-y-auto' : ''}`} tabIndex={long ? 0 : undefined}>
      <Unturned text={text} />
    </pre>
  )
}

/** What Approve answers: this request only; the same one asks again next time. */
const ONCE = 'Only this once'

/** The words a waiting card's landing button shows for the key that jumps to it, or undefined while it has none. */
export const jumpHint = (keys: string | null | undefined) => (keys ? `${formatBinding(keys)} brings you here from anywhere` : undefined)

export function PermissionPrompt({ permission, chat, connected, send, space, select, fromWorker, apart }: PromptProps) {
  // Set once this window answers: as the answer's buttons leave, focus goes on to the next card or the message box
  // (handOnFrom), never when another window answered.
  const answered = useRef(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const respond = (allow: boolean, more?: { trustHost: 'space' | 'global' } | { always: true }) => {
    answered.current = true
    cardAnswered(cardRef.current)
    send({ type: 'permission.respond', chatId: chat.id, requestId: permission.requestId, allow, ...more })
  }
  const answerRow = useCallback((row: HTMLDivElement | null) => {
    const card = row?.closest<HTMLElement>('[data-request]')
    // Its buttons arrive: a card that comes just after an answer sent focus to the message box takes it (takeHandOn).
    if (card) takeHandOn(card)
    return () => {
      if (card && answered.current) handOnFrom(card)
    }
  }, [])
  const leadId = useId()
  const onceId = useId()
  const alwaysId = useId()
  const jump = jumpHint(useBindings().waitingCard)
  const words = askWords(permission, chat)
  // An edit's or read's path is in the lead line: inside the folders from its folder, anywhere else whole.
  const placed = permission.toolKind === 'edit' || permission.toolKind === 'read'
  const diffs = apart ? diffsAsked(chat, permission.requestId) : undefined
  const reason = askReason(permission, chat, useContext(PermissionViewContext), !!space || (apart && !fromWorker))
  // A path or address with a hidden character gets the block too: it can mislead as a command can.
  const boxed = !!words.code && (TURNS.test(words.code) || (permission.toolKind === 'shell' && (words.code.length > LONG_COMMAND || words.code.includes('\n'))))
  const answerable = !space && chat.status === 'waiting'
  const danger = !!permission.buttons?.danger
  const landing = (safe: boolean) => (answerable && safe === danger ? { [CARD_FOCUS]: '' } : {})
  return (
    <div
      ref={cardRef}
      role="group"
      aria-labelledby={leadId}
      tabIndex={-1}
      className={CARD_CLASS}
      data-chat={chat.id}
      data-request={permission.requestId}
      {...(answerable && { [WAITING_CARD]: '' })}
    >
      <div className="flex flex-col gap-2">
        <div id={leadId} className="text-body wrap-break-word">
          {fromWorker && (
            <>
              Subagent <strong>{chat.name}</strong>:{' '}
            </>
          )}
          {permission.buttons ? (
            <strong>{words.what}</strong>
          ) : (
            <>
              {words.what}
              {words.code && !boxed && (
                <>
                  {' '}
                  <code className="rounded-sm bg-bg px-4 font-mono text-[0.9em]">{words.code}</code>
                </>
              )}
              {words.where && <> {words.where}</>}
              {boxed && (
                <code className="my-4 block rounded border bg-bg px-10 py-8 font-mono text-sm whitespace-pre-wrap wrap-anywhere" data-command>
                  <CommandWords command={words.code!} />
                </code>
              )}
            </>
          )}
        </div>
        {reason && <div className="text-sm text-muted">{reason}</div>}
      </div>
      {/* The request's own summary, unless the lead line already says it: an edit's or read's path is there. */}
      {permission.summary !== words.code && !(placed && (permission.path === undefined || permission.summary === permission.path)) && <Summary text={permission.summary} />}
      {diffs && <EditDiffs diffs={diffs.diffs} chatId={chat.id} toolId={diffs.toolId} />}
      <details className="group">
        <summary className="flex w-fit list-none items-center gap-6 text-sm text-muted hover:text-text">
          <Chevron />
          Details
        </summary>
        <pre className={`${BODY} mt-6 rounded border bg-bg pl-10`}><Unturned text={JSON.stringify(permission.input, null, 2)} /></pre>
      </details>
      {space && chat.status === 'waiting' ? (
        <div className={MUTED_ROW} data-waiting-in={space.id}>
          <span className="flex-1">Waiting for approval in {space.name}</span>
          {select && (
            <Button size="small" onClick={() => select(space.id)}>
              Go to {space.name}
            </Button>
          )}
        </div>
      ) : chat.status === 'waiting' ? (
        <div className="flex flex-col gap-6" ref={answerRow}>
          <div className="flex flex-wrap gap-8">
            <Hint text={danger ? undefined : permission.buttons ? jump : [ONCE, jump].filter(Boolean).join(' · ')}>
              <Button
                variant={danger ? 'danger' : 'primary'}
                disabled={!connected}
                aria-describedby={permission.buttons ? undefined : onceId}
                onClick={() => respond(true)}
                {...landing(false)}
              >
                {permission.buttons?.allow ?? 'Approve'}
              </Button>
            </Hint>
            <Hint text={danger ? jump : undefined}>
              <Button disabled={!connected} onClick={() => respond(false)} {...landing(true)}>
                {permission.buttons?.deny ?? 'Deny'}
              </Button>
            </Hint>
            {permission.sshHost && !permission.buttons && (
              <AlwaysAllow host={permission.sshHost} disabled={!connected} trust={(trustHost) => respond(true, { trustHost })} />
            )}
            {permission.alwaysMessage && (
              <Button disabled={!connected} aria-describedby={alwaysId} onClick={() => respond(true, { always: true })} data-always-message>
                Always allow
              </Button>
            )}
          </div>
          {permission.alwaysMessage && (
            <div id={alwaysId} className="text-sm text-muted wrap-break-word">
              Always allow lets {chat.name} message {permission.alwaysMessage.name} without asking. Undo it from the shield in {chat.name}’s message box.
            </div>
          )}
          {/* Approve's description: it answers this request only. In its tooltip, not a line that looks like a choice. */}
          {!permission.buttons && (
            <span id={onceId} hidden>
              {ONCE}
            </span>
          )}
        </div>
      ) : (
        <div className="text-sm text-muted">{unansweredWords(chat.status)}</div>
      )}
    </div>
  )
}

/** What a card that can't be answered here says: stopping, still waiting, or left unanswered when its turn ended. */
export const unansweredWords = (status: ChatView['status'], waitingFor = 'approval') =>
  status === 'stopping' ? 'Stopping…' : status === 'idle' ? 'Not answered · the reply ended first' : `Waiting for ${waitingFor}`

const SCOPES = [
  { scope: 'space', label: `This ${CHAT_NOUN.one}` },
  { scope: 'global', label: `All ${CHAT_NOUN.many}` },
] as const

type AlwaysAllowProps = {
  host: { host: string; key?: string }
  disabled: boolean
  trust: (scope: 'space' | 'global') => void
}

/** Where a host added by Always allow is taken off again. */
export const REMOVE_HOST = 'To undo it, remove it in Settings → Permissions, or for one space, pick a profile from the shield in its message box.'

// Approves the request and adds its SSH server (with its key) to Allowed SSH hosts, in this space or in Settings, so
// later commands to it run without asking.
function AlwaysAllow({ host, disabled, trust }: AlwaysAllowProps) {
  const what = host.key ? `${host.host} with the key ${host.key}` : host.host
  return (
    <Menu
      hint={`Approve, and stop asking for ssh, scp and rsync to ${what}. ${REMOVE_HOST}`}
      items={SCOPES.map(({ scope, label }) => ({ label, run: () => trust(scope) }))}
    >
      <Button disabled={disabled} className={ROW_GAP6} data-always-allow={host.host}>
        <span className="truncate">Always allow {host.host}</span>
        {/* Pointing down: it opens a menu. */}
        <span className="inline-flex rotate-90">
          <Chevron />
        </span>
      </Button>
    </Menu>
  )
}
