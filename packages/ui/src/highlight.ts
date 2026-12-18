import { classHighlighter, highlightTree } from '@lezer/highlight'
import type { Parser } from '@lezer/common'
import { parser as css } from '@lezer/css'
import { parser as go } from '@lezer/go'
import { parser as html } from '@lezer/html'
import { parser as javascript } from '@lezer/javascript'
import { parser as json } from '@lezer/json'
import { parser as python } from '@lezer/python'
import { parser as sass } from '@lezer/sass'
import { parser as yaml } from '@lezer/yaml'
import { diff } from '@codemirror/legacy-modes/mode/diff'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { swift } from '@codemirror/legacy-modes/mode/swift'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import { highlights } from './code-colours.ts'
import { streamHighlighter } from './highlight-stream.ts'

/**
 * Syntax colours for a code view (ExtensionView 'code' with a language), offline, with Lezer's parsers: each line as
 * its runs of text, each run with the classHighlighter's tok-* classes, which styles.css maps to the theme's colours.
 * Loaded late (code-colours.ts): nothing the window reads at launch imports this file.
 */
const jsx = javascript.configure({ dialect: 'jsx' })
export const PARSERS: Record<string, Parser> = {
  javascript,
  js: javascript,
  mjs: javascript,
  cjs: javascript,
  jsx,
  typescript: javascript.configure({ dialect: 'ts' }),
  ts: javascript.configure({ dialect: 'ts' }),
  tsx: javascript.configure({ dialect: 'ts jsx' }),
  mts: javascript.configure({ dialect: 'ts' }),
  cts: javascript.configure({ dialect: 'ts' }),
  html,
  htm: html,
  svg: html,
  xml: html,
  css,
  json,
  python,
  py: python,
  pyi: python,
  go,
  yaml,
  yml: yaml,
  scss: sass,
  sass: sass.configure({ dialect: 'indented' }),
}

/** Draws a text's coloured spans, in order, as offsets with their tok-* classes. */
export type Highlighter = (text: string, emit: (from: number, to: number, className: string) => void) => void

// Shell and diff are the blocks coding agents write most; they, TOML and Swift have only CodeMirror's older stream
// modes, which are small (about 15 kB together), so they come with this file.
const sh = streamHighlighter(shell)
const patch = streamHighlighter(diff)
export const STREAMS: Record<string, Highlighter> = {
  sh,
  bash: sh,
  shell: sh,
  zsh: sh,
  console: sh,
  'shell-session': sh,
  diff: patch,
  patch,
  toml: streamHighlighter(toml),
  swift: streamHighlighter(swift),
}

/**
 * The languages in highlight-more.ts (MORE_LANGUAGES in code-colours.ts), which it adds here once it's in: until then a
 * text in one of them stays plain.
 */
export const MORE: Record<string, Highlighter> = {}

function highlighterOf(language: string | undefined): Highlighter | undefined {
  if (!highlights(language)) return undefined
  const name = language!.toLowerCase()
  const parser = PARSERS[name]
  return parser ? (text, emit) => highlightTree(parser.parse(text), classHighlighter, emit) : (STREAMS[name] ?? MORE[name])
}

// Past this, a code view stays plain: highlighting a huge file would stall the window.
export const HIGHLIGHT_MAX_CHARS = 300_000

export type Run = { text: string; className?: string }

/** The text's lines as runs, coloured when the language is one Kothar knows and its parser is in; else undefined. */
export function highlightLines(text: string, language: string | undefined): Run[][] | undefined {
  const highlight = highlighterOf(language)
  if (!highlight || text.length > HIGHLIGHT_MAX_CHARS) return undefined
  const runs: Run[] = []
  let at = 0
  const plain = (to: number) => {
    if (to > at) runs.push({ text: text.slice(at, to) })
  }
  highlight(text, (from, to, className) => {
    plain(from)
    runs.push({ text: text.slice(from, to), className })
    at = to
  })
  plain(text.length)
  // Split runs on line breaks, so each line draws on its own (and lines can be numbered or cut).
  const lines: Run[][] = [[]]
  for (const run of runs) {
    const parts = run.text.split('\n')
    parts.forEach((part, i) => {
      if (i > 0) lines.push([])
      if (part) lines.at(-1)!.push(run.className ? { text: part, className: run.className } : { text: part })
    })
  }
  return lines
}

/** The coloured spans of the text, as offsets into it with their tok-* classes; undefined for a language Kothar doesn't know. */
export function highlightRanges(text: string, language: string | undefined): { from: number; to: number; className: string }[] | undefined {
  const highlight = highlighterOf(language)
  if (!highlight || text.length > HIGHLIGHT_MAX_CHARS) return undefined
  const found: { from: number; to: number; className: string }[] = []
  highlight(text, (from, to, className) => found.push({ from, to, className }))
  return found
}

/** What code-colours.ts loads late. */
export type HighlightModule = typeof import('./highlight.ts')
