// Learned, in the Memory tab (panel.ts): what the agent noted itself (learn tool, Notice rules) as text, grouped under
// its topics; clicking one unfolds Forget, Edit and Move to About you under it. A long list (or one partly unsorted)
// offers Tidy, whose result is shown to keep or discard before anything changes.
import type { ChatDetail, ExtensionAction, ExtensionContext, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import {
  cleanLine,
  dismiss,
  cleanTopic,
  GENERAL_TOPIC,
  isUserPin,
  lineText,
  matchTopic,
  messageEntries,
  linesText,
  normalized,
  parseLines,
  readLines,
  readState,
  topicsOf,
  writeLines,
  writeState,
  type LearnedLine,
} from './learned.ts'
import { tidyOffer, type TidyPreview } from './learned-tidy.ts'
import { byCount, byDate, byName, orderOf, saveOrder, sortRows, sortView, type SortOption } from './list-sort.ts'
import { plural } from './words.ts'

// What Learned is, on screen at the top of its section rather than on hover.
// Its last words are the one sign, without hovering, that a line can be changed.
export const LEARNED_ABOUT = 'Rules the agent noted itself. Every session of this chat gets them. Click one to edit or forget it.'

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
  // Tidy: how far its calls got while they run, starting it, and its preview (kept or discarded by the user).
  tidying(chatId: string): { done: number; total: number } | undefined
  tidy(context: ExtensionContext, chat: ChatDetail): void
  preview(context: ExtensionContext, chat: ChatDetail): TidyPreview | undefined
  keepTidy(context: ExtensionContext, chat: ChatDetail): boolean
  discardTidy(context: ExtensionContext, chat: ChatDetail): void
  // The user's global instructions as Learned's checks get them (globalText), '' for none: a rule they say word for word
  // offers Tidy.
  global?(context: ExtensionContext): string
}

// What the Tidy line says: why it's offered, and that nothing changes without the user.
export const TIDY_LONG = 'Learned is getting long. Tidy merges repeats within each topic, and you check the result first.'
export const TIDY_UNSORTED = 'Some rules have no topic yet. Tidy sorts them, and you check the result first.'
export const TIDY_COVERED = 'Some rules are already in your instructions. Tidy clears them out, and you check the result first.'
const TIDY_LINE = { long: TIDY_LONG, unsorted: TIDY_UNSORTED, covered: TIDY_COVERED } as const
// The setting (Settings → Memory) for whether Learned starts unfolded in a chat that hasn't folded it itself.
export const LEARNED_OPEN_KEY = 'learnedOpen'

// forgot: the rule Forget just took out, for its Undo: where it stood (the rule before it, else its place), and whether
// this Forget put it on the dismissed list (only then does Undo take it off).
type Forgot = { line: LearnedLine; at: number; after?: string; dismissed: boolean }
type State = { picked?: number; editing?: boolean; error?: string; forgot?: Forgot }

/**
 * Undo of a Forget, against the list as it is now (the agent may have learned something, or Tidy run, since): the rule
 * goes back after the rule it followed, else at its old place, with its topic and sources; nothing else changes. A
 * rule that's back already (the agent noted it again) isn't added twice.
 */
