// The Learned section of the Memory tab: each line with its source message, and for the picked one Edit, Move to
// instructions and Delete. The Context panel would be its natural home, but the public extension API can't add an item
// there (docs/findings.md), so it lives here for now.
import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import { cleanLine, dismiss, LEARNED_MAX_CHARS, learnedChars, messageEntries, readLines, writeLines, type LearnedLine } from './learned.ts'

export type LearnedPanelDeps = {
  // Whether Learned is on for the chat, and whether that's the chat's own choice or inherited.
  isOn(context: ExtensionContext, chat: ChatDetail): boolean
  setOn(context: ExtensionContext, chat: ChatDetail, on: boolean): void
  // A worker's lead's lines, which it gets too.
  parentLines(context: ExtensionContext, chat: ChatDetail): LearnedLine[]
  changed(chatId: string): void
}

type State = { picked?: number; editing?: boolean; error?: string }

export function createLearnedSection(deps: LearnedPanelDeps) {
  const states = new Map<string, State>()
  const stateOf = (chatId: string) => {
    let state = states.get(chatId)
    if (!state) states.set(chatId, (state = {}))
    return state
  }

  const render = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const storage = context.host.chatStorage(chat.id)
    const lines = readLines(storage)
    const on = deps.isOn(context, chat)
    const state = stateOf(chat.id)
    if (state.picked !== undefined && state.picked >= lines.length) Object.assign(state, { picked: undefined, editing: false })
    const parent = chat.worker ? deps.parentLines(context, chat) : []
    const items: ExtensionListItem[] = lines.map((line, i) => {
      const source = line.from.at(-1)
      return {
        key: `l${i}`,
        label: line.text,
        wrap: true,
        selected: state.picked === i,
        action: { name: 'learned-pick', value: state.picked === i ? null : i },
        ...(source !== undefined && {
          button: { label: `#${source}`, action: { name: 'learned-go', value: source }, hint: 'Go to the message it came from' },
        }),
      }
    })
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const space = chat.worker ? "this space's" : "this chat's"
    const over = learnedChars(lines) > LEARNED_MAX_CHARS
    return {
      type: 'section',
      title: 'Learned',
      hint:
        'Rules and facts the agent noted from this chat, such as "always run the tests". Every session gets them, right ' +
        'after your AGENTS.md, so they last after old messages are summarized. The agent pins them itself, and Kothar ' +
        'notices them in your messages after each turn.',
      badges: on ? [{ text: `${lines.length}`, hint: 'Lines' }] : [{ text: 'Off', tone: 'muted' }],
      buttons: [
        {
          type: 'button',
          label: on ? 'Turn off' : 'Turn on',
          variant: 'ghost',
          action: { name: 'learned-switch', value: !on },
          hint: on ? 'Stop sending Learned to this chat’s sessions, and stop noting new lines.' : 'Send Learned to this chat’s sessions again.',
        },
      ],
      open: true,
      children: [
        ...(parent.length
          ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: `Also gets ${parent.length} ${parent.length === 1 ? 'line' : 'lines'} from its lead’s chat.` }]
          : []),
        lines.length
          ? { type: 'list', label: 'Learned', items }
          : { type: 'text', small: true, tone: 'muted', text: 'Nothing yet. Rules you give, like “always run the tests”, show here.' },
        ...(over ? [{ type: 'text' as const, small: true, tone: 'warning' as const, text: 'Over the size limit: folding similar lines together.' }] : []),
        ...(picked && state.editing
          ? [
              {
                type: 'form' as const,
                key: `learned-edit-${state.picked}-${picked.text}`,
                fields: [{ name: 'text', label: 'Line', value: picked.text, rows: 2 }],
                submit: { label: 'Save', action: 'learned-save' },
                cancel: { label: 'Cancel', action: { name: 'learned-cancel' } },
                ...(state.error && { error: state.error }),
              },
            ]
          : []),
        ...(picked && !state.editing
          ? [
              {
                type: 'row' as const,
                children: [
                  { type: 'button' as const, label: 'Edit', action: { name: 'learned-edit' } },
                  { type: 'button' as const, label: 'Delete', action: { name: 'learned-delete' }, hint: 'Kothar won’t note it again.' },
                  {
                    type: 'menu' as const,
                    label: 'Move to instructions',
                    items: [
                      {
                        label: `Move to ${space} AGENTS.md`,
                        action: { name: 'learned-move', value: 'chat' },
                        disabled: !chat.keepsContext,
                        ...(!chat.keepsContext && { hint: `${chat.name} keeps no AGENTS.md of its own` }),
                      },
                      { label: 'Move to the global AGENTS.md', action: { name: 'learned-move', value: 'global' } },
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
    if (!action.name.startsWith('learned-')) return false
    const host = context.host
    const storage = host.chatStorage(chat.id)
    const state = stateOf(chat.id)
    const lines = readLines(storage)
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const save = (next: LearnedLine[]) => {
      writeLines(storage, next)
      deps.changed(chat.id)
    }
    switch (action.name) {
      case 'learned-pick':
        Object.assign(state, { picked: typeof action.value === 'number' ? action.value : undefined, editing: false, error: undefined })
        break
      case 'learned-go': {
        const id = Number(action.value)
        const entry = messageEntries(host.read(chat.id))[id]
        if (entry !== undefined) host.openChat(chat.id, { entry })
        break
      }
      case 'learned-switch':
        deps.setOn(context, chat, action.value === true)
        break
      case 'learned-edit':
        Object.assign(state, { editing: true, error: undefined })
        break
      case 'learned-cancel':
        Object.assign(state, { editing: false, error: undefined })
        break
      case 'learned-save': {
        if (!picked) break
        const value = (action.value as { text?: unknown } | null)?.text
        const line = cleanLine(value, picked.from, Number.MAX_SAFE_INTEGER)
        if (!line) throw new Error('Write the line, without secrets (keys, tokens or passwords).')
        // The old wording goes on the deleted list, so the background pass doesn't bring it back.
        if (line.text !== picked.text) dismiss(storage, picked.text)
        save(lines.map((l, i) => (i === state.picked ? line : l)))
        Object.assign(state, { editing: false, error: undefined })
        break
      }
      case 'learned-delete':
        if (!picked) break
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
      case 'learned-move':
        if (!picked) break
        host.addInstruction(picked.text, action.value === 'chat' ? chat.id : undefined)
        // It's the user's now: out of Learned, and not noted again.
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
    }
    return true
  }

  return { render, onAction, forget: (chatId: string) => states.delete(chatId) }
}
