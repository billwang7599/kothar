// Pinned: messages the user pins (the pin beside a message's Copy), kept in front of every session of the chat, so a
// message from long ago isn't lost when memory summarizes it. One row of the Context tab, with a switch, unfolds to
// list them by number; a subagent gets its lead's too. Built only on the public extension API: the pins reach sessions
// through contextInstructions, right after the chat's own AGENTS.md.
import type { ChatDetail, ChatSummary, Extension, ExtensionContext, ExtensionHost, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import {
  findPin,
  lineText,
  linesText,
  messageEntries,
  messagePin,
  migratePins,
  pinnedBlock,
  readPins,
  readState,
  remapPins,
  togglePin,
  writePins,
  writeState,
  type PinLine,
} from './store.ts'

export const PINNED_PANEL_ID = 'pinned'

type Chat = Pick<ChatSummary, 'id' | 'worker' | 'parentId'>

// Chats whose pins.json (from the Pins extension) was moved in, by host (one per Kothar).
const migrated = new WeakMap<ExtensionHost, Set<string>>()

/** The chat's storage, with its old pins.json moved into pinned.md the first time it's asked for. */
const storageOf = (host: ExtensionHost, chatId: string) => {
  const storage = host.chatStorage(chatId)
  let done = migrated.get(host)
  if (!done) migrated.set(host, (done = new Set()))
  if (!done.has(chatId)) {
    migratePins(storage, (entry) => {
      const message = host.message(chatId, entry)
      if (!message) return undefined
      const id = messageEntries(host.read(chatId)).indexOf(entry)
      return id < 0 ? undefined : messagePin(message.text, id)
    })
    done.add(chatId)
  }
  return storage
}

const pinsOf = (host: ExtensionHost, chatId: string): PinLine[] => {
  try {
    return readPins(storageOf(host, chatId))
  } catch {
    return []
  }
}

// The chat's own switch, else its lead's (a subagent), else on.
const pinnedOn = (host: ExtensionHost, chat: Chat): boolean => {
  let own: boolean | undefined
  try {
    own = readState(storageOf(host, chat.id)).on
  } catch {
    return false
  }
  if (typeof own === 'boolean') return own
  if (chat.worker && chat.parentId !== undefined) {
    const parent = host.chat(chat.parentId)
    if (parent) return pinnedOn(host, parent)
  }
  return true
}

const parentOf = (host: ExtensionHost, chat: Chat) => (chat.worker && chat.parentId !== undefined ? host.chat(chat.parentId) : undefined)

// What a chat's sessions get: its lead's pins (a subagent) and its own; undefined while Pinned is off for it.
const partsOf = (host: ExtensionHost, chat: Chat) => {
  if (!pinnedOn(host, chat)) return undefined
  const parent = parentOf(host, chat)
  return [...(parent && pinnedOn(host, parent) ? [{ pins: pinsOf(host, parent.id), parent: true }] : []), { pins: pinsOf(host, chat.id) }]
}

// A pinned message's first line that has text, with … when more follows: its number's hover hint.
export function firstLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  return lines.length > 1 ? `${lines[0]} …` : (lines[0] ?? '')
}

const redraw = (host: ExtensionHost, chatId?: string) => {
  if (typeof host.refresh === 'function') host.refresh(chatId)
}

const small = (text: string): ExtensionView => ({ type: 'text', small: true, tone: 'muted', text })
// What Pinned is, on screen at the top of its section rather than on hover.
export const NOTHING_PINNED = 'Nothing pinned'
export const HOW_TO_PIN = 'Pin a message with the pin beside its Copy.'
export const PINNED_ABOUT = 'Every session of this chat gets them, so they outlast summaries. Click a number to read it.'

function render(chat: ChatDetail, context: ExtensionContext): ExtensionView {
  const host = context.host
  const count = (text: string) => (typeof host.estimateTokens === 'function' ? host.estimateTokens(text) : undefined)
  const on = pinnedOn(host, chat)
  const pins = pinsOf(host, chat.id)
  const parent = parentOf(host, chat)
  const fromParent = parent ? pinsOf(host, parent.id) : []
  // What every session gets, as sent (its heading, and a subagent's lead's pins too), so the row adds up with the rest.
  const parts = partsOf(host, chat)
  const sent = parts && pinnedBlock(parts)
  const tokens = sent ? count(sent) : undefined
  const list: ExtensionView = {
    type: 'list',
    label: 'Pinned messages',
    items: pins.map(
      (line): ExtensionListItem => ({
        key: `m${line.from[0]}`,
        label: `#${line.from[0]}`,
        ...(count(lineText(line)) && { detail: count(lineText(line))!.label }),
        action: { name: 'pinned-go', value: line.from[0]! },
        hint: firstLine(line.text) || 'Open the message',
        button: { label: 'Unpin', action: { name: 'pinned-unpin', value: line.from[0]! }, hint: 'Sessions stop getting it' },
      }),
    ),
  }
  // Nothing pinned, here or from its lead: just the name and a quiet "Nothing pinned", with no switch until there's
  // something to send. Unfolded, it says how to pin.
  if (!pins.length && !fromParent.length) {
    return {
      type: 'section',
      title: 'Pinned',
      badges: [{ text: NOTHING_PINNED, tone: 'muted' }],
      open: false,
      children: [small(PINNED_ABOUT), small(HOW_TO_PIN)],
    }
  }
  // One row in the Context tab: how many are pinned and what they add, with a switch. It starts folded; unfolded, its
  // list scrolls inside past LIST_HEIGHT, so a long one doesn't push the rest of the tab away.
  return {
    type: 'section',
    title: 'Pinned',
    badges: [
      { text: pins.length ? `${pins.length} ${pins.length === 1 ? 'message' : 'messages'}` : NOTHING_PINNED, tone: 'muted' },
      ...(tokens
        ? [{ text: tokens.label, tone: 'muted' as const, hint: 'Sent with every message, estimated' }]
        : []),
    ],
    buttons: [
      {
        type: 'button',
        label: 'Send Pinned to this chat’s sessions',
        switch: true,
        pressed: on,
        action: { name: 'pinned-switch', value: !on },
        hint: on ? 'Turn off to stop sending them' : 'Turn on to send them again',
      },
    ],
    open: false,
    children: [
      small(PINNED_ABOUT),
      ...(fromParent.length ? [small(`Also gets ${fromParent.length} from the chat that started it.`)] : []),
      ...(pins.length ? [{ type: 'stack' as const, maxHeight: LIST_HEIGHT, children: [list] }] : [small(HOW_TO_PIN)]),
    ],
  }
}

