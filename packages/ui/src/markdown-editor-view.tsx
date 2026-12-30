import { useEffect, useRef, useState } from 'react'
import { EditorSelection, EditorState, type Extension, Facet, Prec, type Range, StateField, type Text, Transaction } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  Direction,
  EditorView,
  keymap,
  placeholder as placeholderText,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands'
import { bidiIsolates, defineLanguageFacet, Language, syntaxTree } from '@codemirror/language'
import { NodeProp } from '@lezer/common'
import { GFM, type MarkdownConfig, parser as baseParser } from '@lezer/markdown'
import katex from 'katex'
import './katex.css'
import './markdown-editor.css'
import { Button } from './controls.tsx'
import { Callout } from './banners.tsx'
import { highlightRanges } from './highlight.ts'
import { formattingKeys } from './markdown-keys.ts'
import { KATEX_OPTIONS, type KeptRanges, type MathSpan, mathSpans } from './math.ts'

/**
 * A Markdown editor with live preview, as Obsidian's: the text stays plain Markdown, but on lines the cursor isn't on,
 * the marks (#, **, `, [[ ]], link URLs) are hidden and the text is drawn as it reads: tasks as checkboxes you can
 * tick, tables as tables, pictures from the web as pictures, code coloured. Built on CodeMirror 6 with only its core
 * packages and the Lezer Markdown parser (no language bundles), so it adds little to the window.
 *
 * [[wikilinks]] and #tags are parsed too; clicking one calls onLink or onTag, and a web link opens in the browser. On
 * the line being edited, ⌘-click (Ctrl elsewhere) follows it, so a plain click can still place the cursor. Enter carries
 * a list on, Tab and Shift-Tab indent, pasting a URL over selected text makes a link, and typing [[ offers the names
 * in completions. Math ($$…$$, \[…\], $…$, \(…\)) reads as KaTeX by chat's rules (math.ts) until the cursor enters it.
 */

const OPEN = 91 // [
const HASH = 35 // #

// A tag: #, then letters, digits, _, - or /, with at least one that isn't a digit (so #1 stays text).
const TAG_BODY = /^[\p{L}\p{N}_\-/]+/u

const WikiLinks: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiLinkMark', 'WikiLinkTarget'],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        if (next !== OPEN || cx.char(pos + 1) !== OPEN) return -1
        const rest = cx.slice(pos + 2, cx.end)
        const close = rest.indexOf(']]')
        const inner = close > 0 ? rest.slice(0, close) : ''
        if (!inner.trim() || /[[\]\n]/.test(inner)) return -1
        const end = pos + 2 + close + 2
        const bar = inner.indexOf('|')
        // With an alias ([[target|shown]]), the target and its bar are marks too: only the alias reads.
        const target = bar >= 0 ? [cx.elt('WikiLinkTarget', pos + 2, pos + 2 + bar + 1)] : []
        return cx.addElement(
          cx.elt('WikiLink', pos, end, [cx.elt('WikiLinkMark', pos, pos + 2), ...target, cx.elt('WikiLinkMark', end - 2, end)]),
        )
      },
    },
  ],
}

const Tags: MarkdownConfig = {
  defineNodes: ['Tag'],
  parseInline: [
    {
      name: 'Tag',
      parse(cx, next, pos) {
        if (next !== HASH) return -1
        const before = pos > cx.offset ? cx.char(pos - 1) : 32
        if (before !== 32 && before !== 9 && before !== 10 && before !== 40) return -1
        const body = TAG_BODY.exec(cx.slice(pos + 1, cx.end))?.[0]
        if (!body || /^\d+$/.test(body)) return -1
        return cx.addElement(cx.elt('Tag', pos, pos + 1 + body.length))
      },
    },
  ],
}

// Parts that keep an order of their own inside a right-to-left line, and don't decide its direction (the x of a done
// task, a link's hidden target): bidiIsolates draws them so, and moves the cursor to match.
const Isolates: MarkdownConfig = {
  props: [NodeProp.isolate.add({ InlineCode: 'ltr', URL: 'ltr', TaskMarker: 'ltr', WikiLinkTarget: 'auto' })],
}

// Only Lezer's Markdown parser, with GFM, links and tags; no nested languages in code blocks.
const markdown = new Language(defineLanguageFacet(), baseParser.configure([GFM, WikiLinks, Tags, Isolates]), [], 'markdown')

/** A wikilink's target: what's before any | (alias) or # (heading), trimmed. */
export const linkTarget = (inner: string) => inner.split('|')[0]!.split('#')[0]!.trim()

/** Every [[wikilink]] target in a text, in order, without repeats. */
export function wikiLinksIn(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(/\[\[([^[\]\n]+)\]\]/g)) {
    const target = linkTarget(match[1]!)
    if (target && !found.includes(target)) found.push(target)
  }
  return found
}

// A link the editor opens in the browser: the web and mail only.
const openable = (url: string) => /^(https?:|mailto:)/i.test(url)

class Bullet extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-bullet'
    span.textContent = '•'
    return span
  }
}

class Rule extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-hr'
    return span
  }
}

// A task's [ ] or [x], as a checkbox; clicking it ticks the task in the text (see the mousedown handler).
class Checkbox extends WidgetType {
  readonly checked: boolean
  constructor(checked: boolean) {
    super()
    this.checked = checked
  }
  eq(other: Checkbox) {
    return other.checked === this.checked
  }
  toDOM() {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'cm-md-task'
    box.checked = this.checked
    box.setAttribute('aria-label', this.checked ? 'Done' : 'To do')
    return box
  }
  ignoreEvent() {
    return false
  }
}

/**
 * Where a picture that isn't on the web is read from: the editor's files folder and the window's file URL for it (see
 * MarkdownEditor's files), or undefined when the editor has none. A function, so it reads the editor's current props.
 */
const pictureSource = Facet.define<(src: string) => string | undefined, (src: string) => string | undefined>({
  combine: (values) => values[0] ?? (() => undefined),
})

// Pictures pasted here, by their path in the files folder, until the extension has saved them: the editor shows its own
// copy meanwhile.
const pasted = new Map<string, string>()

