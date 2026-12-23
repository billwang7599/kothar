import { cloneElement, createContext, Fragment, isValidElement, memo, useContext, useState, type ComponentProps, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import ReactMarkdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { urlAttributes } from 'html-url-attributes'
import type rehypeKatex from 'rehype-katex'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified, type PluggableList } from 'unified'
import { keepImageSrc, MarkdownImage } from './chat-image.tsx'
import { late } from './late.ts'
import { highlights, useColours } from './code-colours.ts'
import type { HighlightModule, Run } from './highlight.ts'
import { COPY_REVEAL, CopyButton, Hint, useEdgeFade } from './controls.tsx'
import { FileLink } from './file-links.tsx'
import { imagePathText } from './image-paths.ts'
import { draftBlocks, streamingTable, withoutOpenMarks, withoutUndecided, type TableParts } from './markdown-blocks.ts'
import { codeRef, fileRefsIn, localLinkOf, type FileRef } from './file-refs.ts'
import { KATEX_OPTIONS, mathText } from './math.ts'
import { remarkGfmRead, remarkMathRead } from './remark-read.ts'
import { onTaskKey, REPLY_ACTION, shellCommandOf, useReplyActions } from './chat/reply-actions.tsx'
import { formatBinding, useBindings } from './shortcuts.ts'

// Agents often write `<br>` for a line break, mostly inside table cells where Markdown has no other way to break a
// line. Raw HTML stays text (agent output is untrusted), so turn just that one tag into a real break. Code spans and
// code blocks are their own node types, so a `<br>` inside them stays literal.
type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> }
const BR = /^<br\s*\/?>$/i
const PHRASING_PARENTS = new Set(['paragraph', 'heading', 'tableCell', 'emphasis', 'strong', 'delete', 'link'])
const brToBreak = (node: MdNode) => {
  for (const [i, child] of (node.children ?? []).entries()) {
    if (child.type === 'html' && PHRASING_PARENTS.has(node.type) && BR.test(child.value?.trim() ?? ''))
      node.children![i] = { type: 'break' }
    else brToBreak(child)
  }
}
const remarkBr = () => brToBreak

// File paths in text and whole code spans become a span marked with the path, which renders as a FileLink. Links,
// code blocks and HTML are left alone.
const refNode = ({ path, line, col }: Omit<FileRef, 'start' | 'end'>, children: MdNode[]): MdNode => ({
  type: 'fileRef',
  children,
  data: { hName: 'span', hProperties: { dataFileRef: path, dataLine: line, dataCol: col } },
})
const SKIPPED = new Set(['link', 'linkReference', 'code', 'html', 'definition', 'fileRef'])
const markRefs = (node: MdNode) => {
  if (!node.children) return
  node.children = node.children.flatMap((child): MdNode[] => {
    if (child.type === 'inlineCode') {
      const ref = codeRef(child.value ?? '')
      return ref ? [refNode(ref, [child])] : [child]
    }
    if (child.type !== 'text') {
      if (!SKIPPED.has(child.type)) markRefs(child)
      return [child]
    }
    const text = child.value ?? ''
    const refs = fileRefsIn(text)
    if (!refs.length) return [child]
    const parts: MdNode[] = []
    let at = 0
    for (const ref of refs) {
      if (ref.start > at) parts.push({ type: 'text', value: text.slice(at, ref.start) })
      parts.push(refNode(ref, [{ type: 'text', value: text.slice(ref.start, ref.end) }]))
      at = ref.end
    }
    if (at < text.length) parts.push({ type: 'text', value: text.slice(at) })
    return parts
  })
}
const remarkFileRefs = () => markRefs

// Math nodes are their own type, so file refs never reach inside a formula. mathText (math.ts) has already escaped
// every $ that isn't math, so a lone $ pair is safe to read as math.
const remarkPlugins: PluggableList = [remarkGfmRead, [remarkMathRead, { singleDollarTextMath: true }], remarkBr, remarkFileRefs]
// GFM task list items (`- [ ] item`): remark-gfm puts the checkbox first in the item, or first in its paragraph when
// the list is loose, followed by a space. The space would push the first line's text right of the wrapped lines, so it
// goes; the checkbox itself hangs in the list's indent (styles.css, .task-check).
type HastEl = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastEl[] }
// A task item's own words, without its nested lists, to name its checkbox.
const itemText = (node: HastEl): string =>
  node.tagName === 'ul' || node.tagName === 'ol'
    ? ''
    : node.type === 'text'
      ? (node.value ?? '')
      : (node.children ?? []).map(itemText).join('').replace(/\s+/g, ' ').trim()
