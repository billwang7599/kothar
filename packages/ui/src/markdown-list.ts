// A long list still streaming, drawn without parsing its finished items again on every frame. A list is one block, so
// draftBlocks (markdown-blocks.ts) never cuts inside one, and a long one was parsed whole each frame: about three times
// the work of the same length in paragraphs. Loaded late (markdown.tsx), once a streaming reply has a list long enough
// to matter; until then the list is parsed whole, which draws the same.
//
// The rule of markdown-blocks.ts holds here too: what's drawn must be exactly what parsing the whole text draws.
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { jsxs } from 'react/jsx-runtime'
import { UNCUTTABLE } from './markdown-blocks.ts'

/** The text before the list, then its top-level items, each with every line up to the next one; the last is still being
 *  typed. `mark` starts an item that joins this list. */
export type ListParts = { head: string; items: string[]; mark: string }

const ITEM = /^([-*+]|\d{1,9}([.)]))( {1,4})(?=[^ ])/
/** Any list item's first line, also the ones ITEM leaves out. */
const ANY_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const RULE = /^([-*])(?:[ \t]*\1){2,}[ \t]*$/

/**
 * The text split into its one list's items, or undefined for anything but the plain case, which is then parsed whole:
 * every item starts at column 0 with the same kind of mark and words on its own line; every other line is blank or
 * indented into its item, so no line can end the list or reach another item; no tabs in the indent; and nothing that
 * could be a definition, which a link in any item could point to.
 */
export function streamingList(text: string): ListParts | undefined {
  if (UNCUTTABLE.test(text) || text.includes(']:') || text.includes('\r')) return undefined
  const items: string[] = []
  let head = ''
  let kind: string | undefined
  let indent = ''
  let from = 0
  for (let at = 0; at < text.length; ) {
    const newline = text.indexOf('\n', at)
    const end = newline === -1 ? text.length : newline
    const line = text.slice(at, end)
    const mark = ITEM.exec(line)
    if (mark) {
      const its = mark[2] ?? mark[1]!
      if ((kind !== undefined && its !== kind) || RULE.test(line)) return undefined
      if (kind === undefined) head = text.slice(0, at)
      else items.push(text.slice(from, at))
      kind = its
      indent = ' '.repeat(mark[1]!.length + mark[3]!.length)
      from = at
    } else if (kind !== undefined && line.trim() ? !line.startsWith(indent) : ANY_ITEM.test(line)) return undefined
    at = end + 1
  }
  if (kind === undefined) return undefined
  items.push(text.slice(from))
  return { head, items, mark: kind === '.' || kind === ')' ? `1${kind} ` : `${kind} ` }
}

type Props = { children?: ReactNode; className?: string; start?: number; dir?: string }
type El = ReactElement<Props>
type Parse = (text: string) => ReactElement
/** An item as parsed: its <li>, and whether it makes the whole list loose (its words, and every item's, in a <p>). */
type Item = { li: El; loose: boolean }
/** A list's start, parsed once: the fragment it parses to, where the list is in it, and its finished items. */
type ListHead = { fragment: El; at: number; list: El; items: Map<string, Item> }

/** How many lists' items are kept: a few lists streaming at once, in a few chats. */
const LISTS_KEPT = 8
const lists = new Map<string, ListHead | null>()
let itemsRead = 0

const childrenOf = (element: El): ReactNode[] => {
  const children = element.props.children
  return Array.isArray(children) ? children : children === undefined ? [] : [children]
}
const isElement = (node: ReactNode, type: string): node is El => isValidElement(node) && node.type === type
const isList = (node: ReactNode): node is El => isElement(node, 'ul') || isElement(node, 'ol')
const itemsOf = (list: El) => childrenOf(list).filter((child) => isElement(child, 'li'))

