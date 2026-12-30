// Why a community extension can't be swapped for its new version right now, in words that finish "Updates when …".
// Whole turns and other chats don't count: only what this extension itself is in the middle of.
import type { Extension, ExtensionContext } from '@kothar/extension-api'
import { workOf } from './extension-copy.ts'

export type BusyDeps = {
  contextOf: (extension: Extension) => ExtensionContext
  chatName: (chatId: string) => string | undefined
  /** The chats whose turn it holds with host.wait, by name. */
  heldBy: (extensionId: string) => string[]
  /** Whether a window has one of its popups open. */
  popupOpen: (extensionId: string) => boolean
  /** Whether a window holds text typed into its views and not sent yet. */
  unsentIn: (extensionId: string) => boolean
}

const GENERIC = 'it finishes what it’s doing'
const REASON_CHARS = 100

export function openBusy({ contextOf, chatName, heldBy, popupOpen, unsentIn }: BusyDeps) {
  // Its own word (Extension.busy): anything but text, or a throw, still means it isn't sure it may stop.
  const ownReason = (extension: Extension): string | undefined => {
    try {
      const said: unknown = extension.busy?.(contextOf(extension))
      if (said === undefined || said === null || said === false || said === '') return undefined
      return (typeof said === 'string' && said.replace(/\s+/g, ' ').trim().replace(/\.$/, '').slice(0, REASON_CHARS)) || GENERIC
    } catch {
      return GENERIC
    }
  }
  return (extension: Extension): string | undefined => {
    const work = workOf(extension)
    const has = (kind: (typeof work)[number]['kind']) => work.find((one) => one.kind === kind)
    const asks = has('answer')
    if (asks) {
      const name = asks.chatId && chatName(asks.chatId)
      return name ? `you answer it in ${name}` : 'you answer it'
    }
    const [held] = heldBy(extension.id)
    if (held !== undefined) return `${held} stops waiting for it`
    if (has('download')) return 'its download finishes'
    if (has('upgrade')) return 'it finishes updating your data'
    if (has('tool')) return 'an agent finishes using it'
    if (unsentIn(extension.id)) return 'you finish typing in it'
    if (popupOpen(extension.id)) return 'you close it'
    return ownReason(extension) ?? (work.length ? GENERIC : undefined)
  }
}