/** A picture's path as written in the text, read against the files folder: relative, without a scheme. */
export function picturePath(folder: string, src: string): string | undefined {
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return undefined
  let path: string
  try {
    path = decodeURI(src.replace(/^<|>$/g, ''))
  } catch {
    return undefined
  }
  if (path.startsWith('/')) return path
  return `${folder.replace(/\/+$/, '')}/${path.replace(/^\.\//, '')}`
}

const PASTE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
export const MAX_PASTE_BYTES = 10 * 1024 * 1024

/** A pasted picture's file name: pasted-<date>-<time>, then -2, -3… if the editor already used it. */
export function pastedName(type: string, at = new Date(), taken: (name: string) => boolean = () => false) {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`
  const ext = PASTE_TYPES[type] ?? 'png'
  for (let i = 1; ; i++) {
    const name = `pasted-${stamp}${i > 1 ? `-${i}` : ''}.${ext}`
    if (!taken(name)) return name
  }
}

// A picture from the web or a data: URL, in place of its ![alt](url).
class Picture extends WidgetType {
  readonly url: string
  readonly alt: string
  constructor(url: string, alt: string) {
    super()
    this.url = url
    this.alt = alt
  }
  eq(other: Picture) {
    return other.url === this.url && other.alt === this.alt
  }
  toDOM() {
    const img = document.createElement('img')
    img.className = 'cm-md-image'
    img.src = this.url
    img.alt = this.alt
    // Not lazy: a widget's picture starts with no height, so a lazy one may never be seen to load. The editor only
    // draws what's near the screen anyway.
    return img
  }
}

const hide = Decoration.replace({})
const bullet = Decoration.replace({ widget: new Bullet() })
const rule = Decoration.replace({ widget: new Rule() })
const mark = (cls: string, attributes?: Record<string, string>) => Decoration.mark({ class: cls, ...(attributes && { attributes }) })
const line = (cls: string, attributes?: Record<string, string>) => Decoration.line({ class: cls, ...(attributes && { attributes }) })
// The editor checks spelling as you type (its contentAttributes); code, URLs, link targets, tags and Markdown's own
// marks aren't words, so they're left unchecked.
export const NO_SPELLCHECK = { spellcheck: 'false' }
const faint = mark('cm-md-mark', NO_SPELLCHECK)

const INLINE: Record<string, string> = {
  Emphasis: 'cm-md-em',
  StrongEmphasis: 'cm-md-strong',
  Strikethrough: 'cm-md-strike',
  InlineCode: 'cm-md-code',
}
// Marks hidden off the line being edited; on it they show, faint.
const MARKS = new Set(['EmphasisMark', 'CodeMark', 'StrikethroughMark', 'LinkMark', 'URL', 'WikiLinkMark', 'WikiLinkTarget'])

// Code is coloured by a few rules that suit most languages, without a parser per language: comments, strings,
// numbers and common keywords.
const CODE_TOKENS =
  /(\/\/[^\n]*|#(?![{[(])[^\n]*|\/\*[\s\S]*?\*\/|--[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(\d[\d_]*(?:\.\d+)?)\b|\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|extends|new|import|export|from|as|default|async|await|try|catch|finally|throw|type|interface|enum|public|private|protected|static|def|lambda|pass|elif|in|is|not|and|or|None|True|False|true|false|null|undefined|nil|fn|pub|impl|struct|mut|use|match|package|func|go|defer|select|then|fi|end|echo|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN|ORDER|GROUP|BY)\b/g
// Languages where # starts a comment; elsewhere it's left alone (CSS colours, C's #include reads fine either way).
const HASH_COMMENTS = /^(py|python|sh|bash|zsh|shell|rb|ruby|yaml|yml|toml|r|perl|pl|makefile|dockerfile|conf|ini)$/i
const DASH_COMMENTS = /^(sql|lua|haskell|hs|elm)$/i

/**
 * The colour marks for a code block's text, from its language (the fence's info, maybe empty): the languages Kothar
 * parses (highlight.ts, as code views colour them) get the same tok-* colours; others a few rules that suit most.
 */
export function codeTokens(text: string, language: string, offset = 0): Range<Decoration>[] {
  const parsed = highlightRanges(text, language)
  if (parsed) return parsed.map(({ from, to, className }) => mark(className).range(offset + from, offset + to))
  const found: Range<Decoration>[] = []
  for (const match of text.matchAll(CODE_TOKENS)) {
    const [whole, comment, string, number, keyword] = match
    let cls: string | undefined
    if (comment) {
      if (comment.startsWith('#') && !HASH_COMMENTS.test(language)) continue
      if (comment.startsWith('--') && !DASH_COMMENTS.test(language)) continue
      cls = 'cm-tok-comment'
    } else if (string) cls = 'cm-tok-string'
    else if (number) cls = 'cm-tok-number'
    else if (keyword) cls = 'cm-tok-keyword'
    if (cls && whole.length) found.push(mark(cls).range(offset + match.index, offset + match.index + whole.length))
  }
  return found
}

/** The lines (by number) a selection touches: they show their Markdown as typed. */
export function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>()
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number
    const last = state.doc.lineAt(range.to).number
    for (let n = first; n <= last; n++) lines.add(n)
  }
  return lines
}

/**
 * The live preview's decorations for a range of the document, from its syntax tree. active: lines that show their
 * Markdown as typed (only styled, nothing hidden); the editor passes none while it doesn't have focus, so every line
 * reads as rendered.
 */
export function previewDecorations(state: EditorState, active: Set<number>, from = 0, to = state.doc.length) {
  const found: Range<Decoration>[] = []
  const doc = state.doc
  const isActive = (pos: number) => active.has(doc.lineAt(pos).number)
  const eachLine = (start: number, end: number, cls: string, attributes?: Record<string, string>) => {
    for (let pos = start; pos <= end; ) {
      const l = doc.lineAt(pos)
      found.push(line(cls, attributes).range(l.from))
      pos = l.to + 1
    }
  }
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      const name = node.name
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name)
      if (heading) {
        found.push(line(`cm-md-h cm-md-h${heading[1]}`).range(doc.lineAt(node.from).from))
        return
      }
      if (name === 'HeaderMark') {
        if (isActive(node.from)) found.push(mark('cm-md-mark').range(node.from, node.to))
        else {
          // The # marks and the space after them; a Setext underline's line too.
          const after = doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to
          if (after > node.from) found.push(hide.range(node.from, after))
        }
        return
      }
      if (INLINE[name]) {
        if (node.to > node.from) found.push(mark(INLINE[name], name === 'InlineCode' ? NO_SPELLCHECK : undefined).range(node.from, node.to))
        return
      }
      if (name === 'Link') {
        const url = node.node.getChild('URL')
        const href = url ? doc.sliceString(url.from, url.to) : ''
        if (node.to > node.from) found.push(mark('cm-md-link', openable(href) ? { 'data-url': href } : undefined).range(node.from, node.to))
        return
      }
      if (name === 'Image') {
        const url = node.node.getChild('URL')
        const href = url ? doc.sliceString(url.from, url.to) : ''
        const alt = /^!\[([^\]]*)\]/.exec(doc.sliceString(node.from, node.to))?.[1] ?? ''
        // Pictures the window can load by themselves, and ones in the editor's files folder; another path stays text.
        const src = /^(https:|data:image\/)/i.test(href) ? href : state.facet(pictureSource)(href)
        if (!isActive(node.from) && src) {
          found.push(Decoration.replace({ widget: new Picture(src, alt) }).range(node.from, node.to))
          return false
        }
        return
      }
      if (name === 'WikiLink') {
        const inner = doc.sliceString(node.from + 2, node.to - 2)
        found.push(mark('cm-md-wikilink', { 'data-link': linkTarget(inner) }).range(node.from, node.to))
        return
      }
      if (name === 'Tag') {
        found.push(mark('cm-md-tag', { 'data-tag': doc.sliceString(node.from + 1, node.to), ...NO_SPELLCHECK }).range(node.from, node.to))
        return
      }
      if (MARKS.has(name)) {
        if (node.to <= node.from) return
        // A bare URL (autolinked, or <https://…>) is the link itself; only a [text](url)'s URL is a mark.
        if (name === 'URL' && node.node.parent?.name !== 'Link') {
          const href = doc.sliceString(node.from, node.to)
          found.push(mark('cm-md-link', { ...(openable(href) && { 'data-url': href }), ...NO_SPELLCHECK }).range(node.from, node.to))
          return
        }
        found.push((isActive(node.from) ? faint : hide).range(node.from, node.to))
        return
      }
      if (name === 'Blockquote') {
        eachLine(node.from, node.to, 'cm-md-quote')
        return
      }
      if (name === 'QuoteMark') {
        if (!isActive(node.from)) {
          const after = doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to
          found.push(hide.range(node.from, after))
        } else found.push(mark('cm-md-mark').range(node.from, node.to))
        return
      }
      if (name === 'FencedCode' || name === 'CodeBlock') {
        eachLine(node.from, node.to, 'cm-md-codeblock', NO_SPELLCHECK)
        const info = node.node.getChild('CodeInfo')
        const language = info ? doc.sliceString(info.from, info.to).trim() : ''
        // One run over the block's text, so a parser sees it whole (a string or comment can span lines).
        const texts = node.node.getChildren('CodeText')
        if (texts.length) {
          const from = texts[0]!.from
          found.push(...codeTokens(doc.sliceString(from, texts.at(-1)!.to), language, from))
        }
        return
      }
      if (name === 'CodeInfo') {
        found.push(faint.range(node.from, node.to))
        return
      }
      if (name === 'ListMark') {
        const text = doc.sliceString(node.from, node.to)
        const task = node.node.parent?.getChild('Task')
        const marker = task?.getChild('TaskMarker')
        if (task && marker && !isActive(node.from)) {
          // A task reads as a checkbox: its - and the space after it go, its [ ] becomes the box, and a done task's
          // text is struck through.
          const checked = /x/i.test(doc.sliceString(marker.from, marker.to))
          found.push(hide.range(node.from, marker.from))
          found.push(Decoration.replace({ widget: new Checkbox(checked) }).range(marker.from, marker.to))
          if (checked && task.to > marker.to) found.push(mark('cm-md-done').range(marker.to, task.to))
          return
        }
        // Numbered lists, and a task's mark on the line being edited, stay as written.
        if (/^[-*+]$/.test(text) && !task && !isActive(node.from)) found.push(bullet.range(node.from, node.to))
        else found.push(mark('cm-md-listmark').range(node.from, node.to))
        return
      }
      if (name === 'HorizontalRule') {
        if (!isActive(node.from)) found.push(rule.range(node.from, node.to))
        return
      }
    },
  })
  return found
}

// Rendered formulas by kind and source, so a keystroke elsewhere never sets one again. The least recently used go first.
const MATH_CACHE_MAX = 500
const renderedMath = new Map<string, string>()

/** A formula's KaTeX HTML, from the cache when it's been drawn before. Never throws: a bad formula shows its source in red. */
export function mathHtml(tex: string, display: boolean): string {
  const key = `${display ? 'D' : 'I'}${tex}`
  let html = renderedMath.get(key)
  if (html !== undefined) renderedMath.delete(key)
  else {
    try {
      html = katex.renderToString(tex, { ...KATEX_OPTIONS, displayMode: display })
    } catch {
      const span = document.createElement('span')
      span.className = 'katex-error'
      span.style.color = KATEX_OPTIONS.errorColor
      span.textContent = tex
      html = span.outerHTML
    }
    if (renderedMath.size >= MATH_CACHE_MAX) renderedMath.delete(renderedMath.keys().next().value!)
  }
  renderedMath.set(key, html)
  return html
}

// A formula, drawn, in place of its source. Clicking it puts the cursor at its start (see the mousedown handler), which
// shows the source to edit.
class MathWidget extends WidgetType {
  readonly tex: string
  readonly display: boolean
  constructor(tex: string, display: boolean) {
    super()
    this.tex = tex
    this.display = display
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display
  }
  toDOM() {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-md-math cm-md-math-block' : 'cm-md-math'
    el.dir = 'ltr'
    el.innerHTML = mathHtml(this.tex, this.display)
    return el
  }
  ignoreEvent() {
    return false
  }
}

// Kept from math: code, HTML, autolinks and wikilinks, from the editor's own tree (no second parse per keystroke).
const KEPT_BLOCK = new Set(['FencedCode', 'CodeBlock'])
const KEPT_INLINE = new Set(['InlineCode', 'HTMLTag', 'HTMLBlock', 'Comment', 'CommentBlock', 'ProcessingInstructionBlock', 'Autolink', 'WikiLink'])

/** Where math may not be found, from the syntax tree: code blocks, and inline code, HTML, autolinks and wikilinks. */
export function keptFromTree(state: EditorState): KeptRanges {
  const kept: KeptRanges = { inline: [], block: [] }
  syntaxTree(state).iterate({
    enter(node) {
      if (KEPT_BLOCK.has(node.name)) kept.block.push([node.from, node.to])
      else if (KEPT_INLINE.has(node.name) || (node.name === 'URL' && !/^(Link|Image)$/.test(node.node.parent?.name ?? ''))) {
        kept.inline.push([node.from, node.to])
      } else return
      return false
    },
  })
  return kept
}

/**
 * The math's decorations: each formula the selection doesn't touch, drawn (a display block as a block over its lines);
 * one it touches, its source, marked. A display block counts as touched on any of its lines, as a table does.
 */
export function mathDecorations(state: EditorState, spans: MathSpan[]): DecorationSet {
  const found: Range<Decoration>[] = []
  const lines = activeLines(state)
  const ranges = state.selection.ranges
  for (const span of spans) {
    const first = state.doc.lineAt(span.from)
    const last = state.doc.lineAt(span.to)
    let touched = false
    if (span.display) for (let n = first.number; n <= last.number && !touched; n++) touched = lines.has(n)
    else touched = ranges.some((r) => r.from <= span.to && r.to >= span.from)
    if (touched) found.push(mathSource.range(span.from, span.to))
    else if (span.display) found.push(Decoration.replace({ widget: new MathWidget(span.tex, true), block: true }).range(first.from, span.to))
    else found.push(Decoration.replace({ widget: new MathWidget(span.tex, false) }).range(span.from, span.to))
  }
  return Decoration.set(found, true)
}

// A formula's source, left to right in any line, as the drawn one is.
const mathSource = Decoration.mark({ class: 'cm-md-math-source', attributes: { dir: 'ltr' }, bidiIsolate: Direction.LTR })

type MathState = { spans: MathSpan[]; decorations: DecorationSet }
const mathOf = (state: EditorState, spans = mathSpans(state.doc.toString(), keptFromTree(state))): MathState => ({
  spans,
  decorations: mathDecorations(state, spans),
})

// A field, not a plugin: a display block replaces whole lines. The formulas are found again only when the text or its
// tree changes; a cursor move only redraws which show their source.
const math = StateField.define<MathState>({
  create: (state) => mathOf(state),
  update(value, tr) {
    if (tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return mathOf(tr.state)
    if (tr.selection) return mathOf(tr.state, value.spans)
    return value
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.bidiIsolatedRanges.from(field, (value) => value.decorations),
  ],
})

/** The decorations outside every formula: Markdown read inside TeX (a_1 b_2 as emphasis) isn't Markdown. */
function outsideMath(ranges: Range<Decoration>[], spans: MathSpan[]): Range<Decoration>[] {
  if (!spans.length) return ranges
  const sorted = [...ranges].sort((a, b) => a.from - b.from)
  const out: Range<Decoration>[] = []
  let i = 0
  for (const range of sorted) {
    while (i < spans.length && spans[i]!.to <= range.from) i++
    const span = spans[i]
    // Line decorations (no width) stay: a line's class never touches the formula's text.
    if (range.from < range.to && span && span.from < range.to) continue
    out.push(range)
  }
  return out
}

const preview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = this.build(update.view)
      }
    }
    build(view: EditorView) {
      const active = view.hasFocus ? activeLines(view.state) : new Set<number>()
      const ranges = view.visibleRanges.flatMap(({ from, to }) => previewDecorations(view.state, active, from, to))
      return Decoration.set(outsideMath(ranges, view.state.field(math, false)?.spans ?? []), true)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

const LINE_AUTO = Decoration.line({ attributes: { dir: 'auto' } })
const LINE_LTR = Decoration.line({ attributes: { dir: 'ltr' } })

/**
 * Each line's direction: from its first strong letter, as chat's dir="auto" (Arabic and Hebrew run right to left), and
 * code blocks always left to right. An attribute, not CSS (unicode-bidi: plaintext): CodeMirror reads each line's
 * computed direction to place and move the cursor (perLineTextDirection), and only dir sets that.
 */
export function lineDirections(state: EditorState, from = 0, to = state.doc.length): Range<Decoration>[] {
  const code = new Set<number>()
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (!KEPT_BLOCK.has(node.name)) return
      const last = state.doc.lineAt(node.to).number
      for (let n = state.doc.lineAt(node.from).number; n <= last; n++) code.add(n)
      return false
    },
  })
  const found: Range<Decoration>[] = []
  for (let pos = from; pos <= to; ) {
    const l = state.doc.lineAt(pos)
    found.push((code.has(l.number) ? LINE_LTR : LINE_AUTO).range(l.from))
    pos = l.to + 1
  }
  return found
}

const directions: Extension = [
  EditorView.perLineTextDirection.of(true),
  bidiIsolates(),
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = this.build(view)
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = this.build(update.view)
      }
      build(view: EditorView) {
        return Decoration.set(
          view.visibleRanges.flatMap(({ from, to }) => lineDirections(view.state, from, to)),
          true,
        )
      }
    },
    { decorations: (plugin) => plugin.decorations },
  ),
]

/** A GFM table's rows of cells, the header first, the --- row left out. */
export function tableRows(text: string): string[][] {
  const rows = text.split('\n').filter((row) => row.trim() && !/^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(row))
  return rows.map((row) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replace(/\\\|/g, '|')),
  )
}

// Inline Markdown in a table cell, drawn plainly: its marks dropped.
const plainCell = (cell: string) =>
  cell
    .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|\*|_|~~|`)(.+?)\1/g, '$2')

