// A table still streaming, drawn without parsing its finished rows again on every frame. A table has no blank line for
// draftBlocks (markdown-blocks.ts) to cut at, so before this every row so far was parsed and drawn again on each frame,
// and a 120-row table dropped two frames in three. Loaded late (markdown.tsx), the first time a streaming reply has a
// pipe in it: until then the table is parsed whole, which draws the same.
//
// The rule of markdown-blocks.ts holds here too: what's drawn must be exactly what parsing the whole text draws.
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { jsx } from 'react/jsx-runtime'
import { UNCUTTABLE } from './markdown-blocks.ts'

/**
 * A table still being typed, as the end of the last block, split so its finished rows can keep their parse while later
 * rows arrive. `head` is the text up to and with the table's delimiter row (any lines before the table included),
 * `rows` its finished body rows, each with its \n, and `partial` the row still being typed ('' right after a \n).
 * `header` and `delimiter` are the table's first two lines, so a row can be parsed on its own under them: a body row's
 * cells depend only on those two lines.
 *
 * Only the plain case is taken, and anything else is undefined (the block is then parsed whole, as before): the table's
 * lines start at column 0 with a pipe, so none of them can start or continue anything but a table row (a list item, a
 * quote, a paragraph); no line before the header starts with a pipe; the text ends inside the table, so nothing after it
 * can join it; and there are no definitions (UNCUTTABLE), which a row's links could point to. drawnTable checks that the
 * head really parses as text ending in that table.
 */
export type TableParts = { head: string; header: string; delimiter: string; rows: string[]; partial: string }
const DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*\r?$/

export function streamingTable(text: string): TableParts | undefined {
  if (!text.includes('|') || UNCUTTABLE.test(text)) return undefined
  let at = 0
  for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', at)) {
    if (text[at] === '|') {
      const next = text.indexOf('\n', end + 1)
      const delimiter = next === -1 ? '' : text.slice(end + 1, next)
      // The first line with a pipe at its start must be the header: one before it would be a row or text a table
      // might take in, which this doesn't try to tell apart.
      if (!delimiter.includes('|') || !DELIMITER_ROW.test(delimiter)) return undefined
      const body = text.slice(next + 1).split('\n')
      const partial = body.pop()!
      if (body.some((line) => line[0] !== '|') || (partial && partial[0] !== '|')) return undefined
      return { head: text.slice(0, next + 1), header: text.slice(at, end), delimiter, rows: body.map((line) => `${line}\n`), partial }
    }
    at = end + 1
  }
  return undefined
}

type El = ReactElement<{ children?: ReactNode }>
type Parse = (text: string) => ReactElement
/** A table's head, parsed once: the fragment it parses to, where the table is in it, and its finished rows drawn. */
type TableHead = { fragment: El; at: number; table: El; rows: Map<string, ReactElement> }
/** How many table heads (and their rows) are kept: a few tables streaming at once, in a few chats. */
const TABLES_KEPT = 16
const tables = new Map<string, TableHead | null>()
let tableRowsParsed = 0

const childrenOf = (element: El): ReactNode[] => {
  const children = element.props.children
  return Array.isArray(children) ? children : children === undefined ? [] : [children]
}
const isElement = (node: ReactNode, type: unknown): node is El => isValidElement(node) && node.type === type

function tableHead(head: string, parse: Parse, tableType: unknown, mathKey: string): TableHead | null {
  // Kept per KaTeX state, so a head drawn before KaTeX arrived is parsed again once it has.
  const key = `${mathKey}${head}`
  const kept = tables.get(key)
  if (kept !== undefined) {
    tables.delete(key)
    tables.set(key, kept)
    return kept
  }
  const fragment = parse(head) as El
  const children = childrenOf(fragment)
  const at = children.findLastIndex((child) => typeof child !== 'string')
  const table = children[at]
  // The head must end in a table that has only its <thead> so far.
  const thead = isElement(table, tableType) ? childrenOf(table) : []
  const entry = thead.length === 1 && isElement(thead[0], 'thead') ? { fragment, at, table: table as El, rows: new Map() } : null
  tables.set(key, entry)
  if (tables.size > TABLES_KEPT) tables.delete(tables.keys().next().value!)
  return entry
}

/** One body row, parsed under the table's header and delimiter rows, as the <tr> the whole parse draws at index i. */
function tableRow({ header, delimiter }: TableParts, row: string, i: number, parse: Parse, tableType: unknown) {
  tableRowsParsed++
  const children = childrenOf(parse(`${header}\n${delimiter}\n${row}`) as El)
  const table = children.length === 1 ? children[0] : undefined
  const parts = isElement(table, tableType) ? childrenOf(table) : []
  const body = parts.length === 2 && isElement(parts[1], 'tbody') ? childrenOf(parts[1]) : []
  return body.length === 1 && isElement(body[0], 'tr') ? cloneElement(body[0], { key: `tr-${i}` }) : undefined
}

/**
 * The text (the last block of a streaming reply, its open marks already hidden) drawn with its table's head parsed once,
 * each finished row once on its own, and only the row being typed every frame; undefined when it doesn't end in a table
 * this can take, and the caller parses it whole. They're put together exactly as the whole parse draws them: one
 * <table>, the head's <thead>, then a <tbody> of the rows, with the keys the whole parse gives (tr-0, tr-1…), so React
 * reuses every finished row as it is and keeps its DOM (and a selection in it).
 *
 * `parse` is markdown.tsx's parse, `tableType` the component it draws a <table> with, `mathKey` whether KaTeX is in.
 */
export function drawnTable(text: string, parse: Parse, tableType: unknown, mathKey: string): ReactElement | undefined {
  const parts = streamingTable(text)
  const head = parts && tableHead(parts.head, parse, tableType, mathKey)
  if (!parts || !head) return undefined
  const rows: ReactElement[] = []
  for (const [i, row] of parts.rows.entries()) {
    // Finished rows are kept by their place and text; the row being typed is parsed fresh each frame.
    const key = `${i}\n${row}`
    let drawn = head.rows.get(key)
    if (!drawn) {
      drawn = tableRow(parts, row, i, parse, tableType)
      if (!drawn) return undefined
      head.rows.set(key, drawn)
    }
    rows.push(drawn)
  }
  if (parts.partial) {
    const drawn = tableRow(parts, parts.partial, rows.length, parse, tableType)
    if (!drawn) return undefined
    rows.push(drawn)
  }
  if (!rows.length) return head.fragment
  // As the whole parse builds it: one child alone, more as a list.
  const tbody = jsx('tbody', { children: rows.length === 1 ? rows[0] : rows }, 'tbody-0')
  const children = childrenOf(head.fragment).slice()
  children[head.at] = cloneElement(head.table, { children: [childrenOf(head.table)[0], tbody] })
  return cloneElement(head.fragment, { children: children.length === 1 ? children[0] : children })
}

/** How many table rows were parsed on their own while streaming (tests). */
export const rowsParsed = () => tableRowsParsed
