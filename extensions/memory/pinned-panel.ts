// The Pinned section of the Context tab (an ExtensionPanel with placement 'context'), right after AGENTS.md: the
// messages the user pinned as a row of their numbers, each opening its message, then the rules the agent pinned as text.
// Clicking a rule unfolds it in place, as the tab's own items do, with Edit, Unpin and Move to instructions under it.
import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import {
  agentLines,
  cleanLine,
  dismiss,
  isUserPin,
  lineText,
  messageEntries,
  PINNED_MAX_CHARS,
  pinnedChars,
  readLines,
  writeLines,
  type PinnedLine,
} from './pinned.ts'

export type PinnedPanelDeps = {
  // Whether Pinned is on for the chat, and whether that's the chat's own choice or inherited.
  isOn(context: ExtensionContext, chat: ChatDetail): boolean
  // Pinned as the chat's sessions get it (text), and whole, before long pinned messages are cut short; none while off.
  sent(context: ExtensionContext, chat: ChatDetail): { text: string; whole: string } | undefined
  setOn(context: ExtensionContext, chat: ChatDetail, on: boolean): void
  // A worker's lead's lines, which it gets too.
  parentLines(context: ExtensionContext, chat: ChatDetail): PinnedLine[]
  // The chat's storage, with lists from before Pinned moved in.
  storage(context: ExtensionContext, chat: ChatDetail): ReturnType<ExtensionContext['host']['chatStorage']>
  changed(chatId: string): void
}

