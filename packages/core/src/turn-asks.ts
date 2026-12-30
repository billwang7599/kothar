// What a running turn asks: permission requests and questions, from the engine or raised in its session by Kothar and
// extensions, from the moment they're logged until they're answered or their turn ends. The core's rules answer a
// request first, then extensions' policies, else the user's card. The turn itself (its session, status and end) is
// openTurns' (turn.ts).
import { randomBytes } from 'node:crypto'
import type { Extension, PermissionRequest, PermissionVerdict } from '@kothar/extension-api'
import type { Chat } from './chat.ts'
import { doingEvent } from './freeze-log.ts'
import { ALLOW_ALL_RULE, decide, READ_ONLY_REASON, trustableSshHost, type RuledVerdict, type verdictOf } from './permissions.ts'
import { allowsAll, type Answers, type ChatEntry, type ChatStatus, type EngineEvent, type Question, type Session, type SshHost } from './shared.ts'
import type { TurnDeps } from './turn.ts'

export type TurnAsksDeps = Pick<TurnDeps, 'now' | 'append' | 'detailOf' | 'contextOf' | 'watchersOf' | 'extensionError' | 'activity'> & {
  // openTurns' own: a chat waits while a request is pending, and runs again once none is.
  setStatus: (chat: Chat, status: ChatStatus) => void
}

/** The space a card's Always allow would let its chat message without asking (send-consent.ts). */
export type AlwaysMessage = { chatId: string; name: string }
export type AskOptions = { userOnly?: boolean; requestId?: string; alwaysMessage?: AlwaysMessage }

/** The session a turn's asks belong to, as openTurns runs it. */
export type AskingSession = {
  // The turn's session, once its engine started it.
  ref: { readonly session?: Session }
  // Read at each request, so a switch flipped mid-turn counts at once.
  permissionsOf: () => Parameters<typeof verdictOf>[1]
  // Handles an event as if the engine had sent it.
  emit: (event: EngineEvent) => void
  // Runs something that may fail to save, telling the user if it does.
  guarded: (run: () => void) => void
}