class Table extends WidgetType {
  readonly text: string
  readonly from: number
  constructor(text: string, from: number) {
    super()
    this.text = text
    this.from = from
  }
  eq(other: Table) {
    return other.text === this.text && other.from === this.from
  }
  toDOM() {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-table'
    // An Arabic or Hebrew table's columns run right to left too; each cell's text follows its own letters (the CSS).
    wrap.dir = 'auto'
    wrap.dataset.tableFrom = String(this.from)
    const table = document.createElement('table')
    const [head, ...body] = tableRows(this.text)
    const row = (cells: string[], tag: 'th' | 'td') => {
      const tr = document.createElement('tr')
      for (const cell of cells) {
        const td = document.createElement(tag)
        td.textContent = plainCell(cell)
        tr.append(td)
      }
      return tr
    }
    if (head) table.createTHead().append(row(head, 'th'))
    const tbody = table.createTBody()
    for (const cells of body) tbody.append(row(cells, 'td'))
    wrap.append(table)
    return wrap
  }
  ignoreEvent() {
    return false
  }
}

/** The tables the cursor isn't in, as tables; each spans whole lines, so it's a block of its own. */
export function tableDecorations(state: EditorState): DecorationSet {
  const found: Range<Decoration>[] = []
  const lines = activeLines(state)
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'Table') return
      const first = state.doc.lineAt(node.from)
      const last = state.doc.lineAt(node.to)
      for (let n = first.number; n <= last.number; n++) if (lines.has(n)) return false
      const text = state.doc.sliceString(first.from, last.to)
      found.push(Decoration.replace({ widget: new Table(text, first.from), block: true }).range(first.from, last.to))
      return false
    },
  })
  return Decoration.set(found, true)
}

