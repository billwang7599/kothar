// Learned, in the Memory tab (panel.ts): what the agent noted itself (learn tool, Notice rules) as text; clicking one
// unfolds Forget, Edit and Move to… under it.
import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import {
  agentLines,
  cleanLine,
  dismiss,
  isUserPin,
  lineText,
  messageEntries,
  LEARNED_MAX_CHARS,
  linesChars,
  linesText,
  readLines,
  readState,
  writeLines,
  writeState,
  type LearnedLine,
} from './learned.ts'
import { byCount, byDate, byName, orderOf, saveOrder, sortRows, sortView, type SortOption } from './list-sort.ts'

// What Learned is, on screen at the top of its section rather than on hover.
export const LEARNED_ABOUT = 'Rules the agent noted itself. Every session of this chat gets them.'

// How Learned is ordered (one choice for every chat, in the extension's storage): Newest by the message a rule came
// from (the flip gives Oldest), A–Z, or Most tokens. With Show token counts off there are no tokens to show, and it
// sorts by length, so the same choice (value 'tokens', kept as picked) reads Longest instead.
const SORT_LIST = 'learned'
const sortOptions = (counts: boolean): SortOption[] => [
  byDate('newest', 'Newest'),
  byName('az', 'A–Z'),
  counts
    ? { ...byCount('tokens', 'Most tokens'), asc: 'Fewest tokens first', desc: 'Most tokens first' }
    : { ...byCount('tokens', 'Longest'), asc: 'Shortest first', desc: 'Longest first' },
]
// The values are the same either way, so a saved order is checked against either list.
const SORT_OPTIONS = sortOptions(true)
// How tall Learned's list gets (px, about 8 one-line rules) before it scrolls inside.
export const LIST_MAX_HEIGHT = 240
const SORT_DEFAULT = { by: 'newest', direction: 'desc' as const }

export type LearnedPanelDeps = {
  // Whether Learned is on for the chat, and whether that's the chat's own choice or inherited.
  isOn(context: ExtensionContext, chat: ChatDetail): boolean
  setOn(context: ExtensionContext, chat: ChatDetail, on: boolean): void
  // A worker's lead's lines, which it gets too.
  parentLines(context: ExtensionContext, chat: ChatDetail): LearnedLine[]
  // The chat's storage, with Learned from before learned-items.md moved in.
  storage(context: ExtensionContext, chat: ChatDetail): ReturnType<ExtensionContext['host']['chatStorage']>
  changed(chatId: string): void
}

// The setting (Settings → Memory Tree) for whether Learned starts unfolded in a chat that hasn't folded it itself.
export const LEARNED_OPEN_KEY = 'learnedOpen'

type State = { picked?: number; editing?: boolean; error?: string }