export function openTurnAsks(deps: TurnAsksDeps) {
  const { now, append, setStatus, detailOf, contextOf, watchersOf, extensionError, activity } = deps
  // A request's key in the three maps below: engines number their requests, so two chats' may have the same id, and so may
  // two turns' of one chat.
  const keyOf = (chat: Chat, requestId: string) => `${chat.info.id}\n${requestId}`
  // Requests left to the user, by key, so their answer is recorded with what was asked.
  const asked = new Map<string, PermissionRequest>()
  // The SSH server each request left to the user could be always allowed by (trustableSshHost), by key.
  const sshHostsAsked = new Map<string, SshHost>()
  // The space each request offers to always allow messages to (AskOptions.alwaysMessage), by key.
  const messagesAsked = new Map<string, AlwaysMessage>()
  // Permission requests an extension raised (host.requestPermission), by id: answered here, not by the engine.
  const extensionAsks = new Map<string, { chat: Chat; resolve: (verdict: RuledVerdict) => void }>()
  // Questions Kothar raised itself (ask_user, host.askUser), by id: answered here, not by the engine.
  const ownQuestions = new Map<string, { chat: Chat; resolve: (answers: Answers | undefined) => void }>()
  // Requests only the user (or Allow all) may answer (AskOptions.userOnly), by id, until they're raised.
  const userOnly = new Set<string>()
  // Each chat's latest session, for Kothar's and extensions' own asks to go through as an engine's do.
  const live = new WeakMap<Chat, Pick<AskingSession, 'ref'> & ReturnType<typeof ownAsks>>()

  // Answers a request where it came from: the extension's own, else the engine's session.
  const respondTo = (session: Session | undefined, requestId: string, verdict: RuledVerdict) => {
    const own = extensionAsks.get(requestId)
    if (!own) return session?.respond(requestId, verdict.allow, verdict.message)
    extensionAsks.delete(requestId)
    own.resolve(verdict)
  }

  const forget = (chat: Chat, requestId: string) => {
    asked.delete(keyOf(chat, requestId))
    sshHostsAsked.delete(keyOf(chat, requestId))
    messagesAsked.delete(keyOf(chat, requestId))
  }

  // The turn ended or the chat stopped: nothing it asked is pending any more. An extension's request left unanswered is
  // denied, and Kothar's own question goes unanswered.
  const drop = (chat: Chat, why: string) => {
    for (const requestId of chat.pendingRequests.keys()) forget(chat, requestId)
    chat.pendingRequests.clear()
    for (const [requestId, own] of extensionAsks) {
      if (own.chat !== chat) continue
      extensionAsks.delete(requestId)
      own.resolve({ allow: false, message: why, rule: why })
    }
    for (const [requestId, own] of ownQuestions) {
      if (own.chat !== chat) continue
      ownQuestions.delete(requestId)
      own.resolve(undefined)
    }
  }

  // An answered request lets a waiting chat run on, unless another, or an extension's wait, still holds it.
  const runOn = (chat: Chat) => {
    if (chat.status === 'waiting' && chat.pendingRequests.size === 0 && chat.waits.size === 0) setStatus(chat, 'running')
  }

  const recordPermission = (chat: Chat, request: PermissionRequest, allow: boolean, rule: string, message?: string) =>
    activity?.emit(chat.info.id, () => ({
      kind: 'permission',
      title: `${allow ? 'Allowed' : 'Denied'}: ${request.summary || request.name}`,
      decision: allow ? 'allowed' : 'denied',
      rule,
      detail: [
        `${request.name} (${request.kind})`,
        ...(request.path !== undefined ? [`Path: ${request.path}`] : []),
        ...(request.command !== undefined ? [`Command: ${request.command}`] : []),
        ...(message ? [`Told the agent: ${message}`] : []),
      ].join('\n'),
    }))

  // The first extension with a verdict answers; an extension's promise is waited for before asking the next.
  const extensionVerdict = (
    request: PermissionRequest,
    chat: Chat,
  ): RuledVerdict | undefined | Promise<RuledVerdict | undefined> => {
    const watchers = watchersOf('onPermissionRequested')
    const checked = (extension: Extension, verdict: PermissionVerdict | undefined) => {
      if (verdict === undefined || verdict === null) return undefined
      if (typeof verdict.allow === 'boolean') return { ...verdict, rule: `Extension: ${extension.name}` }
      extensionError(extension, new Error('A permission verdict needs allow: true or false'))
      return undefined
    }
    const ask = (from: number): RuledVerdict | undefined | Promise<RuledVerdict | undefined> => {
      for (let i = from; i < watchers.length; i++) {
        const extension = watchers[i]!
        let answer: ReturnType<NonNullable<Extension['onPermissionRequested']>>
        try {
          answer = extension.onPermissionRequested!(request, detailOf(chat), contextOf(extension))
        } catch (error) {
          extensionError(extension, error)
          continue
        }
        if (answer instanceof Promise) {
          return answer.then(
            (verdict) => checked(extension, verdict) ?? ask(i + 1),
            (error) => (extensionError(extension, error), ask(i + 1)),
          )
        }
        const verdict = checked(extension, answer)
        if (verdict) return verdict
      }
      return undefined
    }
    return ask(0)
  }

  // A session's asks as its turn opens: log and decide take each permission request its engine sends, in that order.
  const forSession = (chat: Chat, session: AskingSession) => {
    const { ref, permissionsOf, guarded } = session
    live.set(chat, { ref, ...ownAsks(chat, session) })
    const log = (event: PermissionRequest, at: string) => {
      // The server the card may offer to always allow; kept with the request, so respond can save it.
      const sshHost = trustableSshHost(event, permissionsOf())
      const alwaysMessage = messagesAsked.get(keyOf(chat, event.requestId))
      append(chat, { at, ...event, ...(sshHost && { sshHost }), ...(alwaysMessage && { alwaysMessage }) })
      if (sshHost) sshHostsAsked.set(keyOf(chat, event.requestId), sshHost)
    }
    const decideOn = (event: PermissionRequest) => {
      const { requestId } = event
      const settle = (verdict: RuledVerdict | undefined) => {
        if (!verdict) {
          chat.pendingRequests.set(requestId, 'permission')
          asked.set(keyOf(chat, requestId), event)
          return setStatus(chat, 'waiting')
        }
        chat.pendingRequests.delete(requestId)
        forget(chat, requestId)
        const resolvedAt = now().toISOString()
        append(chat, { at: resolvedAt, type: 'permission.resolved', requestId, allow: verdict.allow, auto: true, ...(verdict.outside && { outside: true as const }) })
        runOn(chat)
        recordPermission(chat, event, verdict.allow, verdict.rule, verdict.message)
        respondTo(ref.session, requestId, verdict)
      }
      // Asked of the user alone (forget, review_subagent, an extension's userOnly): no rule or extension answers it. Allow all does, since it
      // approves everything; in a read-only turn the card still asks.
      if (userOnly.delete(requestId)) {
        const { switches, readOnly } = permissionsOf()
        return settle(!readOnly && allowsAll(...switches) ? { allow: true, rule: ALLOW_ALL_RULE } : undefined)
      }
      // The freeze log (freeze-log.ts) names this step, the tool and the command's length if this check never ends.
      const checked = doingEvent('checking a command', chat.info.id, event)
      let own: ReturnType<typeof decide>
      try {
        own = decide(event, permissionsOf())
      } finally {
        checked()
      }
      // The core's denials stand, and so does Allow all; otherwise an extension's policy goes first.
      if (own?.allow === false || own?.rule === ALLOW_ALL_RULE) return settle(own)
      const fromExtensions = extensionVerdict(event, chat)
      if (!(fromExtensions instanceof Promise)) return settle(fromExtensions ?? own)
      // Pending, so the user can still answer it while an extension decides; whoever answers first wins.
      chat.pendingRequests.set(requestId, 'permission')
      void fromExtensions.then((verdict) => {
        if (chat.session !== ref.session || chat.pendingRequests.get(requestId) !== 'permission') return
        guarded(() => settle(verdict ?? own))
      })
    }
    return { log, decide: decideOn }
  }

  // What Kothar and extensions ask in a session.
  const ownAsks = (chat: Chat, { permissionsOf, emit }: AskingSession) => {
    // An extension's request (host.requestPermission), raised in this session as if the engine had: the core's rules,
    // extensions' policies, else the user's card, and the Activity record. changes: what it does may change something,
    // so a read-only turn refuses it.
    // options.userOnly: only the user answers it, or Allow all outside a read-only turn (forget, review_subagent, an
    // extension's own userOnly); a
    // read-only turn doesn't refuse it. requestId: the caller's own id for it. alwaysMessage: the card offers it.
    const ask = (request: Omit<PermissionRequest, 'type' | 'requestId'>, changes: boolean, options: AskOptions = {}) =>
      new Promise<RuledVerdict>((resolve) => {
        const requestId = options.requestId ?? `x-${randomBytes(6).toString('hex')}`
        const event = { type: 'permission.requested' as const, ...request, requestId }
        const readOnly = permissionsOf().readOnly
        if (options.userOnly) userOnly.add(requestId)
        else if (readOnly && changes) {
          const message = readOnly.reason?.trim() || READ_ONLY_REASON
          recordPermission(chat, event, false, 'Read-only turn', message)
          return resolve({ allow: false, message, rule: 'Read-only turn' })
        }
        if (options.alwaysMessage) messagesAsked.set(keyOf(chat, requestId), options.alwaysMessage)
        extensionAsks.set(event.requestId, { chat, resolve })
        emit(event)
      })
    // A question Kothar asks in this session (ask_user, host.askUser), shown as the engine's own questions are.
    const askQuestions = (questions: Question[]) =>
      new Promise<Answers | undefined>((resolve) => {
        const requestId = `q-${randomBytes(6).toString('hex')}`
        ownQuestions.set(requestId, { chat, resolve })
        emit({ type: 'question.asked', requestId, questions })
      })
    return { ask, askQuestions }
  }

  // The engine, or Kothar, asked the user a question: the chat waits for the answer.
  const questionAsked = (chat: Chat, requestId: string) => {
    chat.pendingRequests.set(requestId, 'question')
    setStatus(chat, 'waiting')
  }

  // Whether a card was answered already, here or in another window: its request is no longer pending and the log has
  // its answer. A second window a step behind can still click it; that click is told so quietly (protocol.ts) rather
  // than refused with an error.
  const answeredAlready = (chat: Chat, requestId: string, kind: 'permission' | 'question') => {
    if (chat.session && chat.pendingRequests.get(requestId) === kind) return false
    const type = kind === 'question' ? 'question.resolved' : 'permission.resolved'
    return chat.entries.findLastIndex((e) => e.type === type && e.requestId === requestId) >= 0
  }

  // Logs the user's answer to a pending ask, and gives the session to tell. Throws if it isn't pending any more.
  const settle = (chat: Chat, entry: Extract<ChatEntry, { type: 'permission.resolved' | 'question.resolved' }>) => {
    const kind = entry.type === 'question.resolved' ? 'question' : 'permission'
    if (!chat.session || chat.pendingRequests.get(entry.requestId) !== kind) {
      // No id: the user reads this, and it means nothing to them.
      throw new Error(`No pending ${kind === 'question' ? kind : 'permission request'}: it isn't waiting for an answer any more`)
    }
    chat.pendingRequests.delete(entry.requestId)
    append(chat, entry)
    runOn(chat)
    return chat.session
  }

  const respond = (chat: Chat, requestId: string, allow: boolean) => {
    const entry = { at: now().toISOString(), type: 'permission.resolved' as const, requestId, allow }
    respondTo(settle(chat, entry), requestId, { allow, rule: 'You' })
    const request = asked.get(keyOf(chat, requestId))
    forget(chat, requestId)
    if (request) recordPermission(chat, request, allow, 'You')
  }

  const answer = (chat: Chat, requestId: string, answers: unknown) => {
    const valid = (list: unknown) => Array.isArray(list) && list.every((text) => typeof text === 'string')
    const isObject = typeof answers === 'object' && answers !== null && !Array.isArray(answers)
    if (answers !== undefined && !(isObject && Object.values(answers).every(valid))) {
      throw new Error('Answers must give each question a list of choices')
    }
    const given = answers as Answers | undefined
    const entry = { at: now().toISOString(), type: 'question.resolved' as const, requestId }
    const session = settle(chat, { ...entry, ...(given && { answers: given }) })
    const own = ownQuestions.get(requestId)
    if (!own) return session.answer?.(requestId, given)
    ownQuestions.delete(requestId)
    own.resolve(given)
  }

  // host.requestPermission: only while the chat has a session to ask in.
  const requestPermission = (chat: Chat, request: Omit<PermissionRequest, 'type' | 'requestId'>, changes: boolean, options?: AskOptions) => {
    const session = live.get(chat)
    if (!chat.session || !session || session.ref.session !== chat.session) {
      return Promise.reject(new Error(`${chat.info.name} has no turn running to ask in`))
    }
    return session.ask(request, changes, options)
  }

  // ask_user and host.askUser: only while the chat has a session to ask in. Resolves undefined when it goes unanswered.
  const askQuestions = (chat: Chat, questions: Question[]) => {
    const session = live.get(chat)
    if (!chat.session || !session || session.ref.session !== chat.session) {
      return Promise.reject(new Error(`${chat.info.name} has no turn running to ask in`))
    }
    return session.askQuestions(questions)
  }

  // The SSH server a pending request's card offers to always allow, if any.
  const sshHostAsked = (chat: Chat, requestId: string) =>
    chat.pendingRequests.get(requestId) === 'permission' ? sshHostsAsked.get(keyOf(chat, requestId)) : undefined

  // The space a pending request's card offers to always allow messages to, if any.
  const messageAsked = (chat: Chat, requestId: string) =>
    chat.pendingRequests.get(requestId) === 'permission' ? messagesAsked.get(keyOf(chat, requestId)) : undefined

  return { forSession, questionAsked, drop, requestPermission, askQuestions, respond, answer, answeredAlready, sshHostAsked, messageAsked }
}
