// Install from folder asks first, like every Marketplace item: the core reads the folder (market.checkLocal, writing
// nothing), the user sees the same short confirmation an item from the catalog gets, and only then is it copied.
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'

export type LocalChecked = Extract<CoreMessage, { type: 'market.localChecked' }>

const waiting = new Map<string, (answer: LocalChecked) => void>()

/** Asks the core what the folder at path would install; the answer, or why it can't, comes back as market.localChecked. */
export function checkLocal(send: (m: ClientMessage) => void, path: string): Promise<LocalChecked> {
  return new Promise((resolve) => {
    waiting.get(path)?.({ type: 'market.localChecked', path, error: 'Asked again' })
    waiting.set(path, resolve)
    send({ type: 'market.checkLocal', path })
  })
}

/** A market.localChecked from the core, routed to whoever asked. */
export function localChecked(answer: LocalChecked) {
  const resolve = waiting.get(answer.path)
  waiting.delete(answer.path)
  resolve?.(answer)
}

/** The connection dropped: no answer will come. */
export function dropLocalChecks() {
  for (const [path, resolve] of waiting) resolve({ type: 'market.localChecked', path, error: 'Not connected to Kothar' })
  waiting.clear()
}
