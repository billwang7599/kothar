// The Pinned section of the Context tab (an ExtensionPanel with placement 'context'), right after AGENTS.md: each line
// with who pinned it and a link to its message, and for the picked one Edit, Unpin and Move to instructions.
import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import {
  agentLines,
  cleanLine,
  dismiss,
  isUserPin,
  messageEntries,
  messagePin,
  PINNED_MAX_CHARS,
  pinnedChars,
  readLines,
  writeLines,
  type PinnedLine,
} from './pinned.ts'

export type PinnedPanelDeps = {
  // Whether Pinned is on for the chat, and whether that's the chat's own choice or inherited.
  isOn(context: ExtensionContext, chat: ChatDetail): boolean
  setOn(context: ExtensionContext, chat: ChatDetail, on: boolean): void
  // A worker's lead's lines, which it gets too.
  parentLines(context: ExtensionContext, chat: ChatDetail): PinnedLine[]
  // The chat's storage, with lists from before Pinned moved in.
  storage(context: ExtensionContext, chat: ChatDetail): ReturnType<ExtensionContext['host']['chatStorage']>
  changed(chatId: string): void
}

// A pinned message's first line that has text, with … when more follows.
export function firstLine(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  return lines.length > 1 ? `${lines[0]} …` : (lines[0] ?? '')
}

type State = { picked?: number; editing?: boolean; error?: string }

