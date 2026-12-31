// What shows between the transcript and the message box: the archived and engine notes, the queue, workers'
// permission requests, extensions waiting on the user, and a worker's view-only bar.
import { memo, useCallback, useContext, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { ClientMessage, Connectivity, ExtensionInfo, ModelLists } from '@kothar/core/shared'
import { Button, CHAT_NOUN, confirm, Hint, MOTION } from '../controls.tsx'
import { LineIcon } from '../line-icon.tsx'
import { CONNECT_AI, NeedsAiContext, SET_UP } from '../engine-state.tsx'
import { useSteady } from '../quiet.ts'
import { engineName, listNameOf, type ChatView, type State, type WorkerRequest } from '../state.ts'
import type { SettingsPage } from '../settings.tsx'
import { FORCE_STOP_HINT } from './composer.tsx'
import { PermissionPrompt } from './permission.tsx'
import { QuestionCard } from './question.tsx'
import { Text } from '../text-row.tsx'
import { CARD_FOCUS, WAITING_CARD } from './waiting-card.ts'

// A quiet line above the message box, in the chat column.
const BAR_LINE = 'mx-auto mb-8 flex max-w-column items-center gap-8 text-sm text-muted'

type Send = (m: ClientMessage) => void
type Engine = State['engines'][number]

export function ArchivedNote({ connected, unarchive }: { connected: boolean; unarchive: () => void }) {
  return (
    <div className={BAR_LINE}>
      <span className="flex-1">
        This {CHAT_NOUN.one} is archived. Its history stays; unarchive it to continue.
      </span>
      <Button size="small" disabled={!connected} onClick={unarchive}>
        Unarchive
      </Button>
    </div>
  )
}

type EngineNoteProps = {
  chat: ChatView
  offers?: Engine
  noEngineOn: boolean
  modelLists?: ModelLists
  // For the name of a role an extension declares.
  extensions?: ExtensionInfo[]
  connected: boolean
  send: Send
  openSettings: (page?: SettingsPage) => void
}

/** Why this chat's model can't run, with the way back to Settings; with no engine on, to setup, as Home says it. */
export function EngineNote({ chat, offers, noEngineOn, modelLists, extensions, connected, send, openSettings }: EngineNoteProps) {
  const { setUp } = useContext(NeedsAiContext)
  return (
    <div className="mx-auto flex max-w-column items-center gap-12 rounded-lg border border-dashed px-14 py-12 text-muted">
      <span className="flex-1">
        {noEngineOn
          ? CONNECT_AI
          : chat.model
            ? `${chat.model} on ${engineName(offers) || chat.engine} can't run: ${offers?.enabled ? 'the engine no longer offers it' : 'the engine is off or gone'}. Pick another model, or go back to the models in Settings.`
            : `Nothing in the ${listNameOf(chat.role, modelLists, extensions)} model list can run. Add a model, or turn its engine on, in Settings.`}
      </span>
      {chat.model && !noEngineOn && (
        <Button size="small" disabled={!connected} onClick={() => send({ type: 'chat.setModel', chatId: chat.id })}>
          Use Settings' models
        </Button>
      )}
      <Button variant="primary" size="small" onClick={() => (noEngineOn ? setUp() : openSettings('models'))}>
        {noEngineOn ? SET_UP : 'Open Settings'}
      </Button>
    </div>
  )
}

// What the offline line says (OfflineNote, and the queue's last line while the computer is offline).
export const OFFLINE_WORDS = {
  os: "You're offline. Messages send when you're back.",
  queued: "You're offline. Sends when you're back.",
  errors: "Can't reach the internet right now.",
  errorsHint: 'Kothar’s last calls failed on the network. Messages still send; background work waits until one gets through.',
} as const

// The queue's last line for messages Kothar hasn't said it has yet (outbox.ts). back never says "reconnecting": the top of
// the chat and the message box do.
export const SENDS_ONCE_BACK = 'Sends once Kothar is back.'

// Messages wait in the queue only while the computer says it's offline; on network errors alone they still send.
export const holdsMessages = (offline?: Connectivity) => offline?.offline === true && offline.reason === 'os'

/**
 * Kothar is offline: one calm line above the message box. Everything on this computer keeps working; messages sent now
 * wait in the queue (whose own last line says so instead) and go once it's back.
 */
type OfflineNoteProps = { chat: ChatView; offline: Connectivity; held?: boolean }
// The chat changes on every streamed chunk; the note reads only its queue, so it draws again only when that does.
const sameOfflineNote = (a: OfflineNoteProps, b: OfflineNoteProps) => a.chat.queue === b.chat.queue && a.offline === b.offline && a.held === b.held
export const OfflineNote = memo(function OfflineNote({ chat, offline, held = false }: OfflineNoteProps) {
  const queued = holdsMessages(offline) && (held || chat.queue.some((q) => !q.steering))
  const shown = offline.offline && !queued
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <m.div key="offline" {...MOTION.collapse}>
          <div role="status" className={BAR_LINE}>
            <OfflineIcon />
            {offline.reason === 'errors' ? (
              <Hint text={OFFLINE_WORDS.errorsHint}>
                <span tabIndex={0}>{OFFLINE_WORDS.errors}</span>
              </Hint>
            ) : (
              <span>{OFFLINE_WORDS.os}</span>
            )}
          </div>
        </m.div>
      )}
    </AnimatePresence>
  )
}, sameOfflineNote)