const isCheckbox = (node: HastEl | undefined) => node?.tagName === 'input' && node.properties?.type === 'checkbox'
const trimTaskItems = (node: HastEl) => {
  for (const child of node.children ?? []) {
    const classes = child.properties?.className
    if (child.tagName === 'li' && Array.isArray(classes) && classes.includes('task-list-item')) {
      const first = child.children?.find((c) => c.type === 'element')
      const holder = isCheckbox(first) ? child : first?.tagName === 'p' && isCheckbox(first.children?.[0]) ? first : undefined
      const kids = holder?.children ?? []
      const at = kids.findIndex(isCheckbox)
      const next = kids[at + 1]
      if (at >= 0 && next?.type === 'text') next.value = next.value!.replace(/^\s+/, '')
      if (at >= 0) kids[at]!.properties = { ...kids[at]!.properties, ariaLabel: itemText(child) }
    }
    trimTaskItems(child)
  }
}
const rehypeTaskItems = () => trimTaskItems

// KaTeX (about a tenth of the window's code) and its styles load the first time a text has math (late.ts).
const katex = late(() => import('./katex-late.ts').then(({ default: plugin }) => plugin))
// Until KaTeX is in, a formula holds its place as an empty span, so its TeX source never flashes up as code. The parse
// that met one isn't kept, so the text is parsed again, with KaTeX, when it arrives.
let heldMath = false
const isMath = (node: HastEl) => {
  const classes = node.properties?.className
  return Array.isArray(classes) && (classes.includes('math-inline') || classes.includes('math-display'))
}
const holdMath = (node: HastEl) => {
  for (const [i, child] of (node.children ?? []).entries()) {
    const math = isMath(child) || (child.tagName === 'pre' && child.children?.some(isMath))
    if (!math) {
      holdMath(child)
      continue
    }
    heldMath = true
    node.children![i] = { type: 'element', tagName: 'span', properties: { className: ['math-held'] }, children: [] }
  }
}
const rehypeHoldMath = () => (tree: HastEl) => {
  holdMath(tree)
  if (heldMath) katex.start().catch(() => {})
}
// KATEX_OPTIONS: a bad formula shows its source in red, and trust stays off (no \href from agent output).
const rehypePluginsWith = (plugin: typeof rehypeKatex | undefined): PluggableList =>
  plugin ? [[plugin, KATEX_OPTIONS], rehypeTaskItems] : [rehypeHoldMath, rehypeTaskItems]

/** Loads KaTeX now, for tests that draw math without waiting for a first formula. */
export const loadMath = () => katex.start()