export function createPinnedSection(deps: PinnedPanelDeps) {
  const states = new Map<string, State>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = {}))
    return state
  }

  const render = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const storage = deps.storage(context, chat)
    const lines = readLines(storage)
    const on = deps.isOn(context, chat)
    const state = stateOf(chat.id)
    if (state.picked !== undefined && state.picked >= lines.length) Object.assign(state, { picked: undefined, editing: false })
    const parent = chat.worker ? deps.parentLines(context, chat) : []
    const items: ExtensionListItem[] = lines.map((line, i) => {
      const source = isUserPin(line) ? line.from[0] : line.from.at(-1)
      const user = isUserPin(line)
      return {
        key: `l${i}`,
        // A pinned message can be long: its first line, cut to the row, with its number to open it whole. A rule is short
        // and wraps.
        label: user ? firstLine(line.text) : line.text,
        wrap: !user,
        badges: [user ? { text: 'You', hint: 'You pinned this message' } : { text: 'Agent', tone: 'muted', hint: 'The agent pinned this rule' }],
        selected: state.picked === i,
        action: { name: 'pinned-pick', value: state.picked === i ? null : i },
        ...(source !== undefined && {
          button: {
            label: `#${source}`,
            action: { name: 'pinned-go', value: source },
            hint: user ? 'Show the whole message in the chat' : 'Go to the message it came from',
          },
        }),
      }
    })
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const space = chat.worker ? "this space's" : "this chat's"
    const over = pinnedChars(agentLines(lines)) > PINNED_MAX_CHARS
    return {
      type: 'section',
      title: 'Pinned',
      hint:
        'What every session of this chat gets, right after your AGENTS.md, so it lasts after old messages are ' +
        'summarized: messages you pin (the pin beside a message’s Copy), and rules the agent pins itself, such as ' +
        '"always run the tests". A long message is cut short here; its number opens it whole.',
      // A count only when there's something to count: an empty list says so in words below.
      badges: !on ? [{ text: 'Off', tone: 'muted' }] : lines.length ? [{ text: `${lines.length}`, hint: 'Pinned' }] : [],
      buttons: [
        {
          type: 'button',
          label: on ? 'Turn off' : 'Turn on',
          variant: 'ghost',
          action: { name: 'pinned-switch', value: !on },
          hint: on ? 'Stop sending Pinned to this chat’s sessions, and stop pinning new rules.' : 'Send Pinned to this chat’s sessions again.',
        },
      ],
      open: true,
      children: [
        ...(parent.length
          ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: `Also gets ${parent.length} pinned from its lead’s chat.` }]
          : []),
        lines.length
          ? { type: 'list', label: 'Pinned', items }
          : { type: 'text', small: true, tone: 'muted', text: 'Nothing pinned. Pin a message, or give a rule like “always run the tests”.' },
        ...(over ? [{ type: 'text' as const, small: true, tone: 'warning' as const, text: 'Over the size limit: folding the agent’s similar rules together.' }] : []),
        ...(picked && state.editing
          ? [
              {
                type: 'form' as const,
                key: `pinned-edit-${state.picked}-${picked.text}`,
                fields: [{ name: 'text', label: isUserPin(picked) ? 'Pinned message' : 'Rule', value: picked.text, rows: isUserPin(picked) ? 4 : 2 }],
                submit: { label: 'Save', action: 'pinned-save' },
                cancel: { label: 'Cancel', action: { name: 'pinned-cancel' } },
                ...(state.error && { error: state.error }),
              },
            ]
          : []),
        ...(picked && !state.editing
          ? [
              {
                type: 'row' as const,
                children: [
                  { type: 'button' as const, label: 'Edit', action: { name: 'pinned-edit' } },
                  {
                    type: 'button' as const,
                    label: 'Unpin',
                    action: { name: 'pinned-delete' },
                    hint: isUserPin(picked) ? 'Sessions stop getting this message.' : 'Sessions stop getting it, and the agent won’t pin it again.',
                  },
                  {
                    type: 'menu' as const,
                    label: 'Move to instructions',
                    items: [
                      {
                        label: `Move to ${space} AGENTS.md`,
                        action: { name: 'pinned-move', value: 'chat' },
                        disabled: !chat.keepsContext,
                        ...(!chat.keepsContext && { hint: `${chat.name} keeps no AGENTS.md of its own` }),
                      },
                      { label: 'Move to the global AGENTS.md', action: { name: 'pinned-move', value: 'global' } },
                    ],
                  },
                ],
              },
            ]
          : []),
      ],
    }
  }

  // Handles the section's actions; false for anyone else's.
  const onAction = (action: ExtensionAction, chat: ChatDetail, context: ExtensionContext): boolean => {
    if (!action.name.startsWith('pinned-')) return false
    const host = context.host
    const storage = deps.storage(context, chat)
    const state = stateOf(chat.id)
    const lines = readLines(storage)
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const save = (next: PinnedLine[]) => {
      writeLines(storage, next)
      deps.changed(chat.id)
    }
    switch (action.name) {
      case 'pinned-pick':
        Object.assign(state, { picked: typeof action.value === 'number' ? action.value : undefined, editing: false, error: undefined })
        break
      case 'pinned-go': {
        const id = Number(action.value)
        const entry = messageEntries(host.read(chat.id))[id]
        if (entry !== undefined) host.openChat(chat.id, { entry })
        break
      }
      case 'pinned-switch':
        deps.setOn(context, chat, action.value === true)
        break
      case 'pinned-edit':
        Object.assign(state, { editing: true, error: undefined })
        break
      case 'pinned-cancel':
        Object.assign(state, { editing: false, error: undefined })
        break
      case 'pinned-save': {
        if (!picked) break
        const value = (action.value as { text?: unknown } | null)?.text
        // A pinned message stays the user's, and may be longer than a rule; a secret in it is taken out, not refused.
        const line = isUserPin(picked)
          ? typeof value === 'string' && picked.from[0] !== undefined
            ? messagePin(value, picked.from[0])
            : undefined
          : cleanLine(value, picked.from, Number.MAX_SAFE_INTEGER)
        if (!line) throw new Error('Write the text, without secrets (keys, tokens or passwords).')
        // The old wording goes on the deleted list, so the background pass doesn't bring it back.
        if (!isUserPin(picked) && line.text !== picked.text) dismiss(storage, picked.text)
        save(lines.map((l, i) => (i === state.picked ? line : l)))
        Object.assign(state, { editing: false, error: undefined })
        break
      }
      case 'pinned-delete':
        if (!picked) break
        if (!isUserPin(picked)) dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
      case 'pinned-move':
        if (!picked) break
        host.addInstruction(picked.text, action.value === 'chat' ? chat.id : undefined)
        // It's the user's now: out of Pinned, and not noted again.
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
    }
    return true
  }

  return { render, onAction, forget: (chatId: string) => states.delete(chatId) }
}