/** How tall Pinned's list gets before it scrolls inside (px). */
export const LIST_HEIGHT = 240

// The host, from onStart: a tool's offered has only its caller.
let started: ExtensionHost | undefined

const extension: Extension = {
  id: 'pinned',
  name: 'Pinned',
  summary: 'Pinned messages stay in every chat session',
  docs: 'https://kothar.sh/docs/memory/#pinned',
  description: 'Messages you pin, kept in front of every session of the chat, so they last after old messages are summarized.',
  enabledByDefault: true,
  onStart(context) {
    started = context.host
  },
  onStop() {
    started = undefined
  },
  // Right after the chat's own AGENTS.md, counted in the Context tab.
  contextInstructions({ chat }, context) {
    const parts = partsOf(context.host, chat)
    const text = parts && pinnedBlock(parts)
    return text ? [{ title: 'Pinned', text }] : undefined
  },
  tools: [
    {
      name: 'unpin',
      description: 'Unpin a message from Pinned when the user asks you to. message: its number (#12 or 12) or its words.',
      inputSchema: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] },
      offered: (caller) => !!started && pinnedOn(started, caller),
      run(input, { caller, host }) {
        const storage = storageOf(host, caller.id)
        const pins = readPins(storage)
        const index = findPin(pins, input.message)
        if (index < 0) throw new Error(`No pinned message matches "${String(input.message)}"`)
        writePins(
          storage,
          pins.filter((_, i) => i !== index),
        )
        redraw(host, caller.id)
        return `Unpinned #${pins[index]!.from[0]}: ${pins[index]!.text}`
      },
    },
  ],
  // One row of the Context tab, after its folders and files, with a switch for whether sessions get it.
  panels: [
    {
      id: PINNED_PANEL_ID,
      title: 'Pinned',
      placement: 'context',
      render,
      onAction(action, chat, context) {
        const host = context.host
        const storage = storageOf(host, chat.id)
        switch (action.name) {
          case 'pinned-go': {
            const entry = messageEntries(host.read(chat.id))[Number(action.value)]
            if (entry !== undefined) host.openChat(chat.id, { entry })
            break
          }
          case 'pinned-unpin': {
            const pins = readPins(storage)
            const next = pins.filter((line) => line.from[0] !== Number(action.value))
            if (next.length !== pins.length) writePins(storage, next)
            break
          }
          case 'pinned-switch':
            writeState(storage, { ...readState(storage), on: action.value === true })
            break
        }
        redraw(host)
      },
    },
  ],
  // The user pins a message, theirs or the agent's: every session gets it.
  messageActions: [
    {
      id: 'pin',
      label: 'Pin',
      activeLabel: 'Unpin',
      icon: 'pin',
      hint: 'Every session of this chat gets it',
      activeHint: 'Unpin from Context → Pinned',
      shown: (chat, context) => pinnedOn(context.host, chat),
      marked(chat, context) {
        const at = messageEntries(context.host.read(chat.id))
        return pinsOf(context.host, chat.id).flatMap((line) => (at[line.from[0]!] !== undefined ? [at[line.from[0]!]!] : []))
      },
      run(message, chat, context) {
        const host = context.host
        const storage = storageOf(host, chat.id)
        const id = messageEntries(host.read(chat.id)).indexOf(message.entry)
        if (id < 0) throw new Error("This message can't be pinned")
        writePins(storage, togglePin(readPins(storage), id, message.text))
        redraw(host, chat.id)
      },
    },
  ],
  // Messages were deleted: each pin follows its message to its new id, and a pin of a deleted message goes.
  onMessagesRemoved({ chat, entries }, context) {
    const host = context.host
    const storage = storageOf(host, chat.id)
    const pins = readPins(storage)
    const kept = remapPins(pins, messageEntries(host.read(chat.id)), entries)
    if (linesText(kept) !== linesText(pins)) writePins(storage, kept)
  },
}

export default extension