const TICK = (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M2 5.2 4.2 7.4 8 3" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

// A task's checkbox, drawn like the question card's (ChoiceMark) rather than as a native input, which the app's input
// styles would size like a text field. Read-only as in the source, except an open task in a reply the user can answer
// by ticking (ReplyActions.ticks).
function TaskCheck({ checked, label }: { checked: boolean; label?: string }) {
  const { ticks } = useReplyActions()
  if (ticks && !checked && label) {
    const on = ticks.ticked.has(label)
    return (
      <button
        type="button"
        className="task-check task-tick"
        role="checkbox"
        aria-label={label}
        aria-checked={on}
        data-checked={on || undefined}
        {...{ [REPLY_ACTION]: '' }}
        onClick={() => ticks.toggle(label)}
        onKeyDown={(e) => onTaskKey(e, label, ticks.send)}
      >
        {on && TICK}
      </button>
    )
  }
  return (
    <span className="task-check" role="checkbox" aria-label={label} aria-checked={checked} aria-readonly="true" data-checked={checked || undefined}>
      {checked && TICK}
    </span>
  )
}

// The language a fenced block names (```sh), from its code element's class.
const languageOf = (node: ExtraProps['node']) => {
  const code = node?.children.find((child) => child.type === 'element' && child.tagName === 'code')
  const classes = code && 'properties' in code ? code.properties.className : undefined
  const named = Array.isArray(classes) ? classes.find((c) => typeof c === 'string' && c.startsWith('language-')) : undefined
  return typeof named === 'string' ? named.slice('language-'.length).toLowerCase() : undefined
}

const numberOf = (value: unknown) => (value === undefined || value === '' ? undefined : Number(value) || undefined)

type HastNode = NonNullable<ExtraProps['node']>['children'][number]
const textOf = (node: HastNode): string =>
  'value' in node ? node.value : 'children' in node ? node.children.map(textOf).join('') : ''

// An image's src stays as written (a local path or file:// would otherwise be dropped): MarkdownImage decides what
// it may show. A file:// link stays too, for localLinkOf (file-refs.ts). Every other URL is cleaned as usual.
const urlTransform = keepImageSrc((url) => (/^file:\/\//i.test(url) ? url : defaultUrlTransform(url)))

const components: Components = {
  // A link to a file in the chat's places opens it as a file link does; until the core finds it, just its text.
  a: ({ node: _node, ...props }) => {
    const file = typeof props.href === 'string' ? localLinkOf(props.href) : null
    if (file) return <FileLink {...file}>{props.children}</FileLink>
    return <a {...props} target="_blank" rel="noreferrer" />
  },
  input: ({ node: _node, ...props }) =>
    props.type === 'checkbox' ? <TaskCheck checked={Boolean(props.checked)} label={props['aria-label']} /> : <input {...props} />,
  img: ({ src, alt }) => (typeof src === 'string' && src ? <MarkdownImage src={src} alt={alt ?? ''} /> : null),
  span: ({ node: _node, ...props }) => {
    const { 'data-file-ref': path, 'data-line': line, 'data-col': col, ...rest } = props as typeof props & Record<`data-${string}`, unknown>
    if (typeof path !== 'string')
      return typeof rest.className === 'string' && rest.className.split(' ').includes('katex-display') ? <FadingMath {...rest} /> : <span {...rest} />
    return (
      <FileLink path={path} line={numberOf(line)} col={numberOf(col)}>
        {rest.children}
      </FileLink>
    )
  },
  // The renderer ends every code block with a newline the fence never had.
  pre: ({ node, ...props }) => <CodeBlock text={node ? textOf(node).replace(/\n$/, '') : ''} language={languageOf(node)} {...props} />,
  table: ({ node: _node, ...props }) => <FadingTable {...props} />,
}

function FadingTable(props: ComponentProps<'table'>) {
  const [ref] = useEdgeFade<HTMLTableElement>()
  return <table {...props} ref={ref} className="edge-fade" />
}

/** A display formula, which scrolls sideways on its own when it's wider than the column. */
function FadingMath(props: ComponentProps<'span'>) {
  const [ref] = useEdgeFade<HTMLSpanElement>()
  return <span {...props} ref={ref} className={`${props.className} edge-fade`} />
}

// Syntax highlighting for a code block in Markdown, through the same late-loaded parsers as code views
// (code-colours.ts): until they're in, the block draws plain, and only its colours change when they arrive. The runs
// are spans inside the block's own <code>, in the same font and size, so nothing moves.

/**
 * Longer blocks stay plain. Parsing is cheap (about 0.5 ms per 1,000 characters), but every highlighted token is a span,
 * and in Chromium on kothar-ci a reply arriving with a 10,000-character block (~3,000 spans) dropped frames while it
 * settled in; at 8,000 (~2,400 spans) none did. That's about 200 lines of typical code.
 */
export const CHAT_HIGHLIGHT_MAX_CHARS = 8_000
/** How many blocks' runs are kept, so a row loaded again on scroll isn't parsed again. */
const HIGHLIGHTS_KEPT = 200
const highlighted = new Map<string, Run[][] | undefined>()

function runsOf(module: HighlightModule, text: string, language: string) {
  const key = `${language}\n${text}`
  if (highlighted.has(key)) {
    const kept = highlighted.get(key)
    highlighted.delete(key)
    highlighted.set(key, kept)
    return kept
  }
  const runs = module.highlightLines(text, language)
  highlighted.set(key, runs)
  if (highlighted.size > HIGHLIGHTS_KEPT) highlighted.delete(highlighted.keys().next().value!)
  return runs
}

// The text again as it was (each line ending in \n, as the parser leaves it), split into highlighted spans.
const runNodes = (lines: Run[][]): ReactNode[] =>
  lines.map((line, i) => (
    <Fragment key={i}>
      {line.map((run, k) => (run.className ? <span key={k} className={run.className}>{run.text}</span> : run.text))}
      {'\n'}
    </Fragment>
  ))

/**
 * Whether code blocks here wait to be highlighted: the last block of a reply still streaming, whose fence may still be
 * open and grows every frame. It's highlighted once the reply moves past it or ends, so it's parsed once.
 */
const HoldHighlight = createContext(false)

/** A block's syntax highlighting: its runs once the parsers are in, else undefined (plain). */
function useHighlight(text: string, language: string | undefined) {
  const wanted = !useContext(HoldHighlight) && highlights(language) && text.length <= CHAT_HIGHLIGHT_MAX_CHARS
  const module = useColours(wanted, language)
  return wanted && module ? runsOf(module, text, language!) : undefined
}

// Code blocks on screen. One selectionchange listener serves them all: a block that the selection touches gets
// data-selecting, and CSS fades its corner buttons out, so they never sit on top of the text being selected.
// selectionchange fires on every caret move, so every keystroke in the message box: it only looks at the blocks the
// selection can reach (those around or inside its common ancestor) and those marked now, and only writes an attribute
// that changes, since each write makes the browser restyle.
const codeBlocks = new Set<HTMLElement>()
const marked = new Set<HTMLElement>()

function markSelecting() {
  const selection = document.getSelection()
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null
  if (!range && !marked.size) return
  const common = range?.commonAncestorContainer
  const touched = new Set<HTMLElement>()
  if (range && common) {
    const around = (common instanceof Element ? common : common.parentElement)?.closest<HTMLElement>('.code-block')
    if (around && codeBlocks.has(around)) touched.add(around)
    else
      for (const block of codeBlocks) if (common.contains(block)) touched.add(block)
    // The selection must reach a block's code, not just its label or buttons.
    for (const block of touched) {
      const code = block.querySelector('pre')
      if (!code || !range.intersectsNode(code)) touched.delete(block)
    }
  }
  for (const block of marked)
    if (!touched.has(block)) {
      block.removeAttribute('data-selecting')
      marked.delete(block)
    }
  for (const block of touched)
    if (!marked.has(block)) {
      block.setAttribute('data-selecting', '')
      marked.add(block)
    }
}

/** A ref for a code block's frame: while the selection touches its code, the frame carries data-selecting. */
function selectingRef(block: HTMLElement | null) {
  if (!block) return
  if (!codeBlocks.size) document.addEventListener('selectionchange', markSelecting)
  codeBlocks.add(block)
  return () => {
    codeBlocks.delete(block)
    marked.delete(block)
    if (!codeBlocks.size) document.removeEventListener('selectionchange', markSelecting)
  }
}

/** Past this many lines a code block folds to its first FOLD_LINES, with Show all N lines under them. */
export const FOLD_LINES = 30

/**
 * A fenced code block: scrolls sideways with an edge fade, and offers Wrap lines while a line is too long to fit.
 * A block of one line is a compact row (tight padding, its language at the row's end), so a one-line command doesn't
 * take three lines' height.
 * Its corner buttons show on hover or keyboard focus only (even with wrapping on), so they never hide the code for
 * good, and they fade out while text in the block is selected.
 * Wrap lines comes before Copy code in the DOM, so Tab reaches them in the order they sit, left to right.
 * A language Kothar knows is named in a quiet line at its top (`ts`), which the corner buttons sit in. Past FOLD_LINES
 * lines it shows only those, fading out, over Show all N lines; a block still streaming folds as it passes them, so it
 * stops growing there rather than jumping back when it ends.
 */
function CodeBlock({ text, language, ...props }: ComponentProps<'pre'> & { text: string; language?: string }) {
  const [ref, overflows] = useEdgeFade<HTMLPreElement>()
  const [wrap, setWrap] = useState(false)
  const [unfolded, setUnfolded] = useState(false)
  const lines = text.split('\n').length
  const folds = lines > FOLD_LINES
  const folded = folds && !unfolded
  const label = highlights(language) ? language : undefined
  // One line of code is one compact row: its language sits at the row's end, where the buttons show on hover, rather
  // than in a line of its own over it.
  const oneLine = lines === 1
  // Centred on a one-line block, in the label's line when there is one, else over the code's first line.
  const top = oneLine ? 'top-3' : label ? 'top-2' : 'top-6'
  // Lines measured in the pre's own line height (lh), so the fold opens and closes as one smooth height change.
  const height = folded ? `calc(${FOLD_LINES}lh + 16px)` : folds && !wrap ? `calc(${lines}lh + 40px)` : undefined
  // Folding a long block back from below its top brings its top into view, so the reader isn't left far past it.
  const fold = (e: MouseEvent<HTMLButtonElement>) => {
    const block = e.currentTarget.closest<HTMLElement>('.code-block')
    if (unfolded && block && block.getBoundingClientRect().top < 0) block.scrollIntoView({ block: 'start' })
    setUnfolded(!unfolded)
  }
  const { run, ran } = useReplyActions()
  const keys = useBindings().replyActions
  const command = run && shellCommandOf(language, text)
  const outcome = command && ran?.command === command ? ran.outcome : undefined
  const runs = useHighlight(text, language)
  const code = props.children
  const body = runs && isValidElement(code) ? cloneElement(code as ReactElement<{ children?: ReactNode }>, undefined, runNodes(runs)) : code
  return (
    <div
      ref={selectingRef}
      className="code-block relative"
      data-runs={command ? '' : undefined}
      data-labelled={label ? '' : undefined}
      data-one-line={oneLine || undefined}
      data-folded={folded || undefined}
    >
      {label && (
        <div className="code-label" data-code-label>
          {label}
        </div>
      )}
      {command && (
        <Hint text={`Ask the agent to run this${keys ? ` (${formatBinding(keys)})` : ''}`}>
          <button
            className={`absolute ${top} grid h-24 min-w-24 place-items-center rounded border bg-elevated text-muted shadow-floating transition-[opacity,background-color,color] duration-150 hover:bg-raised hover:text-text ${outcome ? 'px-6 text-sm' : COPY_REVEAL} ${overflows || wrap ? 'right-62' : 'right-34'}`}
            aria-label="Ask the agent to run this"
            {...{ [REPLY_ACTION]: '' }}
            onClick={() => run(command)}
          >
            {outcome ?? (
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                <path d="M3 1.8v8.4a.6.6 0 0 0 .9.5l6.6-4.2a.6.6 0 0 0 0-1L3.9 1.3a.6.6 0 0 0-.9.5Z" />
              </svg>
            )}
          </button>
        </Hint>
      )}
      {command && (
        <span role="status" className="sr-only">
          {outcome}
        </span>
      )}
      {(overflows || wrap) && (
        <Hint text="Wrap lines">
          <button
            className={`absolute ${top} right-34 grid size-24 place-items-center rounded border bg-elevated shadow-floating transition-[opacity,background-color,color] duration-150 hover:bg-raised hover:text-text ${wrap ? 'text-accent' : 'text-muted'} ${COPY_REVEAL}`}
            aria-label="Wrap lines"
            aria-pressed={wrap}
            onClick={() => setWrap(!wrap)}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8m1.5-1.6L7.9 12l1.6 1.6M2.5 12h3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </Hint>
      )}
      {text && <CopyButton text={text} label="Copy code" className={`absolute ${top} right-6 border bg-elevated shadow-floating`} />}
      <pre {...props} ref={ref} className="edge-fade" data-wrap={wrap || undefined} style={height ? { maxHeight: height } : undefined}>
        {body}
      </pre>
      {folds && (
        <button type="button" className="code-fold" aria-expanded={unfolded} onClick={fold}>
          {unfolded ? 'Show less' : `Show all ${lines} lines`}
        </button>
      )}
    </div>
  )
}

/** How many parsed texts are kept: a few long chats' worth of rows, so a row loaded again isn't parsed again. */
export const PARSED_KEPT = 600
const parsed = new Map<string, ReactElement>()

/** The parsed tree of a finished text, kept (least recently used goes first): parsing is the costly part of a row. */
function parsedText(text: string) {
  const kept = parsed.get(text)
  if (kept) {
    parsed.delete(text)
    parsed.set(text, kept)
    return kept
  }
  heldMath = false
  const tree = parse(text)
  if (heldMath) return tree
  parsed.set(text, tree)
  if (parsed.size > PARSED_KEPT) parsed.delete(parsed.keys().next().value!)
  return tree
}

/** The text as the parser should see it: math and picture paths rewritten (math.ts, image-paths.ts). */
const shown = (text: string) => mathText(imagePathText(text))

// What react-markdown's <Markdown> does, with its processor built once per plugin set (with or without KaTeX) rather
// than for every parse: a fresh one re-attaches every plugin each time, which was about a fifth of the parse cost of a
// streamed reply. Same parser, plugins and options, and the same tidy-up before React, so the output is identical.
const processors = new Map<typeof rehypeKatex | undefined, ReturnType<typeof processorWith>>()
let processorsMade = 0
const processorWith = (plugin: typeof rehypeKatex | undefined) =>
  unified()
    .use(remarkParse)
    .use(remarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypePluginsWith(plugin))
    .freeze()
const processorFor = (plugin: typeof rehypeKatex | undefined) => {
  let processor = processors.get(plugin)
  if (!processor) {
    processors.set(plugin, (processor = processorWith(plugin)))
    processorsMade++
  }
  return processor
}

type HastLike = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastLike[] }
// react-markdown's own pass: raw HTML stays text (agent output is untrusted), and every URL attribute goes through
// urlTransform.
const tidy = (node: HastLike) => {
  const children = node.children ?? []
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!
    if (child.type === 'raw') {
      children[i] = { type: 'text', value: child.value }
      continue
    }
    if (child.type === 'element' && child.properties) {
      for (const key in urlAttributes) {
        if (!Object.hasOwn(urlAttributes, key) || !Object.hasOwn(child.properties, key)) continue
        const test = urlAttributes[key]
        if (test === null || test!.includes(child.tagName!))
          child.properties[key] = urlTransform(String(child.properties[key] || ''), key)
      }
    }
    tidy(child)
  }
}

const parseShown = (text: string): ReactElement => {
  const processor = processorFor(katex.get())
  const tree = processor.runSync(processor.parse(text), text)
  tidy(tree as HastLike)
  return toJsxRuntime(tree as Parameters<typeof toJsxRuntime>[0], { Fragment, components: components as never, ignoreInvalidStyle: true, jsx, jsxs, passKeys: true, passNode: true })
}

/** How many Markdown processors were ever built: one per plugin set, however much is parsed (tests). */
export const markdownProcessorsMade = () => processorsMade

/** The same text through react-markdown's own <Markdown>, which builds a processor per call (tests compare the two). */
export const parseViaReactMarkdown = (text: string) =>
  ReactMarkdown({ remarkPlugins, rehypePlugins: rehypePluginsWith(katex.get()), components, urlTransform, children: shown(text) })
const parse = (text: string) => parseShown(shown(text))

/**
 * A reply still streaming, cut into blocks (markdown-blocks.ts): the finished ones keep their parse while it grows, so
 * each frame parses only the last. Code in that last block isn't syntax highlighted until the reply moves past it. Rewriting math reads a block's paragraphs, so it's done per block, except where
 * display math may run across blank lines ($$, \[), where the whole text is rewritten first.
 */
function Draft({ text, math }: { text: string; math: boolean }) {
  const whole = text.includes('$$') || text.includes('\\[')
  const blocks = draftBlocks(whole ? shown(text) : text)
  // The block still being typed hides a mark it opened but hasn't closed, so no raw ** flashes before the bold, and
  // what would change shape with the next characters (a lone #, a code fence not yet known to be one line or more).
  blocks[blocks.length - 1] = withoutOpenMarks(withoutUndecided(blocks.at(-1)!))
  // A block that was only that mark (a lone ` starting a line) leaves nothing to draw, and no break before it.
  if (blocks.length > 1 && !blocks.at(-1)!.trim()) blocks.pop()
  // The parser puts a line break between top-level blocks; one goes between the blocks here too.
  return blocks.map((block, i) => (
    <Fragment key={i}>
      {i > 0 && '\n'}
      <HoldHighlight value={i === blocks.length - 1}>
        <DraftBlock text={block} rewritten={whole} math={math} />
      </HoldHighlight>
    </Fragment>
  ))
}
// math: whether KaTeX is in, so a finished block drawn before it arrived draws again.
const DraftBlock = memo(function DraftBlock({ text, rewritten }: { text: string; rewritten: boolean; math: boolean }) {
  const ready = rewritten ? text : shown(text)
  return drawnTable(ready) ?? parseShown(ready)
})

/**
 * A table still streaming: a table has no blank line to cut at, so without this every row so far was parsed and drawn
 * again on every frame, and a 120-row table dropped two frames in three. Its head (the lines up to and with the
 * delimiter row) is parsed once, each finished row once on its own under the table's header and delimiter rows, and
 * only the row being typed every frame. They're put together exactly as the parse of the whole draws them: one <table>,
 * the head's <thead>, then a <tbody> of the rows, with the keys the whole parse gives (tr-0, tr-1…), so React reuses
 * every finished row as it is and keeps its DOM (and a selection in it). Anything that doesn't parse to that shape is
 * left to the whole parse (undefined).
 */
type TableHead = { fragment: ReactElement<{ children?: ReactNode }>; at: number; table: ReactElement<{ children?: ReactNode }>; rows: Map<string, ReactElement> }
/** How many table heads (and their rows) are kept: a few tables streaming at once, in a few chats. */
const TABLES_KEPT = 16
const tables = new Map<string, TableHead | null>()
let tableRowsParsed = 0

const childrenOf = (element: ReactElement<{ children?: ReactNode }>): ReactNode[] => {
  const children = element.props.children
  return Array.isArray(children) ? children : children === undefined ? [] : [children]
}
const isElement = (node: ReactNode, type: unknown): node is ReactElement<{ children?: ReactNode }> => isValidElement(node) && node.type === type

function tableHead(head: string): TableHead | null {
  // Parsed with KaTeX or without, so a head drawn before KaTeX arrived is parsed again once it has.
  const key = `${katex.get() ? 'k' : '-'}${head}`
  const kept = tables.get(key)
  if (kept !== undefined) {
    tables.delete(key)
    tables.set(key, kept)
    return kept
  }
  const fragment = parseShown(head) as ReactElement<{ children?: ReactNode }>
  const children = childrenOf(fragment)
  const at = children.findLastIndex((child) => typeof child !== 'string')
  const table = children[at]
  // The head must end in a table that has only its <thead> so far.
  const thead = isElement(table, components.table) ? childrenOf(table) : []
  const entry = thead.length === 1 && isElement(thead[0], 'thead') ? { fragment, at, table: table as ReactElement<{ children?: ReactNode }>, rows: new Map() } : null
  tables.set(key, entry)
  if (tables.size > TABLES_KEPT) tables.delete(tables.keys().next().value!)
  return entry
}

/** One body row, parsed under the table's header and delimiter rows, as the <tr> the whole parse draws at index i. */
function tableRow({ header, delimiter }: TableParts, row: string, i: number) {
  tableRowsParsed++
  const children = childrenOf(parseShown(`${header}\n${delimiter}\n${row}`) as ReactElement<{ children?: ReactNode }>)
  const table = children.length === 1 ? children[0] : undefined
  const parts = isElement(table, components.table) ? childrenOf(table) : []
  const body = parts.length === 2 && isElement(parts[1], 'tbody') ? childrenOf(parts[1]) : []
  return body.length === 1 && isElement(body[0], 'tr') ? cloneElement(body[0], { key: `tr-${i}` }) : undefined
}

function drawnTable(text: string): ReactElement | undefined {
  const parts = streamingTable(text)
  const head = parts && tableHead(parts.head)
  if (!parts || !head) return undefined
  const rows: ReactElement[] = []
  for (const [i, row] of parts.rows.entries()) {
    // Finished rows are kept by their place and text; the row being typed is parsed fresh each frame.
    const key = `${i}\n${row}`
    let drawn = head.rows.get(key)
    if (!drawn) {
      drawn = tableRow(parts, row, i)
      if (!drawn) return undefined
      head.rows.set(key, drawn)
    }
    rows.push(drawn)
  }
  if (parts.partial) {
    const drawn = tableRow(parts, parts.partial, rows.length)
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
export const tableRowsParsedCount = () => tableRowsParsed

/** How many parsed texts are kept now (tests). */
export const parsedCount = () => parsed.size
/** Tests: forgets every kept parse, so a test counts its own parses whatever ran before it. */
export const clearParsedForTests = () => parsed.clear()

/**
 * Rendered Markdown. Memoized: parsing is the costliest part of a transcript, and most texts never change. A finished
 * text's parse is also kept by its text, so a row let go of and loaded again on scroll draws without parsing. A
 * `draft` (a reply still streaming) is never kept: each of its states is seen once.
 */
export const Markdown = memo(function Markdown({ text, className, draft }: { text: string; className: string; draft?: boolean }) {
  // Draws again when KaTeX arrives; the parse itself asks for it on meeting a formula.
  const math = katex.use(false) !== undefined
  return <div className={`markdown ${className}`}>{draft ? <Draft text={text} math={math} /> : parsedText(text)}</div>
})