const tables = StateField.define<DecorationSet>({
  create: (state) => tableDecorations(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return tableDecorations(tr.state)
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

/**
 * Enter in a list carries it on: the next line starts with the same bullet, the next number, or an unticked box; in a
 * quote, with >. Enter on an empty item ends the list (or steps it out a level). Elsewhere Enter is Enter.
 */
export function continueList(view: EditorView): boolean {
  const { state } = view
  const range = state.selection.main
  if (!range.empty) return false
  const at = state.doc.lineAt(range.head)
  // Not in code.
  for (let node: TreeNode | null = syntaxTree(state).resolveInner(range.head, -1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return false
  }
  const item = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\]\s+)?/.exec(at.text)
  const quote = item ? null : /^(\s*(?:>\s?)+)/.exec(at.text)
  const lead = item?.[0] ?? quote?.[0]
  if (!lead || range.head - at.from < lead.length) return false
  const rest = at.text.slice(lead.length)
  if (!rest.trim() && range.head === at.to) {
    // An empty item: out a level if it's indented, else the mark goes and the list ends.
    const indent = item?.[1] ?? ''
    const out = indent.length ? indent.slice(Math.min(indent.length, indent.startsWith('\t') ? 1 : 2)) + at.text.slice(indent.length) : ''
    view.dispatch(state.update({ changes: { from: at.from, to: at.to, insert: out }, selection: { anchor: at.from + out.length }, userEvent: 'delete' }))
    return true
  }
  let next = lead
  if (item) {
    const [, indent, marker, gap, task] = item
    const number = /^(\d+)([.)])$/.exec(marker!)
    next = `${indent}${number ? `${Number(number[1]) + 1}${number[2]}` : marker}${gap}${task ? '[ ] ' : ''}`
  }
  const insert = `\n${next}`
  view.dispatch(
    state.update({
      changes: { from: range.head, insert },
      selection: { anchor: range.head + insert.length },
      scrollIntoView: true,
      userEvent: 'input',
    }),
  )
  return true
}

type TreeNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

/**
 * The code between a text's fences, when the whole text is one fenced block (its first line opens it): from the start
 * of the line after the opening fence to the end of the line before the closing one (or the end, when it isn't closed
 * yet). Null when the text doesn't open with a fence, or has no line between the fences.
 */
export function fencedBody(doc: Text): { from: number; to: number } | null {
  const first = doc.line(1)
  const open = FENCE_OPEN.exec(first.text)
  if (!open || doc.lines < 2) return null
  const last = doc.line(doc.lines)
  const close = FENCE_CLOSE.exec(last.text)?.[1]
  // Closed by the same mark (` or ~), at least as long, as CommonMark has it.
  const closed = !!close && close[0] === open[1]![0] && close.length >= open[1]!.length
  if (closed && doc.lines < 3) return null
  return { from: first.to + 1, to: closed ? last.from - 1 : doc.length }
}

/** A selection with every range moved inside the code. */
function intoBody(selection: EditorSelection, body: { from: number; to: number }): EditorSelection {
  const clamp = (pos: number) => Math.min(Math.max(pos, body.from), body.to)
  return EditorSelection.create(
    selection.ranges.map((r) => EditorSelection.range(clamp(r.anchor), clamp(r.head))),
    selection.mainIndex,
  )
}

/**
 * The editor's fenced mode: the text is one fenced code block and only the code is the user's. The cursor never sits
 * on a fence line (a click below the text lands at the end of the code, ↓ on its last line stops there, Select all
 * takes the code only), and an edit the user makes that would reach a fence (Backspace at the code's start, Delete at
 * its end) does nothing. Text set from outside (the extension's) goes in as it is. A text that doesn't open with a
 * fence edits as usual.
 */
export const fenced: Extension = EditorState.transactionFilter.of((tr) => {
  const before = fencedBody(tr.startState.doc)
  if (before && tr.docChanged && tr.annotation(Transaction.userEvent) !== undefined) {
    let outside = false
    tr.changes.iterChangedRanges((from, to) => {
      if (from < before.from || to > before.to) outside = true
    })
    if (outside) return []
  }
  const body = tr.docChanged ? fencedBody(tr.newDoc) : before
  if (!body) return tr
  const selection = intoBody(tr.newSelection, body)
  return selection.eq(tr.newSelection) ? tr : [tr, { selection, sequential: true }]
})

/** The pictures among a paste's or a drop's files. */
function picturesIn(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((file) => file.type in PASTE_TYPES)
}

/** A file's bytes in base64. */
async function base64Of(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** Ticks or unticks the task whose [ ] starts at pos. */
function toggleTask(view: EditorView, pos: number) {
  const marker = view.state.doc.sliceString(pos, pos + 3)
  if (!/^\[[ xX]\]$/.test(marker)) return false
  view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: marker[1] === ' ' ? 'x' : ' ' }, userEvent: 'input' })
  return true
}

