import { EditorSelection, type EditorState, type SelectionRange, type TransactionSpec } from '@codemirror/state'
import type { EditorView, KeyBinding } from '@codemirror/view'

/** Whether the text just outside a range is a mark: `**` around bold, `*` around italics but not a bold's `**`. */
function markAround(state: EditorState, range: SelectionRange, mark: string) {
  const before = state.sliceDoc(Math.max(0, range.from - mark.length - 2), range.from)
  const after = state.sliceDoc(range.to, range.to + mark.length + 2)
  if (!before.endsWith(mark) || !after.startsWith(mark)) return false
  if (mark !== '*') return true
  // A lone * next to a ** is the bold's, unless it's *** (bold and italics).
  return before.endsWith('***') || (!before.endsWith('**') && !after.startsWith('**'))
}

/**
 * Wraps each selection in a Markdown mark (`**` bold, `*` italics, `` ` `` code), or takes it off where the selection
 * already has it around or inside it. An empty selection gets the pair, with the cursor between.
 */
export function toggleMark(view: EditorView, mark: string): boolean {
  const { state } = view
  const spec = state.changeByRange((range): { range: SelectionRange; changes: TransactionSpec['changes'] } => {
    const text = state.sliceDoc(range.from, range.to)
    const n = mark.length
    if (!range.empty && markAround(state, range, mark)) {
      return {
        changes: [
          { from: range.from - n, to: range.from },
          { from: range.to, to: range.to + n },
        ],
        range: EditorSelection.range(range.from - n, range.to - n),
      }
    }
    if (text.length > 2 * n && text.startsWith(mark) && text.endsWith(mark)) {
      return { changes: { from: range.from, to: range.to, insert: text.slice(n, -n) }, range: EditorSelection.range(range.from, range.to - 2 * n) }
    }
    return {
      changes: { from: range.from, to: range.to, insert: `${mark}${text}${mark}` },
      range: range.empty ? EditorSelection.cursor(range.from + n) : EditorSelection.range(range.from + n, range.to + n),
    }
  })
  view.dispatch(state.update(spec, { userEvent: 'input.format', scrollIntoView: true }))
  return true
}

/**
 * Makes the selection a Markdown link: selected words become `[words]()` with the cursor in the (), a selected URL
 * `[](url)` with the cursor in the [], and nothing selected `[]()` with the cursor in the [].
 */
export function insertLink(view: EditorView): boolean {
  const { state } = view
  const spec = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to)
    if (text.includes('\n')) return { range }
    const url = /^https?:\/\/\S+$/.test(text.trim())
    const insert = url ? `[](${text.trim()})` : `[${text}]()`
    const cursor = url || !text ? range.from + 1 : range.from + text.length + 3
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(cursor) }
  })
  view.dispatch(state.update(spec, { userEvent: 'input.format', scrollIntoView: true }))
  return true
}

const TASK = /^(\s*)([-*+])\s+\[([ xX])\]\s/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+/

/**
 * On each line the selection touches: a task is ticked or unticked, a list item becomes a task, and any other line a
 * new unticked task, as ⌘↩ does in Obsidian. Blank lines are left alone unless the cursor is on one.
 */
export function toggleTaskLines(view: EditorView): boolean {
  const { state } = view
  const lines = new Set<number>()
  for (const range of state.selection.ranges) {
    for (let at = state.doc.lineAt(range.from).number; at <= state.doc.lineAt(range.to).number; at++) lines.add(at)
  }
  const changes: { from: number; to?: number; insert: string }[] = []
  for (const number of lines) {
    const line = state.doc.line(number)
    if (!line.text.trim() && lines.size > 1) continue
    const task = TASK.exec(line.text)
    if (task) {
      const box = line.from + task[0].lastIndexOf('[') + 1
      changes.push({ from: box, to: box + 1, insert: task[3] === ' ' ? 'x' : ' ' })
      continue
    }
    const item = ITEM.exec(line.text)
    if (item) {
      const bullet = /\d/.test(item[2]!) ? '-' : item[2]!
      changes.push({ from: line.from, to: line.from + item[0].length, insert: `${item[1]}${bullet} [ ] ` })
      continue
    }
    const indent = /^\s*/.exec(line.text)![0]
    changes.push({ from: line.from + indent.length, insert: '- [ ] ' })
  }
  if (!changes.length) return false
  view.dispatch(state.update({ changes, userEvent: 'input.format', scrollIntoView: true }))
  return true
}

/** The editor's formatting keys: ⌘B bold, ⌘I italics, ⌘E code, ⌘K link, ⌘↩ task (Ctrl elsewhere). */
export const formattingKeys: KeyBinding[] = [
  { key: 'Mod-b', run: (v) => toggleMark(v, '**'), preventDefault: true },
  { key: 'Mod-i', run: (v) => toggleMark(v, '*'), preventDefault: true },
  { key: 'Mod-e', run: (v) => toggleMark(v, '`'), preventDefault: true },
  { key: 'Mod-k', run: insertLink, preventDefault: true },
  { key: 'Mod-Enter', run: toggleTaskLines, preventDefault: true },
]