/** A small glyph at the start of a line, drawn in currentColor, quiet like the words beside it. */
const GLYPH = { strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'shrink-0' } as const

/** A cloud with a slash: offline. */
export function OfflineIcon() {
  return (
    <LineIcon {...GLYPH}>
      <path d="M5.2 5.4A3.6 3.6 0 0 1 11.3 6.6 2.6 2.6 0 0 1 12.6 11.5M10 12.5H4.6a2.6 2.6 0 0 1-.6-5.1" />
      <path d="M2.5 2.5l11 11" />
    </LineIcon>
  )
}

/** Permission requests and questions from the workers below this chat, answered here. */
export function WorkerRequests({ requests, connected, send }: { requests: WorkerRequest[]; connected: boolean; send: Send }) {
  return (
    <ul
      className="mx-auto mb-8 flex max-h-[50vh] max-w-column flex-col gap-8 overflow-y-auto"
      aria-label="Subagent requests"
    >
      {requests.map((r) => (
        <li key={`${r.chat.id}-${r.kind === 'permission' ? r.permission.requestId : r.question.requestId}`}>
          {r.kind === 'permission' ? (
            <PermissionPrompt permission={r.permission} chat={r.chat} connected={connected} send={send} fromWorker apart />
          ) : (
            <QuestionCard item={r.question} chat={r.chat} connected={connected} send={send} fromWorker />
          )}
        </li>
      ))}
    </ul>
  )
}

type Wait = { chat: ChatView; wait: NonNullable<ChatView['waits']>[number] }

/** Extensions waiting on the user, in this chat or a worker below it. */
// inbox: drawn on an Inbox card, which also shows the buttons marked inbox; the bar above the composer leaves them out.
export function Waits({ chat, waits, connected, send, inbox = false }: { chat: ChatView; waits: Wait[]; connected: boolean; send: Send; inbox?: boolean }) {
  // Waits answered with a closing button (such as Done): hidden from the click on, before the core says they ended,
  // so the bar goes at once and can't be clicked twice. Forgotten once the core drops the wait.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set())
  const keyOf = ({ chat: of, wait }: Wait) => `${of.id}\u0000${wait.extension}\u0000${wait.text}`
  const keys = new Set(waits.map(keyOf))
  // Dropped during render, as React allows for state that follows props.
  if ([...answered].some((key) => !keys.has(key))) setAnswered(new Set([...answered].filter((key) => keys.has(key))))
  const visible = waits.filter((w) => !answered.has(keyOf(w)))
  if (!visible.length) return null
  // A wait the chat gets past by itself (a pause until a usage limit resets) asks nothing: one calm line, not a card.
  const paused = visible.filter(({ wait }) => wait.goesOn)
  const shown = visible.filter(({ wait }) => !wait.goesOn)
  return (
    <>
      {paused.length > 0 && <PausedLines chat={chat} waits={paused} connected={connected} send={send} />}
      {shown.length > 0 && <AskingWaits chat={chat} waits={shown} connected={connected} send={send} inbox={inbox} onClosed={(item) => setAnswered((before) => new Set(before).add(keyOf(item)))} />}
    </>
  )
}

/**
 * Paused until it goes on by itself (ExtensionWait.goesOn): "Paused for usage limit · resumes at 7:31 AM", muted with a
 * pause glyph, like the offline line, and its buttons as quiet ghost ones at its end. The user came to see why the
 * chat stopped and when it carries on; nothing here needs them, so nothing is amber or primary.
 */
