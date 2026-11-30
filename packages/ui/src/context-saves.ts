import type { ClientMessage, CoreMessage } from '@kothar/core/shared'

type Answer = (error?: string, current?: string) => void
const waiting = new Map<string, Answer>()
let next = 0

/** Sends message with a fresh requestId; answer hears the core's reply (an error, or undefined when done). */
export function ask(send: (m: ClientMessage) => void, message: ClientMessage & { requestId?: string }, answer: Answer) {
  const requestId = `ctx-${Date.now().toString(36)}-${next++}`
  waiting.set(requestId, answer)
  send({ ...message, requestId } as ClientMessage)
  return requestId
}

/** A context.reply from the core, routed to whoever asked. */
export function contextReplied(message: Extract<CoreMessage, { type: 'context.reply' }>) {
  const answer = waiting.get(message.requestId)
  waiting.delete(message.requestId)
  answer?.(message.error, message.current)
}

/** Forgets every question still waiting: the connection dropped, so no reply will come. */
export function dropWaiting() {
  for (const answer of waiting.values()) answer('Not connected')
  waiting.clear()
}

// An unsaved AGENTS.md edit: what was typed, and the file's text it was typed over.
export type AgentsDraft = { text: string; base: string }
const draftKey = (path: string) => `kothar.agentsDraft.${path}`

export function loadAgentsDraft(path: string): AgentsDraft | undefined {
  try {
    const stored = JSON.parse(localStorage.getItem(draftKey(path)) ?? 'null') as AgentsDraft | null
    return stored && typeof stored.text === 'string' && typeof stored.base === 'string' ? stored : undefined
  } catch {
    return undefined
  }
}

export function keepAgentsDraft(path: string, draft: AgentsDraft) {
  try {
    localStorage.setItem(draftKey(path), JSON.stringify(draft))
  } catch {
    // Storage full or blocked: the autosave still runs.
  }
}

/** Clears the kept draft; with text, only if it's still that one, so a newer edit stays. */
export function clearAgentsDraft(path: string, text?: string) {
  if (text !== undefined && loadAgentsDraft(path)?.text !== text) return
  localStorage.removeItem(draftKey(path))
}

/**
 * Writes an AGENTS.md over base, the text the edit began from: the core refuses it if the file says something else
 * now, and answer gets that as current.
 */
export function saveAgents(
  send: (m: ClientMessage) => void,
  target: { global: true } | { chatId: string },
  path: string,
  edit: AgentsDraft,
  answer?: Answer,
) {
  const { text, base } = edit
  const message: ClientMessage =
    'global' in target ? { type: 'instructions.write', text, base } : { type: 'context.write', chatId: target.chatId, text, base }
  return ask(send, message, (error, current) => {
    if (!error) clearAgentsDraft(path, text)
    answer?.(error, current)
  })
}