function listHead({ head, items, mark }: ListParts, parse: Parse, mathKey: string): ListHead | null {
  const key = `${mathKey}${head}\n${items[0]}`
  const kept = lists.get(key)
  if (kept !== undefined) {
    lists.delete(key)
    lists.set(key, kept)
    return kept
  }
  const fragment = parse(`${head}${items[0]}${mark}x`) as El
  const children = childrenOf(fragment)
  const at = children.length - 1
  const list = children[at]
  // The head must end in this list: its first item and the one put after it, and nothing else.
  const entry = isList(list) && itemsOf(list).length === 2 ? { fragment, at, list, items: new Map() } : null
  lists.set(key, entry)
  if (lists.size > LISTS_KEPT) lists.delete(lists.keys().next().value!)
  return entry
}

/**
 * Item i, parsed after an item of one word, and before another when it's finished, so the blank lines around it count as
 * they do in the whole list. Whether a list is loose shows on that first item: a loose one's words are in a <p>. A
 * blank line after it (`loose`) makes the item draw as it does in a list that's loose because of another item.
 */
function readItem(item: string, i: number, finished: boolean, loose: boolean, mark: string, parse: Parse): Item | undefined {
  itemsRead++
  const children = childrenOf(parse(`${mark}x\n${loose ? '\n' : ''}${item}${finished ? `${mark}x` : ''}`) as El)
  const found = children.length === 1 && isList(children[0]) ? itemsOf(children[0]) : []
  if (found.length !== (finished ? 3 : 2)) return undefined
  return { li: cloneElement(found[1]!, { key: `li-${i}` }), loose: childrenOf(found[0]!).some((child) => isElement(child, 'p')) }
}

/**
 * The text (the last block of a streaming reply, its open marks already hidden) drawn with each finished item parsed
 * once and only the item being typed every frame; undefined when it isn't a list this can take, and the caller parses
 * it whole. They're put together exactly as the whole parse draws them, with its keys (li-0, li-1…), so React keeps
 * every finished item as it is. One loose item makes the whole list loose, so when the first arrives the items before it
 * are parsed once more.
 *
 * `parse` is markdown.tsx's parse, `mathKey` whether KaTeX is in.
 */
export function drawnList(text: string, parse: Parse, mathKey: string): ReactElement | undefined {
  const parts = streamingList(text)
  // One item is still being typed: nothing is finished yet.
  if (!parts || parts.items.length < 2) return undefined
  const { items, mark } = parts
  const head = listHead(parts, parse, mathKey)
  if (!head) return undefined
  const last = items.length - 1
  const read = (i: number, loose: boolean) => {
    const item = items[i]!
    if (i === last) return readItem(item, i, false, loose, mark, parse)
    const key = `${loose ? 'p' : '-'}${i}\n${item}`
    let kept = head.items.get(key)
    if (!kept) {
      kept = readItem(item, i, true, loose, mark, parse)
      if (kept) head.items.set(key, kept)
    }
    return kept
  }
  const drawn: Item[] = []
  let loose = false
  for (let i = 0; i <= last; i++) {
    const item = read(i, loose)
    if (!item) return undefined
    loose ||= item.loose
    drawn.push(item)
  }
  if (loose)
    for (let i = 0; i <= last && !drawn[i]!.loose; i++) {
      const item = read(i, true)
      if (!item) return undefined
      drawn[i] = item
    }
  // As the whole parse builds it: a line break around every item, and the list marked when any item is a task.
  const children: ReactNode[] = ['\n']
  for (const { li } of drawn) children.push(li, '\n')
  const tasks = drawn.some(({ li }) => li.props.className?.includes('task-list-item'))
  const { start, dir } = head.list.props
  const list = jsxs(head.list.type as 'ul' | 'ol', { ...(start !== undefined && { start }), ...(tasks && { className: 'contains-task-list' }), dir, children }, head.list.key ?? undefined)
  const whole = childrenOf(head.fragment).slice()
  whole[head.at] = list
  return cloneElement(head.fragment, { children: whole.length === 1 ? whole[0] : whole })
}

/** How many times a list item was parsed on its own while streaming (tests). */
export const itemsParsed = () => itemsRead