/** The [[ link being typed before the cursor: where its name starts and what's typed of it, or null. */
export function linkQuery(state: EditorState): { from: number; query: string } | null {
  const range = state.selection.main
  if (!range.empty) return null
  const at = state.doc.lineAt(range.head)
  const before = state.doc.sliceString(at.from, range.head)
  const match = /\[\[([^[\]|#\n]{0,80})$/.exec(before)
  if (!match) return null
  return { from: range.head - match[1]!.length, query: match[1]! }
}

/** The names to offer for what's typed: ones starting with it first, then ones containing it, then letters in order. */
export function rankCompletions(names: string[], query: string, max = 8): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return names.slice(0, max)
  const starts: string[] = []
  const contains: string[] = []
  const loose: string[] = []
  for (const name of names) {
    const n = name.toLowerCase()
    if (n.startsWith(q)) starts.push(name)
    else if (n.includes(q)) contains.push(name)
    else {
      let at = 0
      const ok = [...q.replace(/\s+/g, '')].every((ch) => (at = n.indexOf(ch, at) + 1) > 0)
      if (ok) loose.push(name)
    }
  }
  return [...starts, ...contains, ...loose].slice(0, max)
}

// Where each note's cursor and scroll were when its editor closed, by key, so coming back to it carries on there.
const places = new Map<string, { anchor: number; head: number; top: number }>()

export type EditorProps = {
  /** A new key starts over at text. */
  docKey: string
  text: string
  label?: string
  placeholder?: string
  autofocus?: boolean
  /** Names [[ offers as it's typed. */
  completions?: string[]
  /** The whole text, a moment after typing stops, and on blur or unmount if anything is unsent. */
  onChange: (text: string) => void
  /** The user is typing: from their first change until the cursor leaves and all of it was given to onChange. */
  onTyping?: (typing: boolean) => void
  onLink?: (target: string) => void
  onTag?: (tag: string) => void
  /** "Keep mine" over a text that changed elsewhere: called with that other text, before the editor's is sent. */
  onKeep?: (theirs: string) => void
  /** Puts the cursor at the start of this line (from 1) and scrolls it to the top, once per key. */
  jump?: { key: string; line: number }
  /** The folder relative pictures are read from, and the window's URL for a file in it (served by the core). */
  files?: { folder: string; url: (path: string) => string }
  /** A picture pasted or dropped: its path in the files folder (attachments/<name>), type and base64 bytes, to save. */
  onPaste?: (picture: { path: string; mimeType: string; data: string }) => void
  /** How wide the text runs: a centred column of about 560 (narrow) or 720 px (medium), or the whole width (full, or left out). */
  width?: 'narrow' | 'medium' | 'full'
  /** The text's size, about 14, 15 or 17 px; left out, the app's body size. */
  size?: 'small' | 'normal' | 'large'
  /** The text is one fenced code block: the cursor and the user's typing stay between the fences (see fenced). */
  fenced?: boolean
}

export const EDITOR_SAVE_MS = 400

// at: where its corner is, from the left, or from the right on a right-to-left line, so it opens over the text.
type Suggest = { from: number; items: string[]; index: number; at: { left: number } | { right: number }; top: number }

export function MarkdownEditor({ docKey, text, label, placeholder, autofocus, completions, onChange, onTyping, onLink, onTag, onKeep, jump, files, onPaste, width, size, fenced: codeOnly }: EditorProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  // What the extension and the editor last agreed the text is: the last text sent or taken in.
  const agreed = useRef(text)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The open editor's key and its latest handlers. A new key's come in with its editor (below), so the old one's last
  // typing still goes out by its own.
  const given = { docKey, onChange, onTyping, onLink, onTag, onKeep, completions, files, onPaste }
  const handlers = useRef(given)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  if (handlers.current.docKey === docKey) handlers.current = given
  // A text that came from the extension (changed on disk) while the user had unsent typing: until they pick one, the
  // editor keeps theirs and saves nothing but on close.
  const [conflict, setConflict] = useState<string>()
  const conflictRef = useRef<string | undefined>(undefined)
  const [suggest, setSuggest] = useState<Suggest | null>(null)
  const suggestRef = useRef<Suggest | null>(null)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  conflictRef.current = conflict
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  suggestRef.current = suggest

  const flush = (force = false) => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (conflictRef.current !== undefined && !force) return
    const current = view.current?.state.doc.toString()
    if (current === undefined) return
    if (current !== agreed.current) {
      agreed.current = current
      handlers.current.onChange(current)
    }
    // With the cursor still in it, it's only a pause.
    if (!view.current?.hasFocus) handlers.current.onTyping?.(false)
  }
  const flushRef = useRef(flush)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  flushRef.current = flush

  // What [[ offers for the text before the cursor, placed under it.
  const refreshSuggest = (editor: EditorView) => {
    const names = handlers.current.completions
    const typed = names?.length && editor.hasFocus ? linkQuery(editor.state) : null
    const items = typed ? rankCompletions(names!, typed.query) : []
    const coords = typed && items.length ? editor.coordsAtPos(editor.state.selection.main.head) : null
    const box = wrap.current?.getBoundingClientRect()
    if (!typed || !coords || !box) return setSuggest(null)
    const previous = suggestRef.current
    setSuggest({
      from: typed.from,
      items,
      index: previous && previous.from === typed.from ? Math.min(previous.index, items.length - 1) : 0,
      at: editor.textDirectionAt(editor.state.selection.main.head) === Direction.RTL ? { right: box.right - coords.right } : { left: coords.left - box.left },
      top: coords.bottom - box.top + 4,
    })
  }
  const refreshRef = useRef(refreshSuggest)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  refreshRef.current = refreshSuggest

  const complete = (name: string) => {
    const editor = view.current
    const typed = editor && linkQuery(editor.state)
    if (!editor || !typed) return
    const head = editor.state.selection.main.head
    const closed = editor.state.doc.sliceString(head, head + 2) === ']]'
    const insert = closed ? name : `${name}]]`
    editor.dispatch({
      changes: { from: typed.from, to: head, insert },
      selection: { anchor: typed.from + name.length + 2 },
      userEvent: 'input.complete',
    })
    setSuggest(null)
  }
  const completeRef = useRef(complete)
  // oxlint-disable-next-line react/refs -- the latest value, for callbacks after this render
  completeRef.current = complete

  const canPaste = () => !!handlers.current.files && !!handlers.current.onPaste
  // Each picture: shown at once from its own bytes, written into the text as ![](attachments/<name>), and sent to the
  // extension to save. Too big or not a picture: left out.
  const insertPictures = async (editor: EditorView, pictures: File[], from: number, to: number) => {
    // Reading a picture takes a moment: it goes to the text it was pasted in, even if another is open by then.
    const { files, onPaste } = handlers.current
    const own = files!
    const used = new Set<string>()
    const lines: string[] = []
    for (const picture of pictures) {
      if (picture.size > MAX_PASTE_BYTES || !PASTE_TYPES[picture.type]) continue
      const name = pastedName(picture.type, new Date(), (n) => used.has(n) || pasted.has(picturePath(own.folder, `attachments/${n}`)!))
      used.add(name)
      const path = `attachments/${name}`
      const data = await base64Of(picture)
      pasted.set(picturePath(own.folder, path)!, URL.createObjectURL(picture))
      onPaste!({ path, mimeType: picture.type, data })
      lines.push(`![](${path})`)
    }
    if (!lines.length || view.current !== editor) return
    const insert = lines.join('\n')
    editor.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.paste' })
  }

  // One editor per key: a new key flushes the old text and starts over.
  useEffect(() => {
    const parent = host.current
    if (!parent) return
    handlers.current = given
    agreed.current = text
    setConflict(undefined)
    const follow = (e: MouseEvent, editing: boolean) => {
      const target = e.target instanceof Element ? e.target : null
      const link = target?.closest<HTMLElement>('[data-link]')
      const tag = target?.closest<HTMLElement>('[data-tag]')
      const url = target?.closest<HTMLElement>('[data-url]')
      if (!link && !tag && !url) return false
      // On the line being edited, a plain click places the cursor; ⌘ or Ctrl follows.
      if (editing && !e.metaKey && !e.ctrlKey) return false
      if (url) {
        window.open(url.dataset.url, '_blank', 'noopener,noreferrer')
        e.preventDefault()
        return true
      }
      // What's typed is sent first, so the extension saves it to this text's note before opening another.
      flushRef.current()
      if (link && handlers.current.onLink) handlers.current.onLink(link.dataset.link!)
      else if (tag && handlers.current.onTag) handlers.current.onTag(tag.dataset.tag!)
      else return false
      e.preventDefault()
      return true
    }
    // While [[ is offering names, the arrows pick one, Enter or Tab takes it and Esc closes the list.
    const suggestKeys: Extension = Prec.highest(
      keymap.of([
        ...(['ArrowDown', 'ArrowUp'] as const).map((key) => ({
          key,
          run: () => {
            const open = suggestRef.current
            if (!open) return false
            const step = key === 'ArrowDown' ? 1 : -1
            setSuggest({ ...open, index: (open.index + step + open.items.length) % open.items.length })
            return true
          },
        })),
        ...['Enter', 'Tab'].map((key) => ({
          key,
          run: () => {
            const open = suggestRef.current
            if (!open) return false
            completeRef.current(open.items[open.index]!)
            return true
          },
        })),
      ]),
    )
    const place = places.get(docKey)
    const doc = EditorState.create({ doc: text }).doc
    const body = codeOnly ? fencedBody(doc) : null
    let start = place && place.head <= text.length && place.anchor <= text.length ? EditorSelection.single(place.anchor, place.head) : undefined
    // Fenced, it starts in the code: where it was left, or else at the code's start.
    if (body) start = intoBody(start ?? EditorSelection.single(body.from), body)
    const editor = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        ...(start && { selection: start }),
        extensions: [
          ...(codeOnly ? [fenced] : []),
          markdown,
          history(),
          suggestKeys,
          keymap.of([
            { key: 'Enter', run: continueList },
            { key: 'Tab', run: indentMore, shift: indentLess },
            ...formattingKeys,
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          EditorView.lineWrapping,
          directions,
          EditorView.contentAttributes.of({ 'aria-label': label ?? 'Editor', spellcheck: 'true' }),
          ...(placeholder ? [placeholderText(placeholder)] : []),
          math,
          preview,
          tables,
          pictureSource.of((src) => {
            const own = handlers.current.files
            const path = own && picturePath(own.folder, src)
            if (!own || !path) return undefined
            return pasted.get(path) ?? own.url(path)
          }),
          EditorView.domEventHandlers({
            mousedown(e, v) {
              const target = e.target instanceof Element ? e.target : null
              // A checkbox ticks its task; a table opens for editing where it starts.
              if (target?.classList.contains('cm-md-task')) {
                const pos = v.posAtDOM(target)
                e.preventDefault()
                return toggleTask(v, pos)
              }
              const table = target?.closest<HTMLElement>('[data-table-from]')
              if (table) {
                e.preventDefault()
                v.dispatch({ selection: { anchor: Number(table.dataset.tableFrom) } })
                v.focus()
                return true
              }
              const formula = target?.closest<HTMLElement>('.cm-md-math')
              if (formula) {
                e.preventDefault()
                v.dispatch({ selection: { anchor: v.posAtDOM(formula) } })
                v.focus()
                return true
              }
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY })
              const editing = v.hasFocus && pos !== null && activeLines(v.state).has(v.state.doc.lineAt(pos).number)
              return follow(e, editing)
            },
            // A picture pasted goes in the files folder (see insertPictures).
            drop(e, v) {
              const pictures = picturesIn(e.dataTransfer)
              if (!pictures.length || !canPaste()) return false
              e.preventDefault()
              const at = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head
              void insertPictures(v, pictures, at, at)
              return true
            },
            // A URL pasted over selected text makes it a link to the URL.
            paste(e, v) {
              const pictures = picturesIn(e.clipboardData)
              if (pictures.length && canPaste()) {
                e.preventDefault()
                const range = v.state.selection.main
                void insertPictures(v, pictures, range.from, range.to)
                return true
              }
              const pasted = e.clipboardData?.getData('text/plain')?.trim() ?? ''
              const range = v.state.selection.main
              if (range.empty || !/^https?:\/\/\S+$/.test(pasted)) return false
              const selected = v.state.sliceDoc(range.from, range.to)
              if (selected.includes('\n')) return false
              e.preventDefault()
              const insert = `[${selected}](${pasted})`
              v.dispatch({ changes: { from: range.from, to: range.to, insert }, selection: { anchor: range.from + insert.length }, userEvent: 'input.paste' })
              return true
            },
            blur() {
              flushRef.current()
              setSuggest(null)
            },
            scroll() {
              if (suggestRef.current) setSuggest(null)
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged || update.selectionSet) refreshRef.current(update.view)
            if (!update.docChanged) return
            handlers.current.onTyping?.(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => flushRef.current(), EDITOR_SAVE_MS)
          }),
        ],
      }),
    })
    view.current = editor
    if (place) editor.scrollDOM.scrollTop = place.top
    if (autofocus) {
      editor.focus()
      // Where it was left, or else the end, as a notes app carries on.
      if (!place) editor.dispatch({ selection: { anchor: editor.state.doc.length } })
    }
    return () => {
      const selection = editor.state.selection.main
      places.set(docKey, { anchor: selection.anchor, head: selection.head, top: editor.scrollDOM.scrollTop })
      // Closing keeps what was typed, even over a version that changed elsewhere meanwhile.
      flushRef.current(true)
      handlers.current.onTyping?.(false)
      editor.destroy()
      view.current = null
      setSuggest(null)
    }
    // Only the key starts a new editor; text arriving later is taken in below.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new editor per key only; later text is taken in below
  }, [docKey])

  // Esc closes the [[ suggestions, or else leaves the editor for what holds it, so a popup closes on a second Esc.
  // Heard on the window before dialogs, which listen for Esc on the document.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const editor = view.current
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !editor?.hasFocus) return
      e.preventDefault()
      e.stopPropagation()
      if (suggestRef.current) return setSuggest(null)
      const holder = wrap.current?.parentElement?.closest<HTMLElement>('[tabindex]')
      if (holder) holder.focus()
      else editor.contentDOM.blur()
    }
    addEventListener('keydown', onKeyDown, true)
    return () => removeEventListener('keydown', onKeyDown, true)
  }, [])

  // A new text for the same key (the file changed elsewhere) replaces the editor's while nothing is unsent. With
  // something unsent, the user picks which to keep.
  useEffect(() => {
    const editor = view.current
    if (!editor || text === agreed.current) return
    const current = editor.state.doc.toString()
    if (current === text) {
      agreed.current = text
      setConflict(undefined)
      return
    }
    if (current !== agreed.current) {
      setConflict(text)
      return
    }
    agreed.current = text
    editor.dispatch({ changes: { from: 0, to: current.length, insert: text } })
  }, [text])

  // A jump: once per key, to the start of the line, scrolled to the top.
  const jumped = useRef<string | undefined>(undefined)
  const jumpKey = jump?.key
  const jumpLine = jump?.line
  useEffect(() => {
    const editor = view.current
    if (!editor || jumpKey === undefined || jumpLine === undefined || jumped.current === jumpKey) return
    jumped.current = jumpKey
    const line = editor.state.doc.line(Math.min(Math.max(1, Math.floor(jumpLine) || 1), editor.state.doc.lines))
    editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 8 }) })
    editor.focus()
  }, [jumpKey, jumpLine, docKey])

  const useTheirs = () => {
    const editor = view.current
    const theirs = conflictRef.current
    if (!editor || theirs === undefined) return
    agreed.current = theirs
    conflictRef.current = undefined
    setConflict(undefined)
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: theirs } })
  }
  const keepMine = () => {
    const theirs = conflictRef.current
    // The other text goes to the extension first, so it can keep it before the editor's replaces it.
    if (theirs !== undefined) handlers.current.onKeep?.(theirs)
    agreed.current = theirs ?? agreed.current
    conflictRef.current = undefined
    setConflict(undefined)
    flushRef.current(true)
  }

  return (
    <div ref={wrap} className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-8">
      {conflict !== undefined && (
        <Callout
          tone="warning"
          urgent
          action={
            <>
              <Button size="small" variant="ghost" onClick={useTheirs}>
                Use the other version
              </Button>
              <Button size="small" variant="primary" onClick={keepMine}>
                Keep mine
              </Button>
            </>
          }
        >
          This note changed somewhere else while you were typing. Nothing is saved until you pick.
        </Callout>
      )}
      <div ref={host} className="markdown-editor min-h-0 min-w-0 flex-1" data-width={width} data-size={size} />
      {suggest && (
        <ul
          role="listbox"
          aria-label="Link to a note"
          className="absolute z-10 max-h-240 min-w-200 overflow-y-auto rounded-lg border material py-4 text-sm shadow-floating"
          style={{ ...suggest.at, top: suggest.top }}
        >
          {suggest.items.map((item, i) => (
            <li
              key={item}
              role="option"
              aria-selected={i === suggest.index}
              className="cursor-pointer truncate px-10 py-4 aria-selected:bg-hover"
              // Before the editor's blur, so the click lands.
              onMouseDown={(e) => {
                e.preventDefault()
                complete(item)
              }}
            >
              {item}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
