// Extensions' modes in a chat's composer (Extension.composerToggles): what the UI gets of one, and each chat's state,
// kept in its chat.json by extension id, then toggle id.
// A mode is one-shot and one at a time: picking one turns any other off (across extensions), and the user's next
// message takes it: the composer goes back to no mode, and the mode stays on (host.toggled) for the turn that message
// starts, then ends with it (Chat.modes). It never goes into a running turn that didn't start in the mode
// (turn-queue.ts takesIn). They're saved with the chat (ChatInfo.turnModes) for what carries that message on: Reconnect,
// Try again, its subagents' reports. Its log entry keeps them too, for Edit. Modes are told apart by extension id and
// toggle id together, so two extensions may use the same toggle id.
import type { Extension, ExtensionComposerToggle } from '@kothar/extension-api'
import { iconRef } from './icons.ts'
import type { ChatInfo, ComposerToggleInfo } from './shared.ts'

/** The extension's toggle by id, or a throw. */
export function toggleOf(extension: Extension, id: unknown): ExtensionComposerToggle {
  const toggle = extension.composerToggles?.find((t) => t.id === id)
  if (!toggle) throw new Error(`${extension.name} has no composer toggle "${id}"`)
  return toggle
}

/** Whether the toggle is on in the chat: as the chat saved it, else its default. */
export function isToggled(info: Pick<ChatInfo, 'toggles'>, extension: Extension, toggle: ExtensionComposerToggle): boolean {
  const saved = info.toggles?.[extension.id]?.[toggle.id]
  return typeof saved === 'boolean' ? saved : toggle.default === true
}

/** A mode's key, unique across extensions. */
export const modeKey = (extension: string, toggle: string) => `${extension}\n${toggle}`

/**
 * Whether the toggle is on for the extension's hooks: picked for the next message, or sent with the running turn. As a
 * turn starts on the user's own messages, only the latter counts.
 */
export function isLive(chat: { info: Pick<ChatInfo, 'toggles'>; modes?: ReadonlySet<string>; startingOwn?: boolean }, extension: Extension, toggle: ExtensionComposerToggle) {
  return (!chat.startingOwn && isToggled(chat.info, extension, toggle)) || chat.modes?.has(modeKey(extension.id, toggle.id)) === true
}

/** Whether the chat's latest message was sent with the toggle and still has it, its turn over or not. */
export const keepsMode = (info: Pick<ChatInfo, 'turnModes'>, extension: Extension, toggle: ExtensionComposerToggle) =>
  info.turnModes?.includes(modeKey(extension.id, toggle.id)) === true

/** The modes picked in the chat for its next message, from these extensions. */
export function pickedModes(info: Pick<ChatInfo, 'toggles'>, extensions: readonly Extension[]) {
  return extensions.flatMap((extension) =>
    (extension.composerToggles ?? []).filter((toggle) => isToggled(info, extension, toggle)).map((toggle) => ({ extension, toggle })),
  )
}

/**
 * The modes a message came with (chat.send's modes), checked. One no extension has on any more throws rather than being
 * dropped: without its mode (Plan first), the message would run and could edit.
 */
export function sentModes(modes: unknown, extensions: readonly Extension[]): string[] {
  if (!Array.isArray(modes)) throw new Error('The modes of a message must be a list')
  const on = new Set(extensions.flatMap((extension) => (extension.composerToggles ?? []).map((toggle) => modeKey(extension.id, toggle.id))))
  if (!modes.every((mode) => on.has(mode))) {
    throw new Error('Not sent: the mode picked for this message is off now. Turn it on again, or send without it')
  }
  return [...new Set<string>(modes)]
}

/**
 * The chat's toggles with this one set, and, when it's turned on, every other mode picked (of any of `extensions`)
 * turned off, as only one is picked at a time. others: the modes it turned off. No `extensions`: it joins what's on.
 */
export function withOnly(
  info: Pick<ChatInfo, 'toggles'>,
  extensions: readonly Extension[],
  extension: Extension,
  toggle: ExtensionComposerToggle,
  on: boolean,
) {
  const others = on ? pickedModes(info, extensions).filter((m) => m.extension.id !== extension.id || m.toggle.id !== toggle.id) : []
  let toggles = info.toggles
  for (const other of others) toggles = withToggle({ toggles }, other.extension, other.toggle, false)
  return { toggles: withToggle({ toggles }, extension, toggle, on), others }
}

/** The chat's toggles with this one set. */
export function withToggle(info: Pick<ChatInfo, 'toggles'>, extension: Extension, toggle: ExtensionComposerToggle, on: boolean) {
  return { ...info.toggles, [extension.id]: { ...info.toggles?.[extension.id], [toggle.id]: on } }
}

/**
 * What the UI gets of one toggle: its labels and icon checked, and whether it's on in the chat. Its icon is any of
 * Kothar's or one of the extension's own (given the extension rather than its id).
 */
export function toggleInfo(extension: string | Pick<Extension, 'id' | 'icons'>, toggle: ExtensionComposerToggle, on: boolean): ComposerToggleInfo {
  const owner = typeof extension === 'string' ? { id: extension } : extension
  const { id, label, hint, activeHint, command } = toggle
  if (typeof id !== 'string' || !id || typeof label !== 'string' || !label) throw new Error('A composer toggle needs an id and a label')
  const icon = iconRef(owner, toggle.icon)
  if (toggle.icon !== undefined && !icon) throw new Error(`A composer toggle's icon "${toggle.icon}" is neither Kothar's nor one of the extension's own`)
  if (command !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(command)) throw new Error(`A composer toggle's command "${command}" must be lowercase letters, digits and dashes`)
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  return {
    extension: owner.id,
    id,
    label,
    on,
    ...(icon && { icon }),
    ...(text(hint) && { hint: text(hint) }),
    ...(text(activeHint) && { activeHint: text(activeHint) }),
    ...(command && { command }),
  }
}
