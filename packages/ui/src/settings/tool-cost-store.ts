// The core's tool cost answers (toolCost), kept outside the app's state: main.tsx hands them on at launch, and only
// the pages showing them (tool-cost.tsx, loaded with Settings) read them.
import type { CoreMessage, ToolCost } from '@kothar/core/shared'

// The latest space's (asked without a chat), and each chat's asked by id, such as Settings → Tools and context's picked space.
let latest: ToolCost | undefined
const byChat = new Map<string, ToolCost>()
const listeners = new Set<() => void>()
export const subscribeToolCost = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps the core's latest count. */
export function receiveToolCost(message: Extract<CoreMessage, { type: 'toolCost' }>) {
  if (message.for === undefined) latest = message.cost
  else byChat.set(message.for, message.cost)
  listeners.forEach((listener) => listener())
}

/** The latest count for chatId, or the latest space's without one. */
export const toolCostOf = (chatId?: string) => (chatId === undefined ? latest : byChat.get(chatId))
