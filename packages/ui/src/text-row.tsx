import { Fragment, type ComponentProps, type ElementType, type ReactNode } from 'react'
import { Hint, isCut } from './controls.tsx'
import { homeName, PathLabel } from './path-label.tsx'

/**
 * A row of text that can't run out of its box (DESIGN.md → Text that always fits). `before` (a chevron) and `after` (a
 * count, a switch) keep their size; the pieces of text between them share the rest: the name takes what it needs, a
 * preview or path the room left, on a line of its own once that's under a dozen letters.
 */
export function TextRow({ as: Tag = 'div', before, after, className = '', children, ...props }: {
  as?: ElementType
  before?: ReactNode
  after?: ReactNode
  className?: string
  children: ReactNode
} & Omit<ComponentProps<'div'>, 'children'>) {
  return (
    <Tag className={`flex min-w-0 items-center gap-8 ${className}`} {...props}>
      {before}
      <span className={PIECES}>{children}</span>
      {after}
    </Tag>
  )
}
// What gives way, and when it takes a line of its own, is in text-pieces (styles.css).
const PIECES = 'flex min-w-0 flex-1 flex-wrap items-baseline gap-x-8 gap-y-2 text-pieces'

const KINDS = {
  // What the row is: wraps between words, never cut.
  name: 'min-w-0 max-w-full wrap-break-word',
  // The same for something a person might copy (a tool's name), which wraps after its own _ - . and /.
  mono: 'min-w-0 max-w-full font-mono wrap-break-word',
  // Longer text of which one line shows: cut, and whole in a tooltip only while it is.
  preview: 'block min-w-0 truncate',
  // A short figure or word that's no use in part ("12 tools").
  value: 'max-w-full shrink-0 whitespace-nowrap tabular-nums',
}

type TextProps = Omit<ComponentProps<'span'>, 'children'> & { kind: keyof typeof KINDS; as?: ElementType; children: ReactNode }

/** Text in a row, by what it is; the kind decides whether it wraps, is cut or stays whole. className: size and colour only. */
export function Text({ kind, as: Tag = 'span', className = '', children, ...props }: TextProps) {
  const text = (
    <Tag className={`${KINDS[kind]} ${className}`} data-text={kind} {...props}>
      {kind === 'mono' && typeof children === 'string' ? breakable(children) : children}
    </Tag>
  )
  return kind === 'preview' ? (
    <Hint text={children} whenCut>
      {text}
    </Hint>
  ) : (
    text
  )
}

const breakable = (name: string) =>
  name.split(/(?<=[_\-./])(?![_\-./])/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ))

/**
 * A path in a row: from the home folder on, its folders shortened first so the file's name stays (PathLabel). While it's
 * shortened, the whole path is in its tooltip, on hover and on focus.
 */
export function PathText({ path, className = '' }: { path: string; className?: string }) {
  return (
    <Hint text={path} whenCut align="start">
      {/* A new path is a new element, so it's measured again even at the same width. */}
      <span key={path} ref={focusWhileCut} className={`flex min-w-0 max-w-full rounded-sm ${className}`} data-text="path">
        <PathLabel path={homeName(path)} className="max-w-full" />
      </span>
    </Hint>
  )
}

// A shortened path is a Tab stop, so its tooltip opens from the keyboard; one that fits isn't, as it has nothing more to
// say. One observer for all of them: it reads every size before it changes anything.
const cutObserver =
  typeof ResizeObserver === 'undefined'
    ? undefined
    : new ResizeObserver((entries) => {
        const cut = entries.map(({ target }) => isCut(target))
        entries.forEach(({ target }, i) => (cut[i] ? target.setAttribute('tabindex', '0') : target.removeAttribute('tabindex')))
      })
const focusWhileCut = (el: HTMLElement | null) => {
  if (!el) return
  cutObserver?.observe(el)
  return () => cutObserver?.unobserve(el)
}
