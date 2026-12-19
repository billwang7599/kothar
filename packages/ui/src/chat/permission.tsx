// A permission request waiting in the chat (or a worker's, in its space), and the verdict pill once it's answered.
import { useId } from 'react'
import type { ClientMessage, ToolKind } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, Hint } from '../controls.tsx'
import { Menu } from '../menu.tsx'
import type { ChatView, Permission } from '../state.ts'
import { BODY } from './parts.tsx'
import { formatBinding, useBindings } from '../shortcuts.ts'
import { askWords, CARD_FOCUS, WAITING_CARD } from './waiting-card.ts'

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
  const pill = (
    <Hint text={hint}>
      <span data-verdict className={`${PILL} ${VERDICT_COLORS[outcome]} ${hint ? 'cursor-help' : ''}`}>
        {VERDICTS[outcome]}
        {/* In a narrow row the command matters more than the pill's second word (the row is the `step` container). */}
        {auto && outcome === 'allowed' && <span className="@max-[480px]/step:hidden"> automatically</span>}
      </span>
    </Hint>
  )
  if (!elsewhere) return pill
  return (
    <>
      {pill}
      <AnsweredElsewhere words="in another window" />
    </>
  )
}

/**
 * Why a card this window clicked shows someone else's answer: another window answered it first. A quiet line that
 * eases in beside the verdict (answered-elsewhere in styles.css), never an error.
 */
export function AnsweredElsewhere({ words }: { words: string }) {
  return (
    <span data-answered-elsewhere role="status" className="answered-elsewhere shrink-0 text-xs text-muted">
      {words}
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
}

/** The words a waiting card's landing button shows for the key that jumps to it, or undefined while it has none. */
export const jumpHint = (keys: string | null | undefined) => (keys ? `${formatBinding(keys)} brings you here from anywhere` : undefined)

export function PermissionPrompt({ permission, chat, connected, send, space, select, fromWorker }: PromptProps) {
  const respond = (allow: boolean, trustHost?: 'space' | 'global') =>
    send({ type: 'permission.respond', chatId: chat.id, requestId: permission.requestId, allow, ...(trustHost && { trustHost }) })
  const leadId = useId()
  const onceId = useId()
  const jump = jumpHint(useBindings().waitingCard)
  const words = askWords(permission, chat)
  const answerable = !space && chat.status === 'waiting'
  const danger = !!permission.buttons?.danger
  const landing = (safe: boolean) => (answerable && safe === danger ? { [CARD_FOCUS]: '' } : {})
  return (
    <div
      role="group"
      aria-labelledby={leadId}
      tabIndex={-1}
      className="flex flex-col gap-8 rounded-lg border border-l-3 border-permission-border border-l-amber bg-permission-bg px-12 py-12 shadow-raised outline-none focus-visible:outline-2 focus-visible:outline-accent"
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
        {words.reason && <div className="text-sm text-muted">{words.reason}</div>}
      </div>
      {permission.summary !== words.code && <pre className="rounded border bg-bg px-10 py-8">{permission.summary}</pre>}
      <details className="group">
        <summary className="flex w-fit list-none items-center gap-6 text-sm text-muted hover:text-text">
          <Chevron />
          Full input
        </summary>
        <pre className={`${BODY} mt-6 rounded border bg-bg pl-10`}>{JSON.stringify(permission.input, null, 2)}</pre>
      </details>
      {space && chat.status === 'waiting' ? (
        <div className="flex items-center gap-8 text-sm text-muted" data-waiting-in={space.id}>
          <span className="flex-1">Waiting for approval in {space.name}</span>
          {select && (
            <Button size="small" onClick={() => select(space.id)}>
              Go to {space.name}
            </Button>
          )}
        </div>
      ) : chat.status === 'waiting' ? (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap gap-8">
            <Hint text={danger ? undefined : jump}>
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
          {!permission.buttons && (
            <div id={onceId} className="text-sm text-faint">
              Only this once
            </div>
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
      <Button disabled={disabled} className="flex min-w-0 items-center gap-6" data-always-allow={host.host}>
        <span className="truncate">Always allow {host.host}</span>
        {/* Pointing down: it opens a menu. */}
        <span className="inline-flex rotate-90">
          <Chevron />
        </span>
      </Button>
    </Menu>
  )
}