// A pinned message's first line that has text, with … when more follows: its number's hover hint.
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
    // ≈tokens by Kothar's one estimate (host.estimateTokens), so they match Settings → Tools and context.
    const count = (text: string) => (typeof context.host.estimateTokens === 'function' ? context.host.estimateTokens(text) : undefined)
    const storage = deps.storage(context, chat)
    const lines = readLines(storage)
    const on = deps.isOn(context, chat)
    const state = stateOf(chat.id)
    // Only a rule can be picked: a message is opened, not edited here.
    const pickedLine = state.picked !== undefined ? lines[state.picked] : undefined
    if (state.picked !== undefined && (!pickedLine || isUserPin(pickedLine))) Object.assign(state, { picked: undefined, editing: false })
    const parent = chat.worker ? deps.parentLines(context, chat) : []
    const numbered = lines.map((line, i) => ({ line, i }))
    const messages = numbered.filter(({ line }) => isUserPin(line) && line.from[0] !== undefined)
    const rules = numbered.filter(({ line }) => !isUserPin(line))
    const ruleItem = ({ line, i }: { line: PinnedLine; i: number }): ExtensionListItem => {
      const source = line.from.at(-1)
      return {
        key: `l${i}`,
        label: line.text,
        wrap: true,
        ...(count(lineText(line)) && { detail: count(lineText(line))!.label }),
        selected: state.picked === i,
        action: { name: 'pinned-pick', value: state.picked === i ? null : i },
        hint: state.picked === i ? 'Fold it away' : 'Edit, unpin, or move it to your instructions',
        ...(source !== undefined && {
          button: { label: `#${source}`, action: { name: 'pinned-go', value: source }, hint: 'Go to the message it came from' },
        }),
      }
    }
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const sent = on ? deps.sent(context, chat) : undefined
    const sentCount = sent?.text ? count(sent.text) : undefined
    const wholeCount = sent && sent.whole !== sent.text ? count(sent.whole) : undefined
    const sizeBadge = sentCount
      ? [
          {
            text: `${sentCount.label} tokens per message`,
            tone: 'muted' as const,
            hint:
              (wholeCount ? `Cut short from ${wholeCount.label}: long pinned messages go as their first words, to open with zoom. ` : '') +
              'Sent with every message of this chat. An estimate: characters ÷ 4, as everywhere in Kothar.',
          },
        ]
      : []
    const space = chat.worker ? "this space's" : "this chat's"
    const over = pinnedChars(agentLines(lines)) > PINNED_MAX_CHARS
    // The picked rule's controls go right under it: the list is cut in two there, so they never land below a long list.
    const at = rules.findIndex(({ i }) => i === state.picked)
    const before = at < 0 ? rules : rules.slice(0, at + 1)
    const after = at < 0 ? [] : rules.slice(at + 1)
    const controls: ExtensionView[] = !picked
      ? []
      : state.editing
        ? [
            {
              type: 'form',
              key: `pinned-edit-${state.picked}-${picked.text}`,
              fields: [{ name: 'text', label: 'Rule', value: picked.text, rows: 2 }],
              submit: { label: 'Save', action: 'pinned-save' },
              cancel: { label: 'Cancel', action: { name: 'pinned-cancel' } },
              ...(state.error && { error: state.error }),
            },
          ]
        : [
            {
              type: 'row',
              children: [
                { type: 'button', label: 'Edit', action: { name: 'pinned-edit' } },
                {
                  type: 'button',
                  label: 'Unpin',
                  action: { name: 'pinned-delete' },
                  hint: 'Sessions stop getting it, and the agent won’t pin it again.',
                },
                {
                  type: 'menu',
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
    const messageRow: ExtensionView[] = messages.length
      ? [
          {
            type: 'row',
            children: [
              { type: 'text', text: 'Messages', small: true, tone: 'muted' },
              ...messages.map(({ line }): ExtensionView => ({
                type: 'button',
                label: `#${line.from[0]}`,
                variant: 'ghost',
                action: { name: 'pinned-go', value: line.from[0]! },
                hint: [firstLine(line.text) || 'Open the message', count(lineText(line))?.label].filter(Boolean).join(' · '),
              })),
            ],
          },
        ]
      : []
    return {
      type: 'section',
      title: 'Pinned',
      hint:
        'What every session of this chat gets, right after your AGENTS.md, so it lasts after old messages are ' +
        'summarized. Messages you pin (the pin beside a message’s Copy) show by number: click one to read it, and ' +
        'unpin it from the message. Rules the agent pins itself, such as "always run the tests", show as text: click ' +
        'one to edit, unpin or move it.',
      // A count only when there's something to count: an empty list says so in words below. Then what it adds to each
      // message, as sent: cut short when long pinned messages are, else whole.
      badges: !on ? [{ text: 'Off', tone: 'muted' }] : lines.length ? [{ text: `${lines.length}`, hint: 'Pinned' }, ...sizeBadge] : [],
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
          ? [{ type: 'text' as const, small: true, tone: 'muted' as const, text: `Also gets ${parent.length} pinned from the chat that started it.` }]
          : []),
        ...(lines.length
          ? []
          : [{ type: 'text' as const, small: true, tone: 'muted' as const, text: 'Nothing pinned. Pin a message, or give a rule like “always run the tests”.' }]),
        ...messageRow,
        ...(before.length ? [{ type: 'list' as const, label: 'Pinned rules', items: before.map(ruleItem) }] : []),
        ...controls,
        ...(after.length ? [{ type: 'list' as const, label: 'More pinned rules', items: after.map(ruleItem) }] : []),
        ...(over ? [{ type: 'text' as const, small: true, tone: 'warning' as const, text: 'Over the size limit: folding the agent’s similar rules together.' }] : []),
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
      case 'pinned-pick': {
        const i = typeof action.value === 'number' ? action.value : undefined
        const line = i !== undefined ? lines[i] : undefined
        Object.assign(state, { picked: line && !isUserPin(line) ? i : undefined, editing: false, error: undefined })
        break
      }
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
        if (!picked || isUserPin(picked)) break
        const line = cleanLine((action.value as { text?: unknown } | null)?.text, picked.from, Number.MAX_SAFE_INTEGER)
        if (!line) throw new Error('Write the text, without secrets (keys, tokens or passwords).')
        // The old wording goes on the deleted list, so the background pass doesn't bring it back.
        if (line.text !== picked.text) dismiss(storage, picked.text)
        save(lines.map((l, i) => (i === state.picked ? line : l)))
        Object.assign(state, { editing: false, error: undefined })
        break
      }
      case 'pinned-delete':
        if (!picked || isUserPin(picked)) break
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
      case 'pinned-move':
        if (!picked || isUserPin(picked)) break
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
