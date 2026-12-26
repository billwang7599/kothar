// The host as Memory last saw it, and the few calls to it both services make.
import type { ExtensionContext, ExtensionHost, ExtensionValues, MemoryMessage } from '@kothar/extension-api'

/**
 * The host and settings from the latest call Kothar made to the extension. Background work reads the settings here, so a
 * change applies to its next call; whether a tool is offered is asked with no context at all.
 */
export type Latest = { host?: ExtensionHost; values: ExtensionValues; remember(context: ExtensionContext): ExtensionHost }

export function openLatest(): Latest {
  const latest: Latest = {
    values: {},
    remember(context) {
      latest.host = context.host
      latest.values = context.values
      return context.host
    },
  }
  return latest
}

/** A chat's messages, or undefined for one that was removed. */
export const messagesOf = (host: ExtensionHost, chatId: string): MemoryMessage[] | undefined => {
  try {
    return host.messages(chatId)
  } catch {
    return undefined
  }
}

// Draws the chat's status line (Context's ⋯ More menu) again (all chats without one); a host without refresh (a test's) skips it.
export const redraw = (host: ExtensionHost | undefined, chatId?: string) => {
  if (typeof host?.refresh === 'function') host.refresh(chatId)
}