export function unforget(lines: LearnedLine[], forgot: Forgot): LearnedLine[] {
  const key = normalized(forgot.line.text)
  if (lines.some((line) => normalized(line.text) === key)) return lines
  const before = forgot.after === undefined ? -1 : lines.findIndex((line) => normalized(line.text) === normalized(forgot.after!))
  const at = before >= 0 ? before + 1 : Math.min(forgot.at, lines.length)
  return [...lines.slice(0, at), forgot.line, ...lines.slice(at)]
}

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

  // Tidy's result, before anything changes: how the list would read, by topic, with what's new wording marked; the list
  // as it is, folded under it; then Keep and Discard.
  const tidyPreview = (preview: TidyPreview): ExtensionView => {
    const before = parseLines(preview.before)
    const after = parseLines(preview.after)
    const removed = preview.removed ?? []
    const was = new Set(before.map((line) => normalized(line.text)))
    // New wording: Merged when it takes in more than one rule's sources (or some rule left), else Reworded. Rules the
    // user's instructions already say leave without being merged anywhere.
    const kept = new Set(after.map((line) => normalized(line.text)))
    const gone = before.filter((old) => !kept.has(normalized(old.text))).length - removed.length
    const item = (line: LearnedLine, i: number): ExtensionListItem => ({
      key: `t${i}`,
      label: line.text,
      wrap: true,
      ...(!was.has(normalized(line.text)) && { detail: line.from.length > 1 || gone > after.filter((l) => !was.has(normalized(l.text))).length ? 'Merged' : 'Reworded' }),
    })
    const topics = topicsOf(after)
    const merged = before.length - removed.length
    const inTopics = `in ${plural(topics.length, 'topic')}`
    const summary =
      merged === after.length ? `${plural(after.length, 'rule')} ${inTopics}, none merged` : `${plural(merged, 'rule')} become ${after.length} ${inTopics}`
    // Topics whose call failed: said truthfully, the verb agreeing with the count.
    const failed = preview.failed
      ? `${plural(preview.failed, 'topic')} couldn’t be tidied, so ${preview.failed === 1 ? 'it stays as it is' : 'they stay as they are'}.`
      : undefined
    // Nothing would change (each topic the same rules in the same words and order; a topic left as it was may come back
    // in another place, but closing keeps the list as it is): no Keep to weigh, one button to close it.
    const byTopic = (lines: LearnedLine[]) => JSON.stringify(topicsOf(lines).map((t) => [t ?? '', lines.filter((l) => l.topic === t).map((l) => l.text)]).sort())
    const same = !removed.length && before.length === after.length && byTopic(before) === byTopic(after)
    if (same)
      return {
        type: 'stack',
        gap: 'relaxed',
        children: [
          small(failed ? `Nothing changed. ${failed}` : 'Already tidy: nothing to merge or sort.', failed ? 'warning' : 'muted'),
          { type: 'row', justify: 'end', children: [{ type: 'button', label: 'OK', action: { name: 'learned-tidy-discard' } }] },
        ],
      }
    const conflicts = removed.filter((r) => r.conflict).length
    // What leaves Learned because the user's instructions say it, or say otherwise (they win), each with its reason.
    const instructionsList: ExtensionView[] = removed.length
      ? [
          {
            type: 'stack',
            gap: 'tight',
            group: 'Leaving Learned',
            children: [
              {
                type: 'list',
                label: 'Leaving Learned',
                items: removed.map((r, i) => ({
                  key: `r${i}`,
                  label: r.text,
                  wrap: true,
                  ...(r.why && { description: r.why }),
                  ...(r.conflict && { badges: [{ text: 'Conflicts', tone: 'warning' as const, hint: 'Your instructions say otherwise, and they win' }] }),
                })),
              },
            ],
          },
        ]
      : []
    return {
      type: 'stack',
      gap: 'relaxed',
      children: [
        small(`Tidy: ${summary}. Nothing changes until you keep it.`),
        ...(removed.length
          ? [
              small(
                `Going: ${[
                  ...(removed.length > conflicts ? [`${plural(removed.length - conflicts, 'rule')} your instructions already say`] : []),
                  ...(conflicts ? [`${plural(conflicts, 'rule')} they disagree with (your instructions win)`] : []),
                ].join(', and ')}.`,
                conflicts ? 'warning' : 'muted',
              ),
              // Out of the scrolling list, so what leaves is always in view before Keep.
              ...instructionsList,
            ]
          : []),
        ...(failed ? [small(failed, 'warning')] : []),
        {
          type: 'stack',
          gap: 'relaxed',
          maxHeight: LIST_MAX_HEIGHT,
          children: [
            ...topics.map((topic) => ({
              type: 'stack' as const,
              gap: 'tight' as const,
              group: topic ?? GENERAL_TOPIC,
              children: [{ type: 'list' as const, label: topic ?? GENERAL_TOPIC, items: after.flatMap((line, i) => (line.topic === topic ? [item(line, i)] : [])) }],
            })),
          ],
        },
        { type: 'card', title: `Now (${before.length})`, open: false, children: [{ type: 'list', label: 'Now', items: before.map((line, i) => ({ key: `b${i}`, label: line.text, wrap: true })) }] },
        {
          type: 'row',
          justify: 'end',
          children: [
            { type: 'button', label: 'Discard', action: { name: 'learned-tidy-discard' } },
            { type: 'button', label: 'Keep', variant: 'primary', action: { name: 'learned-tidy-keep' } },
          ],
        },
      ],
    }
  }

  // Learned: what the agent noted itself, as text; the picked one’s Forget, Edit and Move to About you go right under it.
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
    // Under the text, its ≈tokens while Show token counts is on. The message it came from is in the row's tooltip, not
    // as a bare "#12" no one can read; it opens from the picked row's controls, so the row is one target.
    const ruleItem = ({ line, i }: { line: LearnedLine; i: number }): ExtensionListItem => {
      const source = line.from.at(-1)
      const tokens = count(lineText(line))?.label
      return {
        key: `l${i}`,
        label: line.text,
        wrap: true,
        ...(tokens && { detail: tokens }),
        selected: state.picked === i,
        action: { name: 'learned-pick', value: state.picked === i ? null : i },
        hint: state.picked === i ? 'Fold it away' : `${source !== undefined ? `From message ${source}. ` : ''}Edit, forget, or move it`,
      }
    }
    const picked = state.picked !== undefined ? lines[state.picked] : undefined
    const pickedSource = picked?.from.at(-1)
    const controls: ExtensionView[] = !picked
      ? []
      : state.editing
        ? [
            {
              type: 'form',
              key: `learned-edit-${state.picked}-${picked.text}-${picked.topic ?? ''}`,
              fields: [
                { name: 'text', label: 'Rule', value: picked.text, rows: 2 },
                { name: 'topic', label: 'Topic', value: picked.topic ?? '' },
              ],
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
                // A space keeps no instructions of its own (Learned is where it remembers), so the only place to move a line is
                // About you, which every chat gets.
                { type: 'button', label: 'Move to About you', action: { name: 'learned-move', value: 'global' } },
                ...(pickedSource !== undefined
                  ? [{ type: 'button' as const, label: 'Go to message', variant: 'ghost' as const, action: { name: 'learned-go', value: pickedSource }, hint: `Message ${pickedSource}, where it came from` }]
                  : []),
              ],
            },
          ]
    // A run of rules, with the picked one's controls right under it.
    const listOf = (rows: Rule[], label: string): ExtensionView[] => {
      const at = rows.findIndex(({ i }) => i === state.picked)
      const before = at < 0 ? rows : rows.slice(0, at + 1)
      const after = at < 0 ? [] : rows.slice(at + 1)
      return [
        ...(before.length ? [{ type: 'list' as const, label, items: before.map(ruleItem) }] : []),
        ...(at < 0 ? [] : controls),
        ...(after.length ? [{ type: 'list' as const, label: `More ${label.toLowerCase()}`, items: after.map(ruleItem) }] : []),
      ]
    }
    // Grouped under their topics once any has one, each topic a quiet label over its rules, sorted inside; a list with
    // no topics yet reads as it always did.
    // Topics keep the file's order (the order they came in), whatever the sort; the sort orders rules inside each.
    const topics = topicsOf(lines.filter((line) => !isUserPin(line)))
    const body: ExtensionView[] = topics.some(Boolean)
      ? topics.map((topic) => ({
          type: 'stack' as const,
          gap: 'tight' as const,
          group: topic ?? GENERAL_TOPIC,
          children: listOf(
            rules.filter(({ line }) => line.topic === topic),
            topic ?? GENERAL_TOPIC,
          ),
        }))
      : listOf(rules, 'Learned')
    // After Forget: a quiet "Forgot: … · Undo" line, the chat's Remembered card's look, until the next thing done in
    // the panel; gone by itself once the rule is back (Undo, or the agent noted it again).
    const forgot = state.forgot && !lines.some((line) => normalized(line.text) === normalized(state.forgot!.line.text)) ? state.forgot : undefined
    const forgotLine: ExtensionView[] = forgot
      ? [
          {
            type: 'list',
            label: 'Forgotten',
            items: [{ key: 'forgot', label: `Forgot: ${forgot.line.text}`, wrap: true, button: { label: 'Undo', action: { name: 'learned-undo-forget' }, hint: 'Remember it again' } }],
          },
        ]
      : []
    const progress = deps.tidying(chat.id)
    const preview = progress ? undefined : deps.preview(context, chat)
    const offer = progress || preview ? undefined : tidyOffer(lines, readState(deps.storage(context, chat)), deps.global?.(context) ?? '')
    const tidyLine: ExtensionView[] = progress
      ? [small(`Tidying: ${progress.total > 1 ? `topic ${Math.min(progress.done + 1, progress.total)} of ${progress.total}` : 'one moment'}…`)]
      : offer
        ? [
            {
              type: 'row',
              justify: 'between',
              children: [small(TIDY_LINE[offer]), { type: 'button', label: 'Tidy', action: { name: 'learned-tidy' } }],
            },
          ]
        : []
    const list: ExtensionView[] = preview
      ? [tidyPreview(preview)]
      : rules.length
        ? [
            {
              type: 'stack' as const,
              gap: topics.some(Boolean) ? ('relaxed' as const) : ('tight' as const),
              maxHeight: LIST_MAX_HEIGHT,
              children: body,
            },
          ]
        : []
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
        ...(rules.length > 1 && !preview ? [sortView(sortOptions(counts), order, 'learned-sort')] : []),
        ...forgotLine,
        // The rules (or Tidy's preview of them), with a picked one's controls under it, scroll inside past
        // LIST_MAX_HEIGHT.
        ...list,
        ...tidyLine,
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
    // The Forgot line lasts until the next thing done in the panel (no timer): Undo uses it, anything else ends it.
    const forgot = state.forgot
    state.forgot = undefined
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
      case 'learned-tidy':
        deps.tidy(context, chat)
        break
      case 'learned-tidy-keep':
        if (deps.keepTidy(context, chat)) Object.assign(state, { picked: undefined, editing: false })
        deps.changed(chat.id)
        break
      case 'learned-tidy-discard':
        deps.discardTidy(context, chat)
        deps.changed(chat.id)
        break
      case 'learned-save': {
        if (!picked || isUserPin(picked)) break
        const value = action.value as { text?: unknown; topic?: unknown } | null
        const typed = cleanLine(value?.text, picked.from, Number.MAX_SAFE_INTEGER)
        if (!typed) throw new Error('Write the text, without secrets (keys, tokens or passwords).')
        // A topic left blank (or General) puts it under General; one typed in another case joins that topic.
        const topic = value && 'topic' in value ? matchTopic(lines, cleanTopic(value.topic)) : picked.topic
        const line: LearnedLine = { ...typed, ...(topic && { topic }) }
        // The old wording goes on the deleted list, so the background pass doesn't bring it back.
        if (line.text !== picked.text) dismiss(storage, picked.text)
        save(lines.map((l, i) => (i === state.picked ? line : l)))
        Object.assign(state, { editing: false, error: undefined })
        break
      }
      case 'learned-delete': {
        if (!picked || isUserPin(picked)) break
        const at = state.picked!
        const wasDismissed = (readState(storage).dismissed ?? []).some((d) => normalized(d) === normalized(picked.text))
        dismiss(storage, picked.text)
        save(lines.filter((_, i) => i !== at))
        state.picked = undefined
        state.forgot = { line: picked, at, ...(at > 0 && { after: lines[at - 1]!.text }), dismissed: !wasDismissed }
        break
      }
      case 'learned-undo-forget': {
        if (!forgot) break
        if (forgot.dismissed) {
          const current = readState(storage)
          const key = normalized(forgot.line.text)
          writeState(storage, { ...current, dismissed: (current.dismissed ?? []).filter((d) => normalized(d) !== key) })
        }
        const next = unforget(lines, forgot)
        if (next !== lines) save(next)
        break
      }
      case 'learned-move':
        if (!picked || isUserPin(picked)) break
        host.addInstruction(picked.text)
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
