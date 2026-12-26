import type { ChatSummary, ExtensionHost, ExtensionValues } from '@kothar/extension-api'
import { readObject, setAside } from './saved-json.ts'
import { fullCount, FULL_MESSAGES } from './tree.ts'

// Messages in full: how many of the latest messages every session gets word for word. A chat's own number (its
// Memory tab) is kept in FULL_FILE in its folder; without one, a worker takes its lead's, and any other chat the
// default in Settings.
export const FULL_FILE = 'full.json'
export const FULL_SETTING = 'fullMessages'
const ownFull = (host: ExtensionHost, chatId: string) => {
  try {
    return fullCount(readObject(host.chatStorage(chatId), FULL_FILE)?.full)
  } catch {
    return undefined
  }
}
export const defaultFull = (values: ExtensionValues) => fullCount(values[FULL_SETTING]) ?? FULL_MESSAGES
// The chat's number and where it comes from: its own, its lead's (a worker that has none), or the default.
export const fullOf = (
  host: ExtensionHost,
  values: ExtensionValues,
  chat: Pick<ChatSummary, 'id' | 'worker' | 'parentId'>,
): { value: number; from: 'own' | 'lead' | 'default' } => {
  const own = ownFull(host, chat.id)
  if (own !== undefined) return { value: own, from: 'own' }
  const parent = chat.worker && chat.parentId !== undefined ? host.chat(chat.parentId) : undefined
  if (parent) return { value: fullOf(host, values, parent).value, from: 'lead' }
  return { value: defaultFull(values), from: 'default' }
}
// Saves the chat's own number, or (undefined) drops it so the chat follows the default again.
export const setOwnFull = (host: ExtensionHost, chatId: string, value: number | undefined) => {
  const storage = host.chatStorage(chatId)
  const full = fullCount(value)
  setAside(storage, FULL_FILE)
  if (full === undefined) storage.remove(FULL_FILE)
  else storage.write(FULL_FILE, JSON.stringify({ full }) + '\n')
}