export function createLearnedSection(deps: LearnedPanelDeps) {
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
  const badgesOf = (context: ExtensionContext, on: boolean, lines: LearnedLine[], what: string) => {
    // Off is said by the header's switch, not a badge.
    if (!on || !lines.length) return []
    const tokens = counter(context)(linesText(lines))
    return [
      { text: `${lines.length}`, hint: what },
      ...(tokens
        ? [{ text: tokens.label, tone: 'muted' as const, hint: 'Sent with every message, estimated' }]
        : []),
    ]
  }
  const small = (text: string, tone: 'muted' | 'warning' = 'muted'): ExtensionView => ({ type: 'text', small: true, tone, text })

  // Learned: what the agent noted itself, as text; the picked one's Forget, Edit and Move to… go right under it.
  const renderLearned = (chat: ChatDetail, context: ExtensionContext): ExtensionView => {
    const count = counter(context)
    // Show token counts on: the host gives an estimate for any text, and undefined for all while it's off.
    const counts = count('') !== undefined
    const lines = readLines(deps.storage(context, chat))
    const on = deps.isOn(context, chat)
    const state = stateOf(chat.id)
    // Only a Learned item can be picked: a message is opened, not edited here.
    const pickedLine = state.picked !== undefined ? lines[state.picked] : undefined
    if (state.picked !== undefined && (!pickedLine || isUserPin(pickedLine))) Object.assign(state, { picked: undefined, editing: false })
    const order = orderOf(context.host, SORT_LIST, SORT_OPTIONS, SORT_DEFAULT)
    type Rule = { line: LearnedLine; i: number }
    // Newest: the latest message a rule came from, then where it sits in the file; one from no message counts as oldest.
    const rules = sortRows(
      lines.map((line, i) => ({ line, i })).filter(({ line }) => !isUserPin(line)),
      order,
      {
        newest: ({ line, i }: Rule) => (line.from.length ? Math.max(...line.from) : -1) * 1e6 + i,
        az: ({ line }: Rule) => line.text,
        tokens: ({ line }: Rule) => count(lineText(line))?.tokens ?? lineText(line).length,
      },
    )
    // One meta line under the text: its ≈tokens and the message it came from. That message opens from the picked
    // row's controls, so the row is one target.
    const ruleItem = ({ line, i }: { line: LearnedLine; i: number }): ExtensionListItem => {
      const source = line.from.at(-1)
      const meta = [count(lineText(line))?.label, source !== undefined ? `#${source}` : undefined].filter(Boolean).join(' · ')
      return {
        key: `l${i}`,
        label: line.text,
        wrap: true,
        ...(meta && { detail: meta }),
        selected: state.picked === i,
        action: { name: 'learned-pick', value: state.picked === i ? null : i },
        hint: state.picked === i ? 'Fold it away' : 'Forget, edit, or move it',
      }
    }
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const pickedSource = picked?.from.at(-1)
    const over = linesChars(agentLines(lines)) > LEARNED_MAX_CHARS
    const at = rules.findIndex(({ i }) => i === state.picked)
    const before = at < 0 ? rules : rules.slice(0, at + 1)
    const after = at < 0 ? [] : rules.slice(at + 1)
    const controls: ExtensionView[] = !picked
      ? []
      : state.editing
        ? [
            {
              type: 'form',
              key: `learned-edit-${state.picked}-${picked.text}`,
              fields: [{ name: 'text', label: 'Rule', value: picked.text, rows: 2 }],
              submit: { label: 'Save', action: 'learned-save' },
              cancel: { label: 'Cancel', action: { name: 'learned-cancel' } },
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
                  action: { name: 'learned-delete' },
                  hint: 'The agent won’t note it again',
                },
                { type: 'button', label: 'Edit', action: { name: 'learned-edit' } },
                {
                  type: 'menu',
                  label: 'Move to…',
                  items: [
                    { label: 'Move to About you', action: { name: 'learned-move', value: 'global' }, hint: 'Every chat gets it, in your rules' },
                    {
                      label: 'Move to this space',
                      action: { name: 'learned-move', value: 'chat' },
                      disabled: !chat.keepsContext,
                      ...(chat.keepsContext ? { hint: 'Into Space instructions' } : { hint: `${chat.name} keeps no instructions of its own` }),
                    },
                  ],
                },
                ...(pickedSource !== undefined
                  ? [{ type: 'button' as const, label: `#${pickedSource}`, variant: 'ghost' as const, action: { name: 'learned-go', value: pickedSource }, hint: 'Go to the message it came from' }]
                  : []),
              ],
            },
          ]
    return {
      type: 'section',
      title: 'Learned',
      badges: badgesOf(context, on, rules.map(({ line }) => line), 'Learned'),
      buttons: [
        // The only thing that turns it on or off: clicking the header folds it.
        {
          type: 'button',
          label: 'Learned',
          switch: true,
          pressed: on,
          action: { name: 'learned-switch', value: !on },
          hint: on ? 'Turn off to stop sending and noting rules' : 'Turn on to send them again',
        },
      ],
      // Folded unless Settings → Show Learned open says otherwise; the user's own fold in this chat wins, and is kept.
      open: readState(deps.storage(context, chat)).open ?? context.values[LEARNED_OPEN_KEY] === true,
      fold: 'learned-fold',
      key: 'learned',
      children: [
        small(LEARNED_ABOUT),
        ...(rules.length ? [] : [small('Nothing learned yet. Give a rule like “always run the tests”.')]),
        ...(rules.length > 1 ? [sortView(sortOptions(counts), order, 'learned-sort')] : []),
        // The rules, with a picked one's controls under it, scroll inside past LIST_MAX_HEIGHT.
        ...(rules.length
          ? [
              {
                type: 'stack' as const,
                gap: 'tight' as const,
                maxHeight: LIST_MAX_HEIGHT,
                children: [
                  ...(before.length ? [{ type: 'list' as const, label: 'Learned', items: before.map(ruleItem) }] : []),
                  ...controls,
                  ...(after.length ? [{ type: 'list' as const, label: 'More learned', items: after.map(ruleItem) }] : []),
                ],
              },
            ]
          : []),
        ...(over ? [small('Over the size limit: folding the agent’s similar rules together.', 'warning')] : []),
      ],
    }
  }

  // Handles the section's actions; false for anyone else's.
  const onAction = (action: ExtensionAction, chat: ChatDetail, context: ExtensionContext): boolean => {
    if (!action.name.startsWith('learned-')) return false
    const host = context.host
    const storage = deps.storage(context, chat)
    const state = stateOf(chat.id)
    const lines = readLines(storage)
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const save = (next: LearnedLine[]) => {
      writeLines(storage, next)
      deps.changed(chat.id)
    }
    switch (action.name) {
      case 'learned-pick': {
        const i = typeof action.value === 'number' ? action.value : undefined
        const line = i !== undefined ? lines[i] : undefined
        Object.assign(state, { picked: line && !isUserPin(line) ? i : undefined, editing: false, error: undefined })
        break
      }
      case 'learned-go': {
        const id = Number(action.value)
        const entry = messageEntries(host.read(chat.id))[id]
        if (entry !== undefined) host.openChat(chat.id, { entry })
        break
      }
      case 'learned-sort':
        saveOrder(host, SORT_LIST, SORT_OPTIONS, action.value)
        break
      case 'learned-fold': {
        const open = (action.value as { open?: unknown } | null)?.open
        if (typeof open === 'boolean') writeState(storage, { ...readState(storage), open })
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
        if (!picked || isUserPin(picked)) break
        const line = cleanLine((action.value as { text?: unknown } | null)?.text, picked.from, Number.MAX_SAFE_INTEGER)
        if (!line) throw new Error('Write the text, without secrets (keys, tokens or passwords).')
        // The old wording goes on the deleted list, so the background pass doesn't bring it back.
        if (line.text !== picked.text) dismiss(storage, picked.text)
        save(lines.map((l, i) => (i === state.picked ? line : l)))
        Object.assign(state, { editing: false, error: undefined })
        break
      }
      case 'learned-delete':
        if (!picked || isUserPin(picked)) break
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== state.picked))
        state.picked = undefined
        break
      case 'learned-move':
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

  // Picks a line, as clicking it does, such as the one a card under a reply saved; undefined only clears the pick.
  const reveal = (chatId: string, index: number | undefined) => Object.assign(stateOf(chatId), { picked: index, editing: false, error: undefined })

  return { renderLearned, onAction, reveal, forget: (chatId: string) => states.delete(chatId) }
}
