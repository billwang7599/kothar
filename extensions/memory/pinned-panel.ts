// Two sections from the one pinned.md. Pinned, in the Context tab's This chat group (an ExtensionPanel with placement
// 'context'): the messages the user pinned, one row each by number, opening its message, with Unpin, then one row for
// Learned that opens the Memory tab. Learned, in the Memory tab (panel.ts): what the agent noted itself (pin tool,
// Notice rules) as text; clicking one unfolds Forget, Edit and Move to… under it.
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
  pinnedText,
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
  // Shows the Memory tab, where Learned is, or the Context tab, where Pinned is (host.showPanel).
  showLearned(context: ExtensionContext, chat: ChatDetail): void
  showPinned(context: ExtensionContext, chat: ChatDetail): void
}

// The Memory tab's row for Pinned: what it adds, and where it is.
export const PINNED_ROW_HINT = 'Messages you pinned. Every session of this chat gets them. Open the Context tab to read or unpin one.'

// The Context tab's row for Learned: what it adds, and where it went.
export const LEARNED_ROW_HINT = 'Rules and facts the agent noted itself. Every session of this chat gets them. Open the Memory tab to forget, edit or move one.'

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

  // ≈tokens by Kothar's one estimate (host.estimateTokens), so they match Settings → Tools and context.
  const counter = (context: ExtensionContext) => (text: string) =>
    typeof context.host.estimateTokens === 'function' ? context.host.estimateTokens(text) : undefined
  // A section's header: how many, and what they add to every message.
  const badgesOf = (context: ExtensionContext, on: boolean, lines: PinnedLine[], what: string) => {
    if (!on) return [{ text: 'Off', tone: 'muted' as const }]
    if (!lines.length) return []
    const tokens = counter(context)(pinnedText(lines))
    return [
      { text: `${lines.length}`, hint: what },
      ...(tokens
        ? [{ text: tokens.label, tone: 'muted' as const, hint: 'Tokens sent with every message of this chat. An estimate: characters ÷ 4, as everywhere in Kothar.' }]
        : []),
    ]
  }
  const small = (text: string, tone: 'muted' | 'warning' = 'muted'): ExtensionView => ({ type: 'text', small: true, tone, text })

  // Pinned: only what the user pinned, each message by its number, with Unpin; then Learned's one row, which opens the
  // Memory tab, so This chat's total still adds up from what it lists.
  const renderPinned = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const count = counter(context)
    const lines = readLines(deps.storage(context, chat))
    const on = deps.isOn(context, chat)
    const parent = chat.worker ? deps.parentLines(context, chat) : []
    const pins = lines.map((line, i) => ({ line, i })).filter(({ line }) => isUserPin(line) && line.from[0] !== undefined)
    const rules = agentLines(lines)
    const ruleTokens = rules.length ? count(pinnedText(rules)) : undefined
    const learned: ExtensionView = {
      type: 'list',
      label: 'Learned',
      items: [
        {
          key: 'learned',
          label: 'Learned →',
          detail: !on ? 'Off' : rules.length ? `${rules.length}${ruleTokens ? ` · ${ruleTokens.label}` : ''}` : 'None yet',
          hint: LEARNED_ROW_HINT,
          action: { name: 'pinned-open-learned' },
        },
      ],
    }
    return { type: 'stack', gap: 'tight', children: [pinnedView(context, on, parent, pins, count), learned] }
  }

  // The Memory tab's read-only line for Pinned: how many and what they add, opening the Context tab, where it's kept.
  const pinnedRow = (chat: ChatDetail, context: ExtensionContext): ExtensionListItem => {
    const count = counter(context)
    const on = deps.isOn(context, chat)
    const pins = readLines(deps.storage(context, chat)).filter((line) => isUserPin(line) && line.from[0] !== undefined)
    const tokens = pins.length ? count(pinnedText(pins)) : undefined
    return {
      key: 'pinned',
      label: 'Pinned →',
      detail: !on ? 'Off' : pins.length ? `${pins.length}${tokens ? ` · ${tokens.label}` : ''}` : 'None yet',
      hint: PINNED_ROW_HINT,
      action: { name: 'pinned-open-context' },
    }
  }

  const pinnedView = (
    context: ExtensionContext,
    on: boolean,
    parent: PinnedLine[],
    pins: { line: PinnedLine; i: number }[],
    count: ReturnType<typeof counter>,
  ): ExtensionView => {
    return {
      type: 'section',
      title: 'Pinned',
      hint:
        'Messages you pin (the pin beside a message’s Copy). Every session of this chat gets them, right after your ' +
        'instructions, so they last after old messages are summarized. Click a number to read its message.',
      badges: badgesOf(context, on, pins.map(({ line }) => line), 'Pinned'),
      buttons: [
        {
          type: 'button',
          label: on ? 'Turn off' : 'Turn on',
          variant: 'ghost',
          action: { name: 'pinned-switch', value: !on },
          hint: on ? 'Stop sending Pinned and Learned to this chat’s sessions, and stop noting new rules.' : 'Send Pinned and Learned to this chat’s sessions again.',
        },
      ],
      open: true,
      children: [
        ...(parent.length ? [small(`Also gets ${parent.length} from the chat that started it.`)] : []),
        ...(pins.length
          ? [
              {
                type: 'list' as const,
                label: 'Pinned messages',
                items: pins.map(({ line, i }): ExtensionListItem => ({
                  key: `m${i}`,
                  label: `#${line.from[0]}`,
                  ...(count(lineText(line)) && { detail: count(lineText(line))!.label }),
                  action: { name: 'pinned-go', value: line.from[0]! },
                  hint: firstLine(line.text) || 'Open the message',
                  button: { label: 'Unpin', action: { name: 'pinned-unpin', value: i }, hint: 'Sessions stop getting it' },
                })),
              },
            ]
          : [small('Nothing pinned. Pin a message with the pin beside its Copy.')]),
      ],
    }
  }

  // Learned: what the agent noted itself, as text; the picked one's Forget, Edit and Move to… go right under it.
  const renderLearned = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const count = counter(context)
    const lines = readLines(deps.storage(context, chat))
    const on = deps.isOn(context, chat)
    const state = stateOf(chat.id)
    // Only a Learned item can be picked: a message is opened, not edited here.
    const pickedLine = state.picked !== undefined ? lines[state.picked] : undefined
    if (state.picked !== undefined && (!pickedLine || isUserPin(pickedLine))) Object.assign(state, { picked: undefined, editing: false })
    const rules = lines.map((line, i) => ({ line, i })).filter(({ line }) => !isUserPin(line))
    // One meta line under the text: its ≈tokens and the message it came from. That message opens from the picked
    // row's controls, so the row is one target.
    const ruleItem = ({ line, i }: { line: PinnedLine; i: number }): ExtensionListItem => {
      const source = line.from.at(-1)
      const meta = [count(lineText(line))?.label, source !== undefined ? `#${source}` : undefined].filter(Boolean).join(' · ')
      return {
        key: `l${i}`,
        label: line.text,
        wrap: true,
        ...(meta && { detail: meta }),
        selected: state.picked === i,
        action: { name: 'pinned-pick', value: state.picked === i ? null : i },
        hint: state.picked === i ? 'Fold it away' : 'Forget, edit, or move it',
      }
    }
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const pickedSource = picked?.from.at(-1)
    const over = pinnedChars(agentLines(lines)) > PINNED_MAX_CHARS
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
                {
                  type: 'button',
                  label: 'Forget',
                  action: { name: 'pinned-delete' },
                  hint: 'Sessions stop getting it, and the agent won’t note it again.',
                },
                { type: 'button', label: 'Edit', action: { name: 'pinned-edit' } },
                {
                  type: 'menu',
                  label: 'Move to…',
                  items: [
                    { label: 'Move to About you', action: { name: 'pinned-move', value: 'global' }, hint: 'Every chat gets it, in your rules' },
                    {
                      label: 'Move to this space',
                      action: { name: 'pinned-move', value: 'chat' },
                      disabled: !chat.keepsContext,
                      ...(chat.keepsContext ? { hint: 'Into Space instructions' } : { hint: `${chat.name} keeps no instructions of its own` }),
                    },
                  ],
                },
                ...(pickedSource !== undefined
                  ? [{ type: 'button' as const, label: `#${pickedSource}`, variant: 'ghost' as const, action: { name: 'pinned-go', value: pickedSource }, hint: 'Go to the message it came from' }]
                  : []),
              ],
            },
          ]
    return {
      type: 'section',
      title: 'Learned',
      hint:
        'Rules and facts the agent noted itself, such as "always run the tests". Every session of this chat gets ' +
        'them, and the agent forgets its own once they’re out of date. Click one to forget, edit or move it.',
      badges: badgesOf(context, on, rules.map(({ line }) => line), 'Learned'),
      open: true,
      children: [
        ...(rules.length ? [] : [small('Nothing learned yet. Give a rule like “always run the tests”.')]),
        ...(before.length ? [{ type: 'list' as const, label: 'Learned', items: before.map(ruleItem) }] : []),
        ...controls,
        ...(after.length ? [{ type: 'list' as const, label: 'More learned', items: after.map(ruleItem) }] : []),
        ...(over ? [small('Over the size limit: folding the agent’s similar rules together.', 'warning')] : []),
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
      case 'pinned-unpin': {
        // A message the user pinned, unpinned from its row; the message's own pin unmarks too.
        const i = typeof action.value === 'number' ? action.value : -1
        const line = lines[i]
        if (!line || !isUserPin(line)) break
        save(lines.filter((_, j) => j !== i))
        if (state.picked !== undefined && state.picked > i) state.picked--
        break
      }
      case 'pinned-open-learned':
        deps.showLearned(context, chat)
        break
      case 'pinned-open-context':
        deps.showPinned(context, chat)
        break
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
        // It's the user's now: out of Learned, and not noted again.
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
    }
    return true
  }

  return { renderPinned, renderLearned, pinnedRow, onAction, forget: (chatId: string) => states.delete(chatId) }
}
