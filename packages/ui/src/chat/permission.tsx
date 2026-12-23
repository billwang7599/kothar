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
import { MUTED_ROW, ROW_GAP6 } from '../shared-classes.ts'

export const VERDICTS = { allowed: 'Allowed', denied: 'Denied', cancelled: 'Cancelled' }
export const PILL = 'shrink-0 rounded-full px-6 text-xs leading-[1.6]'
/** Each verdict's text colour, which its pill and the steps fold's count share. */
export const VERDICT_TEXT = { allowed: 'text-green', denied: 'text-red', cancelled: 'text-muted' }
export const VERDICT_COLORS = {
  allowed: `bg-green/10 ${VERDICT_TEXT.allowed}`,
  denied: `bg-red/10 ${VERDICT_TEXT.denied}`,
  cancelled: `bg-raised ${VERDICT_TEXT.cancelled}`,
}
const AUTO_VERDICT_HINTS: Record<'allowed' | 'denied', Partial<Record<ToolKind, string>>> = {
  allowed: {
    edit: 'An edit inside the work folder or a folder set to Edit in place, so Kothar allowed it without asking',
    shell: 'A command in a sandboxed chat, so Kothar ran it without asking',
  },
  denied: {
    edit:
      'An edit outside the folders this chat may write, so Kothar denied it without asking. Each folder’s mode in ' +
      'the space’s folders panel sets where agents may write.',
  },
}

export function Verdict({ permission: { outcome, auto, toolKind, elsewhere } }: { permission: Permission }) {
  if (outcome === 'pending') return null
  const hint = auto && outcome !== 'cancelled' ? AUTO_VERDICT_HINTS[outcome][toolKind] : undefined
  return (
    <>
      <Hint text={hint}>
        <span data-verdict className={`${PILL} ${VERDICT_COLORS[outcome]} ${hint ? 'cursor-help' : ''}`}>
          {VERDICTS[outcome]}
          {/* In a narrow row the command matters more than the pill's second word (the row is the `step` container). */}
          {auto && outcome === 'allowed' && <span className="@max-[480px]/step:hidden"> automatically</span>}
        </span>
      </Hint>
      {elsewhere && <AnsweredElsewhere />}
    </>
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

/** What Approve answers: this request only; the same one asks again next time. */
const ONCE = 'Only this once'

/** The words a waiting card's landing button shows for the key that jumps to it, or undefined while it has none. */
export const jumpHint = (keys: string | null | undefined) => (keys ? `${formatBinding(keys)} brings you here from anywhere` : undefined)

export function PermissionPrompt({ permission, chat, connected, send, space, select, fromWorker, apart }: PromptProps) {
  // Set once this window answers: as the answer's buttons leave, focus goes on to the next card or the message box
  // (handOnFrom), never when another window answered.
  const answered = useRef(false)
  const respond = (allow: boolean, trustHost?: 'space' | 'global') => {
    answered.current = true
    send({ type: 'permission.respond', chatId: chat.id, requestId: permission.requestId, allow, ...(trustHost && { trustHost }) })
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
  const jump = jumpHint(useBindings().waitingCard)
  const words = askWords(permission, chat)
  // An edit's or read's path is in the lead line: inside the folders from its folder, anywhere else whole.
  const placed = permission.toolKind === 'edit' || permission.toolKind === 'read'
  const diffs = apart ? diffsAsked(chat, permission.requestId) : undefined
  const reason = askReason(permission, chat, useContext(PermissionViewContext))
  const answerable = !space && chat.status === 'waiting'
  const danger = !!permission.buttons?.danger
  const landing = (safe: boolean) => (answerable && safe === danger ? { [CARD_FOCUS]: '' } : {})
  return (
    <div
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
              {words.code && (
                <>
                  {' '}
                  <code className="rounded-sm bg-bg px-4 font-mono text-[0.9em]">{words.code}</code>
                </>
              )}
              {words.where && <> {words.where}</>}
            </>
          )}
        </div>
        {reason && <div className="text-sm text-muted">{reason}</div>}
      </div>
      {/* The request's own summary, unless the lead line already says it: an edit's or read's path is there. */}
      {permission.summary !== words.code && !(placed && (permission.path === undefined || permission.summary === permission.path)) && <pre className="rounded border bg-bg px-10 py-8">{permission.summary}</pre>}
      {diffs && <EditDiffs diffs={diffs.diffs} chatId={chat.id} toolId={diffs.toolId} />}
      <details className="group">
        <summary className="flex w-fit list-none items-center gap-6 text-sm text-muted hover:text-text">
          <Chevron />
          Full input
        </summary>
        <pre className={`${BODY} mt-6 rounded border bg-bg pl-10`}>{JSON.stringify(permission.input, null, 2)}</pre>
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
              <AlwaysAllow host={permission.sshHost} disabled={!connected} trust={(scope) => respond(true, scope)} />
            )}
          </div>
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
  status === 'stopping' ? 'Stopping…' : status === 'idle' ? 'Not answered · the turn ended' : `Waiting for ${waitingFor}`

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
export const REMOVE_HOST = 'Remove it on its profile in Settings → Permissions. A space’s own list goes once it’s put on a profile from the shield in its message box.'

// Approves the request and adds its SSH server (with its key) to Allowed SSH hosts, in this space or in Settings, so
// later commands to it run without asking.
function AlwaysAllow({ host, disabled, trust }: AlwaysAllowProps) {
  const what = host.key ? `${host.host} with the key ${host.key}` : host.host
  return (
    <Menu
      hint={`Approve, and add ${what} to Allowed SSH hosts, so ssh, scp and rsync to it run without asking. ${REMOVE_HOST}`}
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
