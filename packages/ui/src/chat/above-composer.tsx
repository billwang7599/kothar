// What shows between the transcript and the message box: the archived and engine notes, the queue, workers'
// permission requests, extensions waiting on the user, and a worker's view-only bar.
import { useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import type { ClientMessage, ExtensionInfo, ModelLists } from '@kothar/core/shared'
import { Button, CHAT_NOUN, confirm, Hint, MOTION } from '../controls.tsx'
import { engineName, listNameOf, type ChatView, type State, type WorkerRequest } from '../state.ts'
import type { SettingsPage } from '../settings.tsx'
import { PaperclipIcon } from './attachments.tsx'
import { FORCE_STOP_HINT } from './composer.tsx'
import { PermissionPrompt } from './permission.tsx'
import { QuestionCard } from './question.tsx'
import { CARD_FOCUS, WAITING_CARD } from './waiting-card.ts'

type Send = (m: ClientMessage) => void
type Engine = State['engines'][number]

export function ArchivedNote({ connected, unarchive }: { connected: boolean; unarchive: () => void }) {
  return (
    <div className="mx-auto mb-8 flex max-w-column items-center gap-8 text-sm text-muted">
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

/** Why this chat's model can't run, with the way back to Settings. */
export function EngineNote({ chat, offers, noEngineOn, modelLists, extensions, connected, send, openSettings }: EngineNoteProps) {
  return (
    <div className="mx-auto flex max-w-column items-center gap-12 rounded-lg border border-dashed px-14 py-12 text-muted">
      <span className="flex-1">
        {noEngineOn
          ? 'No engine is on. Turn one on in Settings to start chatting.'
          : chat.model
            ? `${chat.model} on ${engineName(offers) || chat.engine} can't run: ${offers?.enabled ? 'the engine no longer offers it' : 'the engine is off or gone'}. Pick another model, or go back to the models in Settings.`
            : `Nothing in the ${listNameOf(chat.role, modelLists, extensions)} model list can run. Add a model, or turn its engine on, in Settings.`}
      </span>
      {chat.model && !noEngineOn && (
        <Button size="small" disabled={!connected} onClick={() => send({ type: 'chat.setModel', chatId: chat.id })}>
          Use Settings' models
        </Button>
      )}
      <Button variant="primary" size="small" onClick={() => openSettings(noEngineOn ? 'engines' : 'models')}>
        Open Settings
      </Button>
    </div>
  )
}

/** Messages waiting for the turn to end, or steered ones for its next step, each with × while it can still be taken back. */
export function QueuedMessages({ chat, connected, send }: { chat: ChatView; connected: boolean; send: Send }) {
  return (
    <AnimatePresence initial={false}>
      {chat.queue.length > 0 && (
        <m.div key="queue" {...MOTION.collapse}>
          <ul className="mx-auto mb-8 flex max-w-column flex-col text-sm" aria-label="Queued messages">
            <AnimatePresence initial={false}>
              {chat.queue.map((q) => (
                <m.li key={q.id} {...MOTION.collapse}>
                  <div className="mb-4 flex items-center gap-8 rounded border border-dashed py-2 pr-4 pl-10 text-muted">
                    <Hint text={q.text} whenCut>
                      <span className="flex min-w-0 flex-1 items-center gap-6">
                        {q.steering && <span className="shrink-0 text-faint">Steering in at the next step:</span>}
                        {q.report && <span className="shrink-0 text-faint">Subagent {q.report.name} reported:</span>}
                        {q.text && <span className="truncate">{q.text}</span>}
                        {q.attachments && (
                          <span className="flex min-w-0 shrink-0 items-center gap-4 text-faint last:shrink">
                            <PaperclipIcon />
                            <span className="truncate">{q.attachments.map((a) => a.name).join(', ')}</span>
                          </span>
                        )}
                      </span>
                    </Hint>
                    {q.steering && !q.takeBack ? (
                      <span className="shrink-0 text-faint">With the engine, can't be taken back</span>
                    ) : (
                      <Hint text={q.steering ? 'Take back' : 'Remove queued message'}>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="shrink-0"
                          aria-label={q.steering ? 'Take back' : 'Remove queued message'}
                          disabled={!connected}
                          onClick={() => send({ type: 'chat.unqueue', chatId: chat.id, id: q.id })}
                        >
                          ×
                        </Button>
                      </Hint>
                    )}
                  </div>
                </m.li>
              ))}
            </AnimatePresence>
            {chat.queue.some((q) => !q.steering) && <li className="text-sm text-faint">Sends when this turn ends</li>}
          </ul>
        </m.div>
      )}
    </AnimatePresence>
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
            <PermissionPrompt permission={r.permission} chat={r.chat} connected={connected} send={send} fromWorker />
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
  const shown = waits.filter((w) => !answered.has(keyOf(w)))
  if (!shown.length) return null
  return (
    <ul className="mx-auto mb-8 flex max-w-column flex-col gap-8" aria-label="Waiting for you">
      {shown.map((item) => {
        const { chat: of, wait } = item
        const buttons = wait.buttons.filter((b) => inbox || !b.inbox)
        const lands = buttons.findIndex((b) => b.primary)
        return (
          <li
            key={`${of.id}-${wait.extension}`}
            {...{ [WAITING_CARD]: '' }}
            className="flex flex-wrap items-center gap-8 rounded-lg border border-l-3 border-permission-border border-l-amber bg-permission-bg px-14 py-10 shadow-raised"
          >
            <span className="min-w-0 flex-1 basis-240 text-body">
              {of.id !== chat.id && (
                <>
                  Subagent <strong>{of.name}</strong>:{' '}
                </>
              )}
              {wait.text}
            </span>
            {buttons.map((button, n) => (
              <Hint key={button.id} text={button.hint}>
                <Button
                  {...(n === Math.max(lands, 0) && { [CARD_FOCUS]: '' })}
                  size="small"
                  variant={button.primary ? 'primary' : 'default'}
                  disabled={!connected}
                  onClick={async () => {
                    if (button.confirm && !(await confirm(button.confirm))) return
                    if (button.closes) setAnswered((before) => new Set(before).add(keyOf(item)))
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

type WorkerBarProps = { chat: ChatView; parentName: string; busy: boolean; connected: boolean; stop: () => void }

/** In a worker's own view, in place of the message box: whose worker it is, and Stop while it runs. */
export function WorkerBar({ chat, parentName, busy, connected, stop }: WorkerBarProps) {
  return (
    <div
      className="mx-auto flex max-w-column items-center gap-12 rounded-lg border border-dashed px-14 py-10 text-muted"
      aria-label="Subagent"
    >
      <span className="min-w-0 flex-1 truncate">
        Subagent of {parentName ?? 'another chat'} · view only
      </span>
      {busy && (
        <Hint text={chat.status === 'stopping' && FORCE_STOP_HINT}>
          <Button
            variant="danger"
            size="small"
            className={chat.status === 'stopping' ? 'enabled:motion-safe:animate-[blink_1.4s_ease-in-out_infinite]' : ''}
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