function PausedLines({ chat, waits, connected, send }: { chat: ChatView; waits: Wait[]; connected: boolean; send: Send }) {
  return (
    <ul className="mx-auto mb-8 flex max-w-column flex-col gap-4" aria-label="Paused">
      {waits.map(({ chat: of, wait }) => (
        // Not role="status": a list holds only list items, and the chat's live region says the line as the turn ends
        // (chat/turn-announcement.ts).
        <li key={`${of.id}-${wait.extension}`} className="flex flex-wrap items-center gap-x-8 gap-y-2 text-sm text-muted">
          <span className="flex min-w-0 flex-1 basis-240 items-center gap-8">
            <PauseIcon />
            <span className="min-w-0">
              {of.id !== chat.id && (
                <>
                  Subagent <strong className="font-medium text-text">{of.name}</strong>:{' '}
                </>
              )}
              {wait.text}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {wait.buttons.filter((b) => !b.inbox).map((button) => (
              <Hint key={button.id} text={button.hint}>
                <Button
                  size="small"
                  variant="ghost"
                  disabled={!connected}
                  onClick={() => send({ type: 'extension.wait.answer', chatId: of.id, extension: wait.extension, button: button.id })}
                >
                  {button.label}
                </Button>
              </Hint>
            ))}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Two upright bars: paused, going on by itself. */
function PauseIcon() {
  return (
    <LineIcon {...GLYPH}>
      <circle cx="8" cy="8" r="6.3" />
      <path d="M6.6 5.8v4.4M9.4 5.8v4.4" />
    </LineIcon>
  )
}

type AskingProps = { chat: ChatView; waits: Wait[]; connected: boolean; send: Send; inbox: boolean; onClosed: (item: Wait) => void }

/** Waits that ask the user for something: amber cards, as permission requests are. */
function AskingWaits({ chat, waits: shown, connected, send, inbox, onClosed }: AskingProps) {
  return (
    <ul className="mx-auto mb-8 flex max-w-column flex-col gap-8" aria-label="Waiting for you">
      {shown.map((item) => {
        const { chat: of, wait } = item
        const buttons = wait.buttons.filter((b) => inbox || !b.inbox)
        // One primary per card. On the Inbox card an Inbox-only button marked primary (Plan's Approve) is it, and the
        // bar's own primary (Show plan) steps down to a ghost there; in the bar above the composer nothing changes.
        const inboxLeads = inbox && buttons.some((b) => b.inbox && b.primary)
        const primary = (b: (typeof buttons)[number]) => !!b.primary && (!inboxLeads || !!b.inbox)
        const lands = buttons.findIndex(primary)
        return (
          <li
            key={`${of.id}-${wait.extension}`}
            {...{ [WAITING_CARD]: '' }}
            className={`flex flex-wrap items-center gap-8 rounded-lg border border-l-3 border-permission-border border-l-amber bg-permission-bg px-14 py-10 shadow-raised ${inbox ? 'justify-end' : ''}`}
          >
            {/* In the Inbox the opened row above already says what waits ("Plan ready", or the subagent and its words),
                and names the card's region for screen readers, so the card holds only its answers. */}
            {!inbox && (
              <span className="min-w-0 flex-1 basis-240 text-body">
                {of.id !== chat.id && (
                  <>
                    Subagent <strong>{of.name}</strong>:{' '}
                  </>
                )}
                {wait.text}
              </span>
            )}
            {buttons.map((button, n) => (
              <Hint key={button.id} text={button.hint}>
                <Button
                  {...(n === Math.max(lands, 0) && { [CARD_FOCUS]: '' })}
                  size="small"
                  variant={primary(button) ? 'primary' : button.primary ? 'ghost' : 'default'}
                  disabled={!connected}
                  onClick={async () => {
                    if (button.confirm && !(await confirm(button.confirm))) return
                    if (button.closes) onClosed(item)
                    send({ type: 'extension.wait.answer', chatId: of.id, extension: wait.extension, button: button.id })
                  }}
                >
                  {button.label}
                </Button>
              </Hint>
            ))}
          </li>
        )
      })}
    </ul>
  )
}

type WorkerBarProps = { chat: ChatView; parentName: string; model?: string; busy: boolean; connected: boolean; stop: () => void }

/**
 * In a worker's own view, in place of the message box: whose worker it is, the model it runs on (it has no composer to
 * show it), and Stop while it runs, by Esc too (esc-anywhere.ts). Not while stopping: a second Stop force-stops, which takes
 * a click.
 */
export function WorkerBar({ chat, parentName, model, busy, connected, stop }: WorkerBarProps) {
  const { esc } = useSteady({
    esc: () => {
      const stops = busy && connected && chat.status !== 'stopping'
      if (stops) stop()
      return stops
    },
  })
  const hearEsc = useCallback(() => {
    let gone = false
    let deaf: (() => void) | undefined
    // Should it fail to load, the Stop button is still there.
    void import('../esc-anywhere.ts').then((late) => gone || (deaf = late.onEscAnywhere(esc)), () => {})
    return () => {
      gone = true
      deaf?.()
    }
  }, [esc])
  return (
    <div
      ref={hearEsc}
      className="mx-auto flex max-w-column items-center gap-12 rounded-lg border border-dashed px-14 py-10 text-muted"
      aria-label="Subagent"
    >
      {/* One line: the lead's name gives way first, to a few letters; a model is cut only past 40% of the line, "view only" never. */}
      <span className="flex min-w-0 flex-1 gap-4">
        <Text kind="preview" className="min-w-[3em]!">{`Subagent of ${parentName ?? 'another chat'}`}</Text>
        {model && <Text kind="preview" className="max-w-[40%] shrink-0">{` · ${model}`}</Text>}
        <Text kind="value"> · view only</Text>
      </span>
      {busy && (
        <Hint text={chat.status === 'stopping' ? FORCE_STOP_HINT : 'Stops this subagent · Esc'}>
          <Button
            variant="danger"
            size="small"
            className={chat.status === 'stopping' ? 'enabled:motion-safe:animate-[blink_1.4s_steps(28)_infinite]' : ''}
            disabled={!connected}
            onClick={stop}
          >
            {chat.status === 'stopping' ? 'Stopping…' : 'Stop'}
          </Button>
        </Hint>
      )}
    </div>
  )
}
