import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import type { ExtensionAction, ExtensionListItem, ExtensionMenuItem, ExtensionTone, ExtensionView } from '@kothar/extension-api'
import { Button, Chevron, confirm, COPIED_MS, CopyButton, escapeClaimed, Hint, SECTION_LABEL, Select, Switch, useEdgeFade, useEscCancels } from './controls.tsx'
import { useElapsed } from './elapsed.ts'
import { useHighlightLines } from './code-colours.ts'
import { HtmlFrame } from './html-frame.tsx'
import { Breadcrumb } from './extension-breadcrumb.tsx'
import { SortControl } from './extension-sort.tsx'
import { Search } from './extension-search.tsx'
import { Markdown } from './markdown.tsx'
import { Icicle, LoadingBox, MarkdownEditor } from './extension-viewer.tsx'
import { macPickers, pageUrl, useLinked, windowCoreUrl } from './connection.ts'
import { Dots } from './chat/parts.tsx'
import { Callout } from './banners.tsx'
import { DiffInPage, DiffView } from './diff-view.tsx'
import { extensionTabId, openPopup } from './panel-tab.ts'
import { PathLabel } from './path-label.tsx'
import { PanelIcon } from './panel-icons.tsx'
import { ROW_PRESSABLE } from './row-states.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { ActionsView, usableKeys } from './actions-list.tsx'
import { formatBinding } from './shortcuts.ts'
import { ExtensionIdContext } from './extension-id.ts'
import { useUnsent, useUnsentWhileDrawn } from './unsent-text.ts'
import { WordClamp } from './word-clamp.tsx'
import { useReorder } from './reorder.ts'
import { ContextMenu, MoreMenu } from './menu.tsx'
import { HeadingRenameContext, NameField, renameKeys } from './name-field.tsx'
import { Slider, SliderWarning, useSliderValue } from './slider.tsx'
import { WithMore } from './settings/rows.tsx'
import { reducedMotion } from './reduced-motion.ts'
import { revealLater } from './reveal.ts'
import { focusOpenComposer } from './composer-focus.ts'
import { BY_FINGER } from './layout.ts'
import type { ClientMessage, PanelPlace } from '@kothar/core/shared'
import { MarketplaceLinkContext, SettingsLinkContext } from './extension-links.ts'
import { FormSize } from './form-size.ts'
import { onPairedDevice } from './paired-device.ts'
import { deviceView } from './phone/device-view.ts'

// Still here for the files that load this one anyway (tests, Marketplace, Settings); launch code imports them from
// extension-links.ts.
export { MarketplaceLinkContext, SettingsLinkContext, whileStale } from './extension-links.ts'
export { Icicle } from './extension-viewer.tsx'

/**
 * Draws an extension's panel from the view tree its core side sends (ExtensionView in @kothar/extension-api), with
 * Kothar's own controls, so it matches every theme. Actions go back to the extension through `act`.
 */
export const TONES: Record<ExtensionTone, string> = {
  normal: 'text-text',
  muted: 'text-muted',
  faint: 'text-faint',
  accent: 'text-accent',
  success: 'text-green',
  warning: 'text-amber',
  error: 'text-red',
}
const DOTS: Record<ExtensionTone, string> = {
  normal: 'bg-text',
  muted: 'bg-muted',
  faint: 'bg-faint',
  accent: 'bg-accent',
  success: 'bg-green',
  warning: 'bg-amber',
  error: 'bg-red',
}
// A long badge (a branch name) is cut to the row's width, whole on hover, so it never pushes a narrow panel wider.
const BADGE = 'min-w-0 max-w-full truncate rounded-full px-8 py-2 text-xs font-normal'
// A badge's fill, by its tone: one that shows on every surface, a lifted card's --elevated included, where --raised is
// the card's own tone in the dark and the pill vanished (UI-08). Amber and red take their tinted fills, the rest the
// see-through ink wash.
const BADGE_FILLS: Partial<Record<ExtensionTone, string>> = { warning: 'bg-warning-bg', error: 'bg-error-bg' }
// How near the end a followed log counts as at the end, in pixels.
const FOLLOW_PX = 16
// A stack's gap, on DESIGN.md's grid: 4 and 8 inside a group, 12 between groups in a section, 20 between sections.
const GAPS: Record<string, string> = { tight: 'gap-4', normal: 'gap-8', relaxed: 'gap-12', loose: 'gap-20' }
// A stack's gap class; an unknown value (an extension built for another version) reads as normal.
const gapOf = (gap: string | undefined) => GAPS[gap ?? 'normal'] ?? GAPS.normal
const JUSTIFY = { start: 'justify-start', between: 'justify-between', end: 'justify-end' }
const ROW_WRAP_FINGER = { rowGap: 20 }
// A prose row's controls on touch: with a stack's 8 px between rows, one a line tall still sits 44 px from the next.
const PROSE_ROW_FINGER = { minHeight: 'calc(var(--control) - 8px)' }
// As tall as one line of Markdown (its 1.6 line height), so what's at the row's end is centred on the first line.
const PROSE_FIRST_LINE = { minHeight: '1.6em' }
const MAX_CODE_LINES = 400
// How long a search box waits after the last key before it sends.
export { SEARCH_VIEW_MS } from './extension-search.tsx'


/** Where a file an extension's file view shows is served (core.chatFile, a PDF); the core finds it in the chat's places. */
const windowChatFileUrl = (chatId: string, path: string) => pageUrl(windowCoreUrl(), `/chats/${encodeURIComponent(chatId)}/file`, path)

/** Where a picture in an extension's own folders is served (core.extensionFile); the core checks the path. */
const windowExtensionFileUrl = (extension: string, path: string) =>
  pageUrl(windowCoreUrl(), `/extensions/${encodeURIComponent(extension)}/files`, path)

type Act = (action: ExtensionAction) => void
// A view's children, drawn in order.
const nodes = (children: ExtensionView[], act: Act) => children.map((child, i) => <Node key={i} node={child} act={act} />)
// Opens the extension's own popup panel that a button, row or item names (its popup), if it names one.
const openOwnPopup = (extension: string | undefined, popup: string | undefined) => {
  if (popup && extension) openPopup(extensionTabId(extension, popup))
}
// Saves one of the extension's space settings, for a panel's switches and pickers.
type SetValue = (key: string, value: string | number | boolean) => void
const SetValueContext = createContext<SetValue | undefined>(undefined)
// Show in Finder for a text with reveal; the core checks the path (host.reveal's rule).
type Reveal = (path: string) => void
const RevealContext = createContext<Reveal | undefined>(undefined)

const SETTINGS_LINK = /^kothar:settings\/([^#]+)(?:#(.+))?$/
// A skill's id is what skillId makes of its name: lowercase letters, digits and dashes, nothing to decode. Anything
// else after skill/ isn't a link Kothar opens, so it stays plain text.
const MARKETPLACE_LINK = /^kothar:marketplace\/(?:tool|skill(?:\/([a-z0-9][a-z0-9-]{0,63}))?)$/

// What a kothar: link does here, when the window can open it: a Settings page, or the Marketplace (only ever opened on
// a page: a link can't install, switch or change anything). undefined for a web address, or where it can't be opened.
function useKotharLinks(): (url: string) => (() => void) | undefined {
  const open = useContext(SettingsLinkContext)
  const openMarket = useContext(MarketplaceLinkContext)
  return (url) => {
    const settings = url.match(SETTINGS_LINK)
    const market = url.match(MARKETPLACE_LINK)
    if (settings) return open && (() => open(settings[1]!, settings[2]))
    if (market) return openMarket && (() => openMarket(url.startsWith('kothar:marketplace/tool') ? 'tool' : 'skill', market[1]))
  }
}
const isKotharLink = (url: string) => url.startsWith('kothar:')

// small: a list row's link, in the row's smaller text.
function Link({ text, url, small = false }: { text: string; url: string; small?: boolean }) {
  const go = useKotharLinks()(url)
  const size = small ? ' text-xs' : ''
  if (isKotharLink(url)) {
    if (!go) return <span className={`w-fit text-muted${size}`}>{text}</span>
    return (
      <button type="button" className={`min-h-24 w-fit text-left text-accent hover:underline${size}`} data-link={url} onClick={go}>
        {text}
      </button>
    )
  }
  return (
    <a className={`w-fit min-w-0 max-w-full text-accent wrap-anywhere hover:underline${size}`} href={url} target="_blank" rel="noreferrer">
      {text}
    </a>
  )
}
// Inside a stack with a group name: its sections draw as soft filled cards, set apart by space, not by a line above.
const InGroupContext = createContext(false)
/** Drawn as a card in the chat, where the buttons that answer it are an approval card's size (AnswerRowContext). */
const InChatCardContext = createContext(false)
/** In a chat card's row of answers: one with a primary button, such as a plan's Approve. */
const AnswerRowContext = createContext(false)
const buttonSize = (answers: boolean) => (answers ? 'normal' : 'small')
// A grouped section's card: a faint fill that deepens under the pointer, rounded, with no line of its own.
const GROUPED_CARD = 'rounded-lg bg-raised/40 hover:bg-raised/80'
// A card's and a section's title line: the title, then its badges, wrapping as a whole.
const TITLE_ROW = 'flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2'
const BADGE_ROW = 'flex max-w-full min-w-0 flex-wrap items-center gap-4'
// Scrolls the panel's chat to the message at an entry of its log, for a quoted message.
type ShowMessage = (entry: number) => void
const ShowMessageContext = createContext<ShowMessage | undefined>(undefined)
// A quoted message longer than this is folded, with Show more.
const FOLD_CHARS = 600
const FOLD_LINES = 10

// The desktop app's picker for a button's pick, or undefined in a browser tab, where there's none. A file picker gives
// the first file chosen.
function pickerFor(kind: 'folder' | 'file'): ((title?: string) => Promise<string | null>) | undefined {
  const desktop = typeof window === 'undefined' ? undefined : macPickers()
  if (!desktop) return undefined
  if (kind === 'folder') return (title) => desktop.pickFolder(title)
  return async (title) => (await desktop.pickFiles(title))[0] ?? null
}

function RevealButton({ path }: { path: string }) {
  const reveal = useContext(RevealContext)
  if (!reveal) return null
  return (
    <Button size="small" variant="ghost" className="shrink-0" onClick={() => reveal(path)}>
      Show in Finder
    </Button>
  )
}

function SettingSwitch({ node }: { node: Extract<ExtensionView, { type: 'switch' }> }) {
  const set = useContext(SetValueContext)
  const label = node.label ?? node.setting
  const row = (
    <label className="flex min-w-0 items-center justify-between gap-12">
      <span className="min-w-0 wrap-break-word">{label}</span>
      <Switch
        label={label}
        checked={node.value === true}
        disabled={node.disabled || !set}
        onChange={(checked) => set?.(node.setting, checked)}
      />
    </label>
  )
  return <Hinted hint={fresh(node.hint, label)}>{row}</Hinted>
}

// A button drawn as an on/off switch (a button view's or a list row's, with switch): the one thing that toggles. Its
// clicks stay its own, so a row or header it sits in never opens or folds from it.
function ActionSwitch({
  label,
  on,
  hint,
  disabled,
  ask,
  toggle,
}: {
  label: string
  on: boolean
  hint?: string
  disabled?: boolean
  ask?: Parameters<typeof confirm>[0]
  toggle: () => void
}) {
  const control = (
    <span className="inline-flex shrink-0 items-center" data-action-switch onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <Switch
        label={label}
        checked={on}
        disabled={disabled}
        onChange={async () => {
          if (ask && !(await confirm(ask))) return
          toggle()
        }}
      />
    </span>
  )
  // It sits beside the row's or section's name, which is its label, so only a hint of its own shows on hover.
  const own = fresh(hint, label)
  return own ? <Hint text={own}>{control}</Hint> : control
}

// A stack with maxHeight: it scrolls inside past that height, fading at the top and bottom where there's more.
function ScrollStack({ node, act }: { node: Extract<ExtensionView, { type: 'stack' }>; act: Act }) {
  const [fade] = useEdgeFade<HTMLDivElement>('y')
  return (
    <div
      ref={fade}
      className={`edge-fade-y flex min-w-0 flex-col overflow-y-auto overscroll-contain ${gapOf(node.gap)}`}
      style={{ maxHeight: node.maxHeight }}
      data-max-height={node.maxHeight}
    >
      {nodes(node.children, act)}
    </div>
  )
}

function SettingPicker({ node }: { node: Extract<ExtensionView, { type: 'picker' }> }) {
  const set = useContext(SetValueContext)
  const label = node.label ?? node.setting
  const options = node.options ?? []
  const picked = options.find((o) => String(o.value) === String(node.value))
  return (
    <div className="flex min-w-0 items-center justify-between gap-12">
      <span className="min-w-0 wrap-break-word">{label}</span>
      <Select
        label={label}
        hint={node.hint}
        value={picked === undefined ? '' : String(picked.value)}
        options={options.map((o) => ({ value: String(o.value), label: o.label }))}
        disabled={node.disabled || !set}
        // A select's values may be numbers; send back the option's own value, not its string.
        onChange={(value) => {
          const option = options.find((o) => String(o.value) === value)
          if (option) set?.(node.setting, option.value)
        }}
      />
    </div>
  )
}

// A hint that says only what's already on screen (a button's own label, a badge's own text) is no hint: hovering it
// would repeat the label. Icon-only controls keep their name, as they show no label.
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const fresh = (hint: string | undefined, ...shown: (string | undefined)[]) =>
  hint && !shown.some((text) => text !== undefined && same(hint, text)) ? hint : undefined
// A button with its hint, unless the hint only repeats its label.
const withHint = (button: ReactElement, hint: string | undefined, label: string | undefined) => {
  const own = fresh(hint, label)
  return own ? <Hint text={own}>{button}</Hint> : button
}

function Hinted({ hint, children }: { hint?: string; children: ReactNode }) {
  return hint ? (
    <Hint text={hint} align="start">
      <span className="inline-flex w-fit min-w-0 max-w-full">{children}</span>
    </Hint>
  ) : (
    <>{children}</>
  )
}

const overflows = (el: Element) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1

/**
 * A row's tooltip on hover or focus: whatever of the row is cut short (its label, detail, description), whole, then its
 * hint. A row with neither shows none.
 */
function RowHint({ hint, children }: { hint?: string; children: ReactElement }) {
  const [cut, setCut] = useState<string[]>([])
  const measure = (e: { currentTarget: Element }) => {
    const parts = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row-label], [data-path], [data-detail], [data-detail-under], [data-description]')]
      .filter((el) => el.offsetParent !== null && (el.dataset.full !== undefined || [el, ...el.querySelectorAll('[data-path-dir], [data-path-name]')].some(overflows)))
      .map((el) => (el.dataset.full ?? el.textContent ?? '').replaceAll('\u200e', ''))
    if (parts.join('\n') !== cut.join('\n')) setCut(parts)
  }
  const text = cut.length ? (
    <span className="flex flex-col gap-2">
      {cut.map((part, i) => (
        <span key={i} className={i === 0 ? 'font-medium' : ''}>
          {part}
        </span>
      ))}
      {hint && <span className="text-muted">{hint}</span>}
    </span>
  ) : (
    hint
  )
  return (
    <Hint text={text} align="start" onPointerEnter={measure} onFocus={measure}>
      {children}
    </Hint>
  )
}

function Badges({ badges }: { badges?: ExtensionListItem['badges'] }) {
  return badges?.map((badge, i) => (
    <Hinted key={i} hint={fresh(badge.hint, badge.text)}>
      <span className={`${BADGE} ${BADGE_FILLS[badge.tone ?? 'muted'] ?? 'bg-wash'} ${TONES[badge.tone ?? 'muted']}`}>
        {badge.text}
      </span>
    </Hinted>
  ))
}

// The shared Callout (banners.tsx), for an extension's notice: busy swaps the tone's dot for the pulsing dots, and a
// new tone or busy is a new notice, keyed so it rises in again (styles.css notice-rise) instead of snapping.
function Notice({ node, act }: { node: Extract<ExtensionView, { type: 'notice' }>; act: Act }) {
  const words = (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-6">
      <span className="min-w-0 wrap-break-word">{node.text}</span>
      {node.since !== undefined && <Elapsed since={node.since} className="text-muted tabular-nums" />}
    </span>
  )
  return (
    <Callout
      key={`${node.tone}-${node.busy ? 'busy' : 'still'}`}
      data-notice
      tone={node.tone}
      dot={!node.busy}
      lead={node.busy ? <Dots label="Working" className="text-accent" /> : undefined}
      action={node.buttons?.length ? node.buttons.map((child, i) => <Node key={i} node={child} act={act} />) : undefined}
    >
      {node.hint ? <Hinted hint={fresh(node.hint, node.text)}>{words}</Hinted> : words}
    </Callout>
  )
}

// A number on a slider, as a row of its own (ExtensionView 'slider'): the label and its ⓘ, what's under it, then the
// slider and number at the right; its warning follows the thumb, and the value is sent only when a stop is picked.
function SliderRow({ node, act }: { node: Extract<ExtensionView, { type: 'slider' }>; act: Act }) {
  const [shown, setShown] = useSliderValue(node.value)
  return (
    <div className="flex min-w-0 flex-col gap-4" data-slider-row>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-16 gap-y-6">
        <div className="flex min-w-[min(140px,100%)] flex-1 flex-col gap-4">
          <span className="wrap-break-word">
            <WithMore text={node.label} more={node.hint} />
          </span>
          {node.under?.map((child, i) => <Node key={i} node={child} act={act} />)}
        </div>
        <Slider
          label={node.label}
          value={shown}
          min={node.min}
          max={node.max}
          steps={node.steps}
          disabled={node.disabled}
          onInput={setShown}
          onCommit={(value) => {
            setShown(value)
            if (value !== node.value) act({ name: node.action, value })
          }}
        />
      </div>
      <SliderWarning warn={node.warn} value={shown} />
    </div>
  )
}

// Its own component, so the shared clock redraws only this text.
function Elapsed({ since, className }: { since: number; className: string }) {
  return <span className={className}>{useElapsed(since)}</span>
}

function lineTone(line: string) {
  if (line.startsWith('+++') || line.startsWith('---')) return 'text-faint'
  if (line.startsWith('+')) return 'bg-green/10 text-green'
  if (line.startsWith('-')) return 'bg-red/10 text-red'
  if (line.startsWith('@@')) return 'text-accent'
  return 'text-muted'
}

type CodeNode = Extract<ExtensionView, { type: 'code' }>

function Code({ text, language, maxLines = MAX_CODE_LINES, follow, lineNumbers, fill, goTo }: Omit<CodeNode, 'type'>) {
  const trimmed = text.replace(/\n$/, '')
  const lines = trimmed.split('\n')
  const target = goTo && Math.min(Math.max(goTo.line, 1), lines.length) - 1
  const first = follow
    ? Math.max(lines.length - maxLines, 0)
    : target !== undefined && target >= maxLines
      ? Math.min(target - Math.floor(maxLines / 2), lines.length - maxLines)
      : 0
  const shown = lines.slice(first, first + maxLines)
  const cut = follow ? first : lines.length - first - shown.length
  const coloured = useHighlightLines(trimmed, language === 'diff' ? undefined : language)
  const gutter = String(first + shown.length).length
  const pre = useRef<HTMLPreElement>(null)
  // A followed log stays at its end as it grows, until the user scrolls up to read.
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    if (follow && atEnd.current && pre.current) pre.current.scrollTop = pre.current.scrollHeight
  }, [follow, text])
  const scrolledTo = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!goTo || target === undefined || scrolledTo.current === goTo.key) return
    scrolledTo.current = goTo.key
    pre.current?.querySelector<HTMLElement>('[data-goto]')?.scrollIntoView?.({ block: 'center' })
  }, [goTo, target])
  const onScroll = () => {
    const el = pre.current
    if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_PX
  }
  const more = cut > 0 && <div className="px-8 text-faint">{cut} {follow ? 'earlier' : 'more'} lines</div>
  return (
    <pre
      ref={pre}
      onScroll={follow ? onScroll : undefined}
      className={`scroll-inset scroll-inset-tight overflow-auto rounded border bg-bg py-6 font-mono text-xs leading-[1.5] ${fill ? 'min-h-0 flex-1' : 'max-h-480'}`}
      data-language={coloured ? language : undefined}
    >
      {follow && more}
      {!follow && first > 0 && <div className="px-8 text-faint">{first} earlier lines</div>}
      {shown.map((line, i) => (
        <div
          key={i}
          data-goto={first + i === target || undefined}
          className={`flex px-8 whitespace-pre ${first + i === target ? 'bg-accent/15 shadow-[inset_3px_0_0_var(--accent)]' : ''} ${language === 'diff' ? lineTone(line) : coloured ? 'text-text' : 'text-muted'}`}
        >
          {lineNumbers && (
            <span aria-hidden="true" className="mr-12 shrink-0 text-right text-faint select-none" style={{ width: `${gutter}ch` }}>
              {first + i + 1}
            </span>
          )}
          <span>
            {coloured
              ? coloured[first + i]!.map((run, j) => (
                  <span key={j} className={run.className}>
                    {run.text}
                  </span>
                ))
              : line}
            {!line && ' '}
          </span>
        </div>
      ))}
      {!follow && more}
    </pre>
  )
}

function Card({ node, act }: { node: Extract<ExtensionView, { type: 'card' }>; act: Act }) {
  const [open, setOpen] = useState(node.open ?? true)
  return (
    <div className="flex flex-col rounded-lg border bg-bg px-10 py-8 shadow-raised">
      {/* Wraps instead of cutting the title short: in a narrow panel the badges go to the next line. */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-4">
        <button
          className="group flex min-h-24 min-w-0 items-center gap-6 text-left font-semibold"
          aria-expanded={open}
          data-open={open || undefined}
          onClick={() => setOpen(!open)}
        >
          <Chevron />
          <span className="min-w-0 wrap-break-word">{node.title}</span>
        </button>
        <Badges badges={node.badges} />
      </div>
      {open && (
        <div className="flex flex-col gap-8 pt-8">
          {nodes(node.children, act)}
        </div>
      )}
    </div>
  )
}

// A flat part of a narrow panel: a header row that folds (its title wrapping, never cut), with its badges (such as a count and its ≈tokens) on the
// same line while they fit and under the title when they don't, then its children, with a line above.
function Section({ node, act }: { node: Extract<ExtensionView, { type: 'section' }>; act: Act }) {
  if (node.action) return <SectionCard node={node} action={node.action} act={act} />
  return <FoldingSection node={node} act={act} />
}

// What a summary card draws inside its button: text, badges and times, without hints of their own (the card has one).
const unhinted = (child: ExtensionView): ExtensionView =>
  child.type === 'text' || child.type === 'badge' || child.type === 'elapsed' ? { ...child, hint: undefined } : child

// A section that's one button: clicked anywhere, it sends its action and opens its popup. Its title wraps rather than
// being cut, and a › at the end of the title line says it opens something.
function SectionCard({ node, action, act }: { node: Extract<ExtensionView, { type: 'section' }>; action: ExtensionAction; act: Act }) {
  const extension = useContext(ExtensionIdContext)
  const grouped = useContext(InGroupContext)
  const button = (
    <button
      type="button"
      data-section-card
      aria-haspopup={node.popup ? 'dialog' : undefined}
      className={`flex w-full min-w-0 flex-col gap-4 text-left ${grouped ? `${GROUPED_CARD} px-8 py-8` : 'rounded px-6 py-4 hover:bg-raised/50'}`}
      onClick={() => {
        act(action)
        openOwnPopup(extension, node.popup)
      }}
    >
      <span className="flex min-w-0 items-start gap-6">
        <span className={TITLE_ROW}>
          <SectionTitle title={node.title} hint={node.hint} />
          {node.badges?.length ? (
            <span className={BADGE_ROW} data-badges>
              <Badges badges={node.badges.map((b) => ({ ...b, hint: undefined }))} />
            </span>
          ) : null}
        </span>
        <span aria-hidden="true" className="shrink-0 text-faint" data-opens>
          ›
        </span>
      </span>
      {node.children.length ? (
        <span className="flex min-w-0 flex-col gap-2">
          {node.children.map((child, i) => (
            <Node key={i} node={unhinted(child)} act={act} />
          ))}
        </span>
      ) : null}
    </button>
  )
  return (
    <section className={`flex min-w-0 flex-col ${grouped ? '' : 'border-t pt-4'}`} aria-label={node.title} data-section>
      {button}
    </section>
  )
}

// A card's title. Its hint, when it has one, is on the title alone (such as a whole name the title shortens), never
// over the whole card, and never one that repeats the title.
function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  const text = (
    <span className="min-w-0 font-semibold wrap-break-word" data-section-title>
      {title}
    </span>
  )
  const own = fresh(hint, title)
  return own ? (
    <Hint text={own} align="start">
      {text}
    </Hint>
  ) : (
    text
  )
}

// A named group of a tab: a quiet label close above its children, which sit 8 apart (gap, when given), each section a
// soft card. Space, not lines, sets one group apart from the next (the stack around it is loose).
function GroupStack({ node, act }: { node: Extract<ExtensionView, { type: 'stack' }>; act: Act }) {
  const id = useId()
  return (
    <section className="flex min-w-0 flex-col gap-8" aria-labelledby={id} data-group>
      <h3 id={id} className={`${SECTION_LABEL} min-w-0 px-8 wrap-break-word`}>
        {node.group}
      </h3>
      <InGroupContext.Provider value={true}>
        <div className={`flex min-w-0 flex-col ${gapOf(node.gap)}`}>
          {nodes(node.children, act)}
        </div>
      </InGroupContext.Provider>
    </section>
  )
}

// A section's goTo: a ref that scrolls its header into view once per new value. A ref callback runs when the node
// mounts and again whenever it's a new function, which here is when goTo changes, so no effect is needed.
function useGoTo(goTo: string | undefined) {
  const done = useRef<string | undefined>(undefined)
  return useMemo(
    () => (element: HTMLElement | null) => {
      if (!element || goTo === undefined || done.current === goTo) return
      done.current = goTo
      element.scrollIntoView?.({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' })
    },
    [goTo],
  )
}

// A file's section in a review (a section holding a diff): its header sticks while its diff scrolls by under it, on
// the popup's own colour, solid in Glass too (DESIGN.md, Glass), as a pull request review's file headers do.
const STUCK = { background: 'linear-gradient(var(--elevated, var(--panel)), var(--elevated, var(--panel))), var(--glass-base, var(--elevated, var(--panel)))' }

function FoldingSection({ node, act }: { node: Extract<ExtensionView, { type: 'section' }>; act: Act }) {
  const goTo = useGoTo(node.goTo)
  const grouped = useContext(InGroupContext)
  const reads = !grouped && node.children.some((child) => child.type === 'diff' && !child.fill)
  const [open, setOpen] = useState(node.open ?? true)
  // A redraw that changes open (a Collapse all) sets it, as the user's own folds do; one that doesn't leaves theirs.
  const [given, setGiven] = useState(node.open)
  if (given !== node.open) {
    setGiven(node.open)
    setOpen(node.open ?? true)
  }
  const title = (
    <button
      className="group flex min-h-24 max-w-full min-w-0 items-baseline gap-6 text-left font-semibold"
      aria-expanded={open}
      data-open={open || undefined}
      onClick={() => {
        setOpen(!open)
        if (node.fold) act({ name: node.fold, value: { key: node.key ?? node.title, open: !open } })
      }}
    >
      <Chevron />
      {/* Wraps rather than being cut: a name is never shown in part. */}
      <span className="min-w-0 wrap-break-word" data-section-title>
        {node.title}
      </span>
    </button>
  )
  return (
    <section
      ref={goTo}
      className={`flex min-w-0 scroll-mt-8 flex-col gap-4 ${grouped ? 'rounded-lg bg-raised/40 px-8 py-8' : 'border-t pt-8'} ${fills(node) ? 'min-h-0 flex-1' : ''}`}
      aria-label={node.title}
      data-section
    >
      <div className={`flex min-w-0 items-center gap-4 ${reads ? 'sticky top-0 z-10 py-4' : ''}`} style={reads ? STUCK : undefined} data-stuck={reads || undefined}>
        <span className={TITLE_ROW}>
          {fresh(node.hint, node.title) ? (
            <Hint text={node.hint} align="start">
              {title}
            </Hint>
          ) : (
            title
          )}
          {node.badges?.length ? (
            <span className={BADGE_ROW} data-badges>
              <Badges badges={node.badges} />
            </span>
          ) : null}
        </span>
        {node.buttons?.length ? (
          <span className="flex shrink-0 items-center gap-2" data-section-buttons>
            {node.buttons.map((child, i) => (
              <Node key={i} node={child} act={act} />
            ))}
          </span>
        ) : null}
      </div>
      {open && (
        <div className={`flex min-w-0 flex-col gap-6 pt-4 ${fills(node) ? 'min-h-0 flex-1' : ''}`}>
          {/* A section inside this one is drawn as usual, not as another card of the group. */}
          <InGroupContext.Provider value={false}>
            <DiffInPage.Provider value={reads}>{nodes(node.children, act)}</DiffInPage.Provider>
          </InGroupContext.Provider>
        </div>
      )}
    </section>
  )
}

// Why a picking button or menu entry is disabled in a browser tab.
export const NEEDS_DESKTOP = 'Needs the desktop app'

// How long after a press a button the new view drops still hands focus on: the view comes back from the core in well
// under this (a chat card waits for it up to 8 s, note-view.tsx), and the user has moved on long before it.
const HAND_ON_MS = 10_000

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * A form a press drew in the button's place (Edit → its fields, Choose steps → its switches and note): what the keyboard
 * goes to, so the next key types into it and Esc reaches its cancel. The first of the run of controls that weren't on
 * screen at the press and end in the new form's first field (the steps' switches drawn above Choose steps' note); none
 * when no new form is there, and then the hand-on goes on as before.
 */
function firstOfNewForm(scope: HTMLElement, had: WeakSet<Element>) {
  const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest('[inert]'))
  let at = all.findIndex((el) => !had.has(el) && !!el.closest('form'))
  if (at < 0) return undefined
  while (at > 0 && !had.has(all[at - 1]!)) at--
  return all[at]
}

let endWatch: (() => void) | undefined
// The button being watched: a form it opens hands focus back to it, even where the click left focus on the page (Safari).
let watched: HTMLElement | undefined

/**
 * After a press: if the new view drops the button (Approve, as a plan card turns Approved) while it had focus, or while
 * focus was on the page (Safari doesn't focus a clicked button), the next key would go nowhere and Tab would start over
 * at the sidebar. A button of the same name drawn again in the same card or panel (the card back with an error under it)
 * takes it; else the panel itself, or in the chat the message box. Never once the user has put focus somewhere else,
 * never while the button is still there, not when the popup it was in has closed (it hands focus back itself), and
 * never to another chat's box (one opened since).
 *
 * Nothing runs while nothing changes: it looks again only in the frame after the button's line of holders up to the
 * page gains or loses a child (the button dropped, a card drawn anew, a closing confirm leaving the page), and stops
 * when focus goes elsewhere or after HAND_ON_MS. Those holders' own children only, not everything below them: a reply
 * streaming in the chat wakes it once per new message, not per word. One press is watched at a time.
 *
 * A chat card is inert while it waits for the answer, and Chrome drops focus to the page then. If the answer keeps the
 * button, it takes focus back once the card takes input again (inert going on and off a holder wakes the watch too),
 * unless a popup or sheet now covers it or another chat is open. An answer slower than HAND_ON_MS: the card takes input
 * again by itself first (note-view.tsx), and that hands focus back. With a ring only if it had one as it was pressed
 * (by keyboard), where the browser lets us say.
 */
function handFocusOnIfGone(button: HTMLElement) {
  endWatch?.()
  watched = button
  const panel = button.closest<HTMLElement>(PANEL)
  // Where a button of the same name is looked for: the nearest of its old holders still on screen, within its card or
  // panel (a view drawn again replaces the holders closest to the button).
  const outer = button.closest<HTMLElement>('[data-note-view]') ?? panel
  const holders: HTMLElement[] = []
  for (let el = button.parentElement; el && outer?.contains(el); el = el.parentElement) holders.push(el)
  const label = button.textContent
  // The open chat's message box as the button was pressed: another chat's box (one opened since) never takes it.
  const box = document.querySelector('[data-composer] textarea')
  const dialog = button.closest('[role=dialog], [role=alertdialog]')
  // The row whose own button this is (Processes → Stop): once that row has gone, a button of the same name is another
  // row's, and a second Enter there would stop that one too, so it doesn't take focus.
  const ownRow = button.closest('[data-row-actions]')?.closest('li')
  const lost = () => !document.activeElement || document.activeElement === document.body
  const ring = button.matches(':focus-visible')
  // What could take focus as it was pressed: a form drawn in the button's place is told apart from what was there.
  const had = new WeakSet(outer ? outer.querySelectorAll(FOCUSABLE) : [])
  // Back on the button once nothing holds it off: not while it or its card is inert or it's disabled, nor under a popup.
  const takesFocus = () =>
    !button.closest('[inert]') &&
    !(button as HTMLButtonElement).disabled &&
    ![...document.querySelectorAll('[role=dialog], [role=alertdialog]')].some((d) => !d.contains(button) && d.getAttribute('data-state') !== 'closed')
  // Still where the press left it: on the button, the page, or a confirm that's closing.
  const waiting = (active: Element | null) => active === button || lost() || !!active?.closest('[data-state="closed"]')
  let frame = 0
  const watchHolders = () => {
    observer.disconnect()
    observer.observe(button, { attributeFilter: ['disabled'] })
    for (let el = button.parentElement; el; el = el.parentElement) observer.observe(el, { childList: true, attributeFilter: ['inert'] })
  }
  const check = () => {
    frame = 0
    if (button.isConnected) {
      if (!waiting(document.activeElement)) end()
      else if (held && lost() && takesFocus() && box === document.querySelector('[data-composer] textarea')) {
        end()
        button.focus({ preventScroll: true, focusVisible: ring } as FocusOptions)
      }
      // Moved to new holders without being dropped: watch those.
      else watchHolders()
      return
    }
    end()
    if (!lost() || (dialog && !dialog.isConnected)) return
    const scope = holders.find((el) => el.isConnected)
    const again = scope && (!ownRow || ownRow.isConnected) ? [...scope.querySelectorAll<HTMLButtonElement>('button:not([disabled])')].find((b) => b.textContent === label) : undefined
    const opened = scope && firstOfNewForm(scope, had)
    // A row's own button, where the pressed one was a row's extra button (Processes → Stop): the row it acted on.
    const row = scope?.closest('li')?.querySelector<HTMLElement>('button[data-row]:not([disabled])')
    if (opened) opened.focus({ preventScroll: true, focusVisible: ring } as FocusOptions)
    else if (again) again.focus({ preventScroll: true })
    else if (row) row.focus({ preventScroll: true, focusVisible: ring } as FocusOptions)
    else if (panel?.isConnected) focusPanel(panel)
    else if (box?.isConnected) focusOpenComposer()
  }
  // A frame later, as before: the view and any closing confirm have settled and handed focus where they hand it.
  const soon = () => {
    if (!frame) frame = requestAnimationFrame(check)
  }
  // Whether the card has waited (been inert) since the press: only then is focus on the page its doing, not the user's.
  let held = false
  const observer = new MutationObserver((records) => {
    if (records.some((r) => r.attributeName === 'inert')) held = true
    soon()
  })
  // The user putting focus somewhere else ends it at once (focus falling to the page fires no focusin).
  const moved = (e: FocusEvent) => {
    if (!waiting(e.target as Element)) end()
  }
  const timer = setTimeout(() => end(), HAND_ON_MS)
  function end() {
    observer.disconnect()
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    clearTimeout(timer)
    document.removeEventListener('focusin', moved, true)
    if (endWatch === end) endWatch = undefined
    if (watched === button) watched = undefined
  }
  endWatch = end
  watchHolders()
  document.addEventListener('focusin', moved, true)
  soon()
}

// A button: asks first or picks a path where it says to, then sends its action, then opens a popup where it says to.
// variant: overrides the node's own.
function ViewButton({ node, act, variant }: { node: Extract<ExtensionView, { type: 'button' }>; act: Act; variant?: 'ghost' }) {
  const extension = useContext(ExtensionIdContext)
  const size = buttonSize(useContext(AnswerRowContext))
  const pick = node.pick && pickerFor(node.pick.kind)
  if (node.switch)
    return (
      <ActionSwitch label={node.label} on={node.pressed === true} hint={node.hint} disabled={node.disabled} ask={node.confirm} toggle={() => act(node.action)} />
    )
  // A disabled button gets no pointer events, so a span takes the hover.
  if (node.pick && !pick) {
    return (
      <Hint text={NEEDS_DESKTOP}>
        <span className="inline-flex w-fit" tabIndex={0} data-needs-desktop>
          <Button variant={variant ?? (node.variant === 'primary' ? 'primary' : node.variant === 'ghost' ? 'ghost' : 'default')} size={size} disabled>
            {node.label}
          </Button>
        </span>
      </Hint>
    )
  }
  // A label of symbols only (‹, ›) says nothing to a screen reader: its hint names it, and it gets a square target.
  const glyph = !/[\p{L}\p{N}]/u.test(node.label)
  // An icon button: the icon alone, its label naming it for screen readers and, without a hint, on hover.
  if (node.icon && !node.pick) {
    const iconButton = (
      <Button
        variant="ghost"
        size="icon"
        className={`grid shrink-0 place-items-center ${node.pressed === undefined ? '' : TOGGLE}`}
        aria-label={node.label}
        aria-pressed={node.pressed}
        disabled={node.disabled}
        data-icon-button={node.icon}
        onClick={async (e) => {
          const pressed = e.currentTarget
          if (node.confirm && !(await confirm(node.confirm))) return
          act(node.action)
          handFocusOnIfGone(pressed)
          openOwnPopup(extension, node.popup)
        }}
      >
        <PanelIcon icon={node.icon} title={node.label} />
      </Button>
    )
    const keys = usableKeys(node.keys)
    return <Hint text={`${node.hint ?? node.label}${keys ? ` (${formatBinding(keys)})` : ''}`}>{iconButton}</Hint>
  }
  const button = (
    <Button
      variant={variant ?? (node.variant === 'primary' ? 'primary' : node.variant === 'ghost' ? 'ghost' : 'default')}
      size={size}
      disabled={node.disabled}
      {...(glyph && { className: 'min-w-24', ...(node.hint && { 'aria-label': node.hint }) })}
      onClick={async (e) => {
        const pressed = e.currentTarget
        if (node.confirm && !(await confirm(node.confirm))) return
        if (!pick) act(node.action)
        else {
          const path = await pick(node.pick!.title)
          if (!path) return
          act({ name: node.action.name, value: path })
        }
        handFocusOnIfGone(pressed)
        openOwnPopup(extension, node.popup)
      }}
    >
      {node.label}
    </Button>
  )
  return withHint(button, node.hint, node.label)
}

// The arrows move along a list's rows; up from the first goes back to a search box above it.
// The rows' own buttons (not a row's extra button, which Tab reaches): the arrows move between them.
const ROW_BUTTONS = ':scope > li button[data-row]'
function moveAlong(e: KeyboardEvent<HTMLUListElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(ROW_BUTTONS)]
  const at = rows.indexOf(document.activeElement as HTMLButtonElement)
  if (at < 0) return
  e.preventDefault()
  const next = rows[at + (e.key === 'ArrowDown' ? 1 : -1)]
  if (next) return next.focus()
  if (e.key === 'ArrowUp') e.currentTarget.closest('[data-split-side]')?.querySelector<HTMLInputElement>('input[type=search]')?.focus()
}

/**
 * Text with some ranges highlighted ([start, end), as an extension sends them for a search match). Ranges are clamped to
 * the text, sorted, and an overlap is cut, so anything an extension sends draws the text whole and in order.
 */
export function Marked({ text, marks }: { text: string; marks?: [number, number][] }) {
  if (!marks?.length) return <>{text}</>
  const parts: ReactNode[] = []
  let at = 0
  const ranges = marks
    .filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]))
    .map(([a, b]) => [Math.max(0, Math.floor(a)), Math.min(text.length, Math.floor(b))] as const)
    .sort((x, y) => x[0] - y[0])
  for (const [from, to] of ranges) {
    const start = Math.max(from, at)
    if (to <= start) continue
    if (start > at) parts.push(text.slice(at, start))
    parts.push(
      <mark key={start} className="rounded-sm bg-accent/25 text-inherit">
        {text.slice(start, to)}
      </mark>,
    )
    at = to
  }
  if (at < text.length) parts.push(text.slice(at))
  return <>{parts}</>
}

function List({ node, act }: { node: Extract<ExtensionView, { type: 'list' }>; act: Act }) {
  const extension = useContext(ExtensionIdContext)
  const reorder = useReorder(
    node.items.map((item) => item.key),
    (order) => node.reorder && act({ name: node.reorder, value: order }),
  )
  const [renaming, setRenaming] = useState<string | undefined>(undefined)
  // The row whose field just closed: its button takes focus back as it's drawn again.
  const refocus = useRef<string | undefined>(undefined)
  const linkOf = useKotharLinks()
  const endRename = (key: string, text?: string) => {
    refocus.current = key
    setRenaming(undefined)
    if (text !== undefined && node.rename) act({ name: node.rename, value: { key, text: text.trim() } })
  }
  if (!node.items.length) return node.empty ? <p className="text-sm text-faint">{node.empty}</p> : null
  const byKey = new Map(node.items.map((item) => [item.key, item]))
  const items = node.reorder ? reorder.order.flatMap((key) => (byKey.has(key) ? [byKey.get(key)!] : [])) : node.items
  // A row renamed in place (list.rename): its key while its field is open.
  const canRename = (item: ExtensionListItem) => !!node.rename && !!item.rename
  const grouped = !!node.grouped
  const list = (
    <ul
      className={`@container flex flex-col ${grouped ? 'relative isolate max-w-[480px]' : ''}`}
      aria-label={node.label}
      onKeyDown={moveAlong}
      ref={node.reorder ? reorder.list : undefined}
      data-grouped={grouped || undefined}
    >
      {/* A grouped list's one hover wash, gliding from row to row under the whole row, name to switch. */}
      {grouped && <HoverGlide />}
      {items.map((item, place) => {
        // Label and badges share the first line (the badges wrap under it when the row is narrow); the excerpt and the
        // description sit below. Nothing in a row keeps its width, so a long text is cut or wrapped, never pushed past
        // the row's end over the buttons after it.
        const renameable = canRename(item)
        const body = (
          <>
            {item.dot && <span className={`size-7 shrink-0 self-start mt-7 rounded-full ${DOTS[item.dot]}`} data-tone={item.dot} />}
            <span className="flex min-w-0 flex-1 flex-col gap-2">
              {/* A path's row stays one line, its folders giving way, unless the list is narrow: then its badges wrap under it. */}
              <span
                className={`flex min-w-0 items-center gap-x-8 gap-y-4 ${item.oneLine ? '' : item.path ? '@max-[360px]:flex-wrap' : 'flex-wrap'} ${renameable ? pencilRoom(item) : ''}`}
                data-row-head
              >
                {item.path ? (
                  <PathLabel path={item.label} className="max-w-full" />
                ) : item.oneLine ? (
                  <WordClamp text={item.label} />
                ) : (
                  <span
                    className={`min-w-0 max-w-full ${item.mono ? 'font-mono text-xs wrap-anywhere' : 'wrap-break-word'}`}
                    data-row-label
                  >
                    <Marked text={item.label} marks={item.marks} />
                  </span>
                )}
                {item.badges?.length ? (
                  <span className={`flex min-w-0 items-center gap-4 ${item.path ? 'shrink-0' : 'flex-wrap'}`} data-badges>
                    <Badges badges={item.badges} />
                  </span>
                ) : null}
              </span>
              {item.detail && item.since === undefined && !item.oneLine && (
                <span className="hidden min-w-0 truncate text-xs text-faint @max-[360px]:block" data-detail-under>
                  {item.detail}
                </span>
              )}
              {item.excerpt && (
                <span className="min-w-0 truncate text-xs text-muted" data-excerpt>
                  <Marked text={item.excerpt.text} marks={item.excerpt.marks} />
                </span>
              )}
              {item.description && (
                <span className="line-clamp-2 min-w-0 text-sm text-muted wrap-break-word" data-description>
                  {item.description}
                </span>
              )}
            </span>
            {item.since !== undefined ? (
              <Elapsed since={item.since} className={`shrink-0 self-start mt-2 font-mono text-xs text-faint ${renameable ? UNDER_PENCIL : ''}`} />
            ) : (
              item.detail &&
              (item.oneLine ? (
                <span className={`shrink-0 whitespace-nowrap text-xs text-faint tabular-nums ${renameable ? UNDER_PENCIL : ''}`} data-detail>
                  {item.detail}
                </span>
              ) : (
                <span
                  className={`max-w-[30%] shrink self-start mt-2 truncate text-xs text-faint @max-[360px]:hidden ${renameable ? UNDER_PENCIL : 'min-w-0'}`}
                  data-detail
                >
                  {item.detail}
                </span>
              ))
            )}
          </>
        )
        const row = 'flex w-full min-w-0 items-center gap-8 rounded px-6 py-4 text-left'
        // A row with url follows it instead of sending its action; one this window can't open is plain, as a link is.
        const go = item.url === undefined ? undefined : linkOf(item.url)
        const actions = item.button || item.link
        const li = (
          // A prose row in a narrow list puts its actions under the text instead of beside it, so the text keeps the width.
          // A switch stays at the row's end: it's narrow, and a switch on a line of its own reads as a row of its own.
          <li
            key={item.key}
            className={`flex min-w-0 items-start gap-8 ${grouped ? GROUPED_ROW : ''} ${renameable ? 'group/listrow' : ''} ${item.wrap && actions && !item.button?.switch ? '@max-[360px]:flex-col @max-[360px]:items-stretch @max-[360px]:gap-0' : ''} ${reorder.dragging === item.key ? 'rounded bg-raised shadow-raised' : ''}`}
            style={node.reorder ? reorder.style(item.key, place) : undefined}
            onKeyDown={node.reorder ? reorder.onKeyDown(item.key) : undefined}
            data-dragging={reorder.dragging === item.key || undefined}
            {...(grouped && GLIDE_ROW)}
          >
            {node.reorder && (
              // The grip it's dragged by, always shown so the rows read as movable; quiet until it's pointed at. Out of
              // the tab order: the row's own ⌥↑ / ⌥↓ move it from the keyboard.
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Move ${item.label}`}
                className="-mr-4 flex min-h-[calc(1lh+8px)] w-16 shrink-0 cursor-grab touch-none items-center justify-center text-faint hover:text-muted active:cursor-grabbing"
                data-grip
                onKeyDown={reorder.onKeyDown(item.key)}
                {...reorder.grip(item.key)}
              >
                <PanelIcon icon="grip" title="Move" />
              </button>
            )}
            <div className={`flex min-w-0 flex-1 flex-col ${renameable ? 'relative' : ''}`}>
              {/* The hint goes on the row itself, so a row with one still takes the full width. */}
              {renaming === item.key && renameable ? (
                <RenameField item={item} end={(text) => endRename(item.key, text)} />
              ) : (
              <RowHint hint={fresh(item.hint, item.label, item.description, item.detail)}>
                {(item.url === undefined ? item.action : go) ? (
                  <button
                    data-row
                    data-link={item.url}
                    className={`${row} ${grouped ? ROW_PRESSED : ROW_PRESSABLE} ${renameable ? ROW_WASH_WITH_PENCIL : ''}`}
                    aria-pressed={item.selected ?? undefined}
                    aria-haspopup={item.popup ? 'dialog' : undefined}
                    aria-keyshortcuts={[node.reorder && 'Alt+ArrowUp Alt+ArrowDown', renameable && 'F2'].filter(Boolean).join(' ') || undefined}
                    ref={(el) => {
                      if (!el || refocus.current !== item.key) return
                      refocus.current = undefined
                      el.focus({ preventScroll: true })
                    }}
                    onClick={() => {
                      if (go) return go()
                      act(item.action!)
                      openOwnPopup(extension, item.popup)
                    }}
                    {...(renameable && renameKeys<HTMLButtonElement>(() => setRenaming(item.key)))}
                  >
                    {body}
                  </button>
                ) : (
                  <div className={fresh(item.hint, item.label, item.description, item.detail) ? `${row} cursor-help` : row}>{body}</div>
                )}
              </RowHint>
              )}
              {renameable && renaming !== item.key && <Pencil label={item.label} rename={() => setRenaming(item.key)} />}
            </div>
            {actions && (
              // As tall as the row's first line with its padding (py-4), and centred in it, so a switch or button lines
              // up with the name's first line at any text size, however many lines the name wraps to.
              <span className="flex min-h-[calc(1lh+8px)] shrink-0 items-center gap-8" data-row-actions>
                {item.button && <RowButton button={item.button} act={act} />}
                {item.link && <Link text={item.link.text} url={item.link.url} small />}
              </span>
            )}
          </li>
        )
        return renameable ? (
          <RowMenu key={item.key} rename={() => setRenaming(item.key)}>
            {li}
          </RowMenu>
        ) : (
          li
        )
      })}
    </ul>
  )
  if (!node.reorder) return list
  return (
    <>
      {list}
      {/* Where a moved row landed, said once to a screen reader. */}
      <span className="sr-only" aria-live="polite" data-reorder-said>
        {reorder.said}
      </span>
    </>
  )
}

// A grouped list's row (list.grouped), as in a Settings group: room at its end so the switch never touches the wash's
// edge, and a hairline above it (not the first), inset to where the text starts. The lines on either side of the row
// under the pointer fade, as the wash covers that row.
const GROUPED_ROW = [
  'relative py-2 pr-6',
  'before:pointer-events-none before:absolute before:top-0 before:right-6 before:left-6 before:h-px before:bg-border',
  'before:transition-opacity before:duration-150 before:ease-out motion-reduce:before:transition-none',
  'first-of-type:before:hidden hover:before:opacity-0 [&:hover+li]:before:opacity-0',
].join(' ')
// The open row's look without the row's own hover wash: a grouped list's HoverGlide draws that.
const ROW_PRESSED = ROW_PRESSABLE.split(' ')
  .filter((name) => !name.startsWith('hover:'))
  .join(' ')

// A renameable row (list.rename) shows its Rename pencil where its time is, on hover and on keyboard focus, so the pencil
// takes no width of its own: the time fades out under it, and back when the pointer leaves. Keyboard focus only
// (:focus-visible), as a sidebar row's ⋯, so a clicked row doesn't keep it up. A time is at least as wide as the pencil
// reaches (20 + the row's 6); a row with none there keeps that room at the end of its first line, always, so the pencil
// never covers a word and the text never moves.
const PENCIL_SHOWN = 'group-hover/listrow:opacity-100 group-has-[:focus-visible]/listrow:opacity-100'
const UNDER_PENCIL = 'min-w-20 text-right transition-opacity duration-120 ease-out motion-reduce:transition-none group-hover/listrow:opacity-0 group-has-[:focus-visible]/listrow:opacity-0'
const pencilRoom = (item: ExtensionListItem) =>
  item.since !== undefined || (item.detail && item.oneLine) ? '' : item.detail ? '@max-[360px]:pr-22' : 'pr-22'
// The row keeps its hover wash while the pointer is on its pencil, which sits over the row but isn't part of its button.
const ROW_WASH_WITH_PENCIL = 'group-hover/listrow:not-aria-pressed:bg-raised/50'

/** A row's Rename pencil, over its time at the row's end; it opens the row's field and never jumps to the row. */
function Pencil({ label, rename }: { label: string; rename: () => void }) {
  return (
    <span className="pointer-events-none absolute top-0 right-2 flex h-[calc(1lh+8px)] items-center" data-row-pencil>
      <Hint text="Rename">
        <Button
          size="icon"
          variant="ghost"
          className={`pointer-events-auto text-faint opacity-0 transition-opacity duration-120 ease-out hover:text-text focus-visible:opacity-100 motion-reduce:transition-none ${PENCIL_SHOWN}`}
          aria-label={`Rename ${label}`}
          onClick={rename}
        >
          <PanelIcon icon="pencil" title="Rename" />
        </Button>
      </Hint>
    </span>
  )
}

/** A right-click on a renameable row (the shared ContextMenu): Rename, which opens its field as the pencil does. */
function RowMenu({ rename, children }: { rename: () => void; children: ReactElement }) {
  return (
    <ContextMenu label="Row" items={[{ label: 'Rename', run: rename, focuses: true }]} data={{ 'data-row-menu': '' }}>
      {children}
    </ContextMenu>
  )
}

/**
 * A list row's label as the shared name field (name-field.tsx), renaming it in place (ExtensionListItem.rename),
 * the row's own words greyed in it while empty. Enter, or clicking away, saves what's typed ('' goes back to the row's
 * own words); Esc puts the row back unchanged.
 */
function RenameField({ item, end }: { item: ExtensionListItem; end: (text?: string) => void }) {
  return (
    <div className="flex w-full min-w-0 items-center gap-8 py-2 pr-6 pl-2" data-row-rename>
      <NameField
        label={`Rename ${item.label}`}
        initial={item.rename?.value ?? ''}
        placeholder={item.rename?.placeholder}
        emptySaves
        done={(text) => end(text)}
        cancel={() => end()}
      />
      {item.detail && (
        <span className="shrink-0 whitespace-nowrap text-xs text-faint tabular-nums" data-detail>
          {item.detail}
        </span>
      )}
    </div>
  )
}

// An icon toggle (a button with pressed): a faint outline while off, the accent colour on a tinted ground while on.
const TOGGLE = 'text-faint not-aria-pressed:opacity-45 hover:opacity-100 focus-visible:opacity-100 aria-pressed:bg-accent/15 aria-pressed:text-accent hover:aria-pressed:text-accent'

function RowButton({ button, act }: { button: NonNullable<ExtensionListItem['button']>; act: Act }) {
  if (button.switch) return <ActionSwitch label={button.label} on={button.pressed === true} hint={button.hint} toggle={() => act(button.action)} />
  const control = button.icon ? (
    <Button
      size="icon"
      variant="ghost"
      className={`grid shrink-0 place-items-center ${button.pressed === undefined ? '' : TOGGLE}`}
      aria-label={button.label}
      aria-pressed={button.pressed}
      data-icon-button={button.icon}
      onClick={(e) => {
        act(button.action)
        handFocusOnIfGone(e.currentTarget)
      }}
    >
      <PanelIcon icon={button.icon} title={button.label} />
    </Button>
  ) : (
    <Button
      size="small"
      variant="ghost"
      className="shrink-0"
      aria-pressed={button.pressed}
      onClick={(e) => {
        act(button.action)
        handFocusOnIfGone(e.currentTarget)
      }}
    >
      {button.label}
    </Button>
  )
  const hint = button.icon ? (button.hint ?? button.label) : fresh(button.hint, button.label)
  return hint ? <Hint text={hint}>{control}</Hint> : control
}

type FormNode = Extract<ExtensionView, { type: 'form' }>

// What holds a view: a dock, a tab, a popup or a Settings page.
const PANEL = '[data-dock], [role=tabpanel], [role=dialog], aside'

// Moves focus to the panel itself, for when what opened a cancelled form is gone; it takes focus without a Tab stop.
function focusPanel(panel: HTMLElement) {
  if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1
  panel.focus({ preventScroll: true })
}

const startOf = (node: FormNode) => Object.fromEntries(node.fields.map((f) => [f.name, f.value ?? '']))

// Fields keep what's typed until submit; a form with a new key or new starting values starts over.
function Form({ node, act }: { node: FormNode; act: Act }) {
  const start = JSON.stringify([node.key, startOf(node)])
  const [typed, setTyped] = useState<{ start: string; values: Record<string, string> }>({ start, values: startOf(node) })
  const values = typed.start === start ? typed.values : startOf(node)
  // A field's error hides once it's typed in, until a new set of errors comes.
  const errors = JSON.stringify([node.error, node.fields.map((f) => f.error)])
  const [edited, setEdited] = useState<{ errors: string; names: string[] }>({ errors, names: [] })
  const editedNames = edited.errors === errors ? edited.names : []
  const set = (name: string, text: string) => {
    setTyped({ start, values: { ...values, [name]: text } })
    if (!editedNames.includes(name)) setEdited({ errors, names: [...editedNames, name] })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setSent({ start, errors, values: JSON.stringify(values) })
    act({ name: node.submit.action, value: values })
  }
  const dirty = JSON.stringify(values) !== JSON.stringify(startOf(node))
  // Submitted as it stands, it's the extension's now, unless that answers with an error to put right.
  const [sent, setSent] = useState<{ start: string; errors: string; values: string }>()
  const unsent = dirty && !(sent?.start === start && sent.errors === errors && sent.values === JSON.stringify(values))
  const markUnsent = useUnsentWhileDrawn()
  const cancel = node.cancel
  // How the form was cancelled: from inside it (its focus is the form's to hand back), or from a confirm.
  const cancelled = useRef<'inside' | 'outside'>(undefined)
  const formNode = useRef<HTMLFormElement | null>(null)
  const leave = () => {
    if (!cancel) return
    cancelled.current = formNode.current?.parentElement?.contains(document.activeElement) ? 'inside' : 'outside'
    act(cancel.action)
  }
  // Esc anywhere in what the form was drawn with (Choose steps' switches above its note) does what its cancel does.
  const ref = useEscCancels<HTMLFormElement>(leave, { active: !!cancel, dirty, ask: cancel?.confirm ?? 'Discard what you typed?', around: true })
  // What opened it: where focus was, or the button just pressed where the click left focus on the page (Safari).
  const [opener] = useState(() =>
    typeof document === 'undefined' ? null : document.activeElement && document.activeElement !== document.body ? (document.activeElement as HTMLElement) : (watched ?? null),
  )
  useEffect(() => {
    formNode.current = ref.current
    const panel = ref.current?.closest<HTMLElement>(PANEL)
    // Outside a dialog nothing else hears Esc for the form, so it claims the key itself, on its holder (where the
    // switches drawn beside it are too), before the dock's own Esc or the chat's stop. In a dialog Radix asks first.
    const holder = ref.current?.parentElement
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) escapeClaimed(e)
    }
    holder?.addEventListener('keydown', onEscape)
    // Where the button that opened it is looked for once the view is drawn again without the form: the nearest of the
    // form's holders still on screen, within its card or panel, as the hand-on looks (Edit drawn anew is a new button).
    const outer = ref.current?.closest<HTMLElement>('[data-note-view]') ?? panel
    const holders: HTMLElement[] = []
    for (let el = ref.current?.parentElement; el && outer?.contains(el); el = el.parentElement) holders.push(el)
    const label = opener && opener !== document.body ? opener.textContent : null
    return () => {
      holder?.removeEventListener('keydown', onEscape)
      const how = cancelled.current
      if (!how || !outer) return
      const lost = () => !document.activeElement || document.activeElement === document.body
      const restore = (always: boolean) => {
        // The window can be gone before the later look comes.
        if (typeof document === 'undefined') return
        if (!always && !lost()) return
        const again = (opener?.isConnected ? opener : undefined) ??
          (label ? [...(holders.find((el) => el.isConnected)?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])].find((b) => b.textContent === label) : undefined)
        if (again && !again.closest('[inert]')) again.focus()
        if ((document.activeElement !== again || lost()) && panel?.isConnected) focusPanel(panel)
      }
      // Again once a confirm that asked first has closed and handed focus back to the field that's gone.
      setTimeout(() => restore(how === 'inside'), 0)
      setTimeout(() => restore(false), 250)
    }
  }, [opener, ref])
  // Esc is heard on the form's holder (above).
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    // In a multi-line box Enter adds a line, so ⌘Enter (Ctrl+Enter off a Mac) submits, as the diff's comment box does.
    // A one-line field already submits on Enter, the browser's own way.
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing && e.target instanceof HTMLTextAreaElement) {
      e.preventDefault()
      e.currentTarget.requestSubmit()
      return
    }
  }
  const back = async () => {
    if (!cancel) return
    if (dirty && cancel.confirm && !(await confirm(cancel.confirm))) return
    leave()
  }
  const id = useId()
  // Full size in a chat card, and where the form is the page's one thing to do (FormSize).
  const inCard = useContext(InChatCardContext)
  const pageSize = useContext(FormSize)
  const size = inCard ? buttonSize(true) : pageSize
  return (
    <form ref={ref} className="flex min-w-0 flex-col gap-8" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      {unsent && <span hidden ref={markUnsent} />}
      {node.fields.map((field) => {
        const error = editedNames.includes(field.name) ? undefined : field.error
        const errorId = `${id}-${field.name}-error`
        const shared = {
          'aria-label': field.label,
          'aria-invalid': error ? true : undefined,
          'aria-describedby': error ? errorId : undefined,
          value: values[field.name] ?? '',
          placeholder: field.placeholder,
          spellCheck: false,
          // Once, when the form first shows: drawing it again doesn't take the cursor back.
          autoFocus: field.autofocus,
          onChange: (e: { target: { value: string } }) => set(field.name, e.target.value),
        }
        const mono = field.mono ? 'font-mono' : ''
        const invalid = error ? 'border-red focus:border-red' : ''
        return (
          <label key={field.name} className="flex min-w-0 flex-col gap-4">
            <span className="text-sm text-muted">{field.label}</span>
            {(field.rows ?? 1) > 1 ? (
              <textarea
                className={`min-h-96 resize-y px-8 py-6 text-sm leading-[1.5] focus:border-accent ${mono} ${invalid}`}
                rows={field.rows}
                {...shared}
              />
            ) : (
              <input className={`min-w-0 text-sm ${mono} ${invalid}`} {...shared} />
            )}
            {/* A field's hint is what to type and what happens to it: on screen under the field, not on hover. */}
            {field.hint && (
              <span className="text-xs text-faint wrap-break-word" data-field-hint>
                {field.hint}
              </span>
            )}
            {error && (
              <span id={errorId} role="alert" className="text-sm text-red" data-field-error>
                {error}
              </span>
            )}
          </label>
        )
      })}
      {node.error && (
        <p role="alert" className="text-sm text-red wrap-break-word" data-form-error>
          {node.error}
        </p>
      )}
      <div className="flex items-center gap-8">
        <Button size={size} variant="primary">
          {node.submit.label}
        </Button>
        {cancel && (
          <Button type="button" size={size} variant="ghost" onClick={() => void back()}>
            {cancel.label}
          </Button>
        )}
      </div>
    </form>
  )
}

type SplitNode = Extract<ExtensionView, { type: 'split' }>

// Side by side once there's room; when narrow, one pane at a time if open is set, else the side above main.
function Split({ node, act }: { node: SplitNode; act: Act }) {
  // Back shows the side while the item stays open, until a row is picked or open changes.
  const [list, setList] = useState({ open: node.open, shown: false })
  const listShown = list.open === node.open && list.shown
  const pane = node.open === undefined ? undefined : node.open && !listShown ? 'main' : 'side'
  const narrowHidden = '@max-[559px]:hidden'
  const backTo = headingOf(node.side)
  const main = useRef<HTMLDivElement>(null)
  useKeptScroll(main, useContext(ExtensionIdContext), node.main, pane !== 'side')
  return (
    <div className="@container flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-20 @min-[560px]:flex-row" data-split data-pane={pane}>
        <div
          data-split-side
          className={`flex min-h-0 min-w-0 flex-col gap-8 @min-[560px]:w-240 @min-[560px]:shrink-0 @min-[560px]:overflow-y-auto @min-[560px]:border-r @min-[560px]:pr-16 ${pane === 'main' ? narrowHidden : ''} ${pane === 'side' ? 'overflow-y-auto' : ''}`}
          onClickCapture={(e) => {
            if ((e.target as Element).closest?.('button[data-row]')) setList({ open: node.open, shown: false })
          }}
        >
          <Node node={node.side} act={act} />
        </div>
        <div ref={main} className={`flex min-h-0 min-w-0 flex-1 flex-col gap-12 @min-[560px]:overflow-y-auto ${pane === 'side' ? narrowHidden : ''}`} data-split-main>
          {pane === 'main' && (
            <Button
              type="button"
              size="small"
              variant="ghost"
              className="w-fit shrink-0 @min-[560px]:hidden"
              aria-label={backTo ? `Back to ${backTo}` : 'Back'}
              data-split-back
              onClick={() => {
                setList({ open: node.open, shown: true })
                if (node.back) act(node.back)
              }}
            >
              ‹ {backTo ?? 'Back'}
            </Button>
          )}
          <Node node={node.main} act={act} />
        </div>
      </div>
    </div>
  )
}

// The side's first heading, if short, to name Back after: "‹ All research".
function headingOf(view: ExtensionView): string | undefined {
  if (view.type === 'heading') return view.text.length <= 24 ? view.text : undefined
  if (view.type !== 'stack' && view.type !== 'row') return undefined
  for (const child of view.children) {
    const found = headingOf(child)
    if (found !== undefined) return found
  }
  return undefined
}

// Where each split's main column was left, by its extension and what it shows: a report opened again (the popup
// reopened, or Report after Evidence) comes back where it was read to.
const keptScroll = new Map<string, number>()
const KEPT_MAX = 50

function hashOf(text: string) {
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = (hash * 33 + text.charCodeAt(i)) | 0
  return hash.toString(36)
}

// What scrolls el: itself in a wide split, else the popup or panel around it.
function scrollerOf(el: HTMLElement): HTMLElement | undefined {
  for (let at: HTMLElement | null = el; at; at = at.parentElement) {
    if (['auto', 'scroll'].includes(getComputedStyle(at).overflowY)) return at
  }
  return undefined
}

/** Keeps el's scroller where it was left whenever what's shown in it comes back; only while it shows main. */
function useKeptScroll(el: { current: HTMLElement | null }, extension: string | undefined, view: ExtensionView, showing: boolean) {
  const key = useMemo(() => `${extension ?? ''}:${hashOf(JSON.stringify(view))}`, [extension, view])
  useLayoutEffect(() => {
    const scroller = el.current && showing ? scrollerOf(el.current) : undefined
    if (!scroller) return
    const kept = keptScroll.get(key)
    if (kept !== undefined) scroller.scrollTop = kept
    const save = () => {
      keptScroll.delete(key)
      keptScroll.set(key, scroller.scrollTop)
      if (keptScroll.size > KEPT_MAX) keptScroll.delete(keptScroll.keys().next().value!)
    }
    scroller.addEventListener('scroll', save, { passive: true })
    return () => scroller.removeEventListener('scroll', save)
  }, [el, key, showing])
}

type SegmentedNode = Extract<ExtensionView, { type: 'segmented' }>

// One option chosen of a few, for switching or filtering a view; drawn like Settings' segmented control.
function Segmented({ node, act }: { node: SegmentedNode; act: Act }) {
  return (
    <div
      role="group"
      aria-label={node.label}
      className="flex w-fit max-w-full min-w-0 flex-wrap gap-2 rounded border bg-bg p-2 shadow-sunken"
      data-segmented
    >
      {node.options.map((option) => {
        const pressed = option.value === node.value
        const button = (
          <button
            key={option.value}
            type="button"
            aria-pressed={pressed}
            disabled={option.disabled}
            className="h-24 min-w-0 truncate rounded-sm px-10 text-sm text-muted transition-[background-color,color] enabled:hover:text-text disabled:text-faint aria-pressed:bg-raised aria-pressed:text-text aria-pressed:shadow-raised"
            onClick={() => {
              if (!pressed) act({ name: node.action, value: option.value })
            }}
          >
            {option.label}
          </button>
        )
        return option.hint ? (
          <Hint key={option.value} text={option.hint}>
            {button}
          </Hint>
        ) : (
          button
        )
      })}
    </div>
  )
}

/**
 * A heading; with rename, the name of what the panel shows, renamed in place (INTERACTIONS.md [30]): F2 on it, a
 * double-click (its click does nothing else), or a menu entry with its rename turns it into the shared NameField, as
 * big and bold as the heading. Enter or Esc puts focus back on the heading; clicking away leaves it where it went.
 */
function Heading({ node, act }: { node: Extract<ExtensionView, { type: 'heading' }>; act: Act }) {
  const panel = useContext(HeadingRenameContext)
  const refocus = useRef(false)
  const action = node.rename
  if (!action || !panel) {
    return (
      <Hinted hint={node.hint}>
        <h3 className="font-semibold">{node.text}</h3>
      </Hinted>
    )
  }
  if (panel.open === action) {
    // Enter and Esc close the field while it still has focus; a click away has already moved it.
    const end = (name?: string) => {
      refocus.current = document.activeElement?.hasAttribute('data-name-field') ?? false
      panel.stop()
      if (name !== undefined) act({ name: action, value: name })
    }
    return (
      <h3 className="flex min-w-0 flex-1 font-semibold" data-heading-rename>
        <NameField
          label={`Rename ${node.text}`}
          initial={node.text}
          className="-mx-4 h-[calc(1lh+4px)] text-[length:inherit] font-semibold"
          done={(name) => end(name)}
          cancel={() => end()}
        />
      </h3>
    )
  }
  return (
    <Hinted hint={node.hint}>
      <h3
        tabIndex={0}
        aria-keyshortcuts="F2"
        className="cursor-default rounded-sm font-semibold"
        data-heading-renamable
        ref={(el) => {
          if (!el || !refocus.current) return
          refocus.current = false
          el.focus({ preventScroll: true })
        }}
        {...renameKeys<HTMLHeadingElement>(() => panel.start(action), undefined, true)}
      >
        {node.text}
      </h3>
    </Hinted>
  )
}

// A ⋯ and its entries, in the shared searchable Actions list (menu.tsx MoreMenu): each entry acts as a button does,
// asking first or picking a path where it says to.
function ViewMenu({ node, act }: { node: Extract<ExtensionView, { type: 'menu' }>; act: Act }) {
  const headings = useContext(HeadingRenameContext)
  const extension = useContext(ExtensionIdContext)
  const entries = node.items.filter((item): item is Exclude<ExtensionMenuItem, { type: 'divider' }> => !('type' in item))
  if (!entries.length) return null
  const run = async (item: (typeof entries)[number]) => {
    if (item.rename !== undefined) return headings?.start(item.rename)
    if (item.confirm && !(await confirm(item.confirm))) return
    if (!item.pick) act(item.action)
    else {
      const path = await pickerFor(item.pick.kind)?.(item.pick.title)
      if (!path) return
      act({ name: item.action.name, value: path })
    }
    openOwnPopup(extension, item.popup)
  }
  const ticks = entries.some((item) => item.checked !== undefined)
  return (
    <MoreMenu
      label={node.label}
      hint={node.label}
      items={entries.map((item) => {
        const picks = !item.pick || !!pickerFor(item.pick.kind)
        return {
          label: item.label,
          run: () => void run(item),
          // Rename opens a field in place, so the closing list leaves focus there.
          ...(item.rename !== undefined && { focuses: true }),
          ...(item.danger && { danger: true }),
          ...(ticks && { checked: !!item.checked }),
          ...(!picks ? { disabled: NEEDS_DESKTOP } : item.disabled ? { disabled: fresh(item.hint, item.label) ?? true } : {}),
          ...(picks && !item.disabled && fresh(item.hint, item.label) && { hint: fresh(item.hint, item.label) }),
        }
      })}
    />
  )
}

// A labelled button that copies text, saying for a moment whether it worked.
function CopyText({ node }: { node: Extract<ExtensionView, { type: 'copy' }> }) {
  const [result, setResult] = useState<'Copied' | 'Couldn’t copy'>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    let copied = true
    try {
      await navigator.clipboard.writeText(node.text)
    } catch {
      copied = false
    }
    setResult(copied ? 'Copied' : 'Couldn’t copy')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setResult(undefined), COPIED_MS)
  }
  const button = (
    <Button size="small" variant="ghost" onClick={() => void copy()} aria-live="polite">
      {result ?? node.label}
    </Button>
  )
  return withHint(button, node.hint, node.label)
}

// Saves text as a file through the browser's own download.
function downloadText(text: string, filename: string, mimeType = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  // The download has its own copy by now.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

// An html frame without a height takes the room it's given, so the stacks around it grow to give it that room.
const fills = (node: ExtensionView): boolean =>
  node.type === 'html'
    ? node.height === undefined
    : node.type === 'file'
      ? true
      : node.type === 'code' || node.type === 'diff'
      ? node.fill === true
      : (node.type === 'stack' || node.type === 'section') && node.children.some(fills)

// A file shown as it is (a PDF in the window's own viewer), served from its chat's places; other kinds have no preview.
function FileView({ node }: { node: Extract<ExtensionView, { type: 'file' }> }) {
  if (!/\.pdf$/i.test(node.path)) return <p className="py-16 text-center text-muted">No preview for this kind of file.</p>
  return <iframe src={windowChatFileUrl(node.chat, node.path)} title={node.label} className="min-h-320 w-full flex-1 rounded border bg-[white]" />
}

function Row({ node, act }: { node: Extract<ExtensionView, { type: 'row' }>; act: Act }) {
  const answers = useContext(InChatCardContext) && node.children.some((child) => child.type === 'button' && child.variant === 'primary')
  const [first, ...rest] = node.children
  // Prose with something at the row's end (a plan's step and its status): the prose wraps in the room that's left, and
  // the rest stays on its first line. Wrapping the row instead put the status on a line of its own under a long step.
  if (node.justify === 'between' && first?.type === 'markdown' && rest.length)
    return (
      <div className="flex min-w-0 items-start gap-8" style={BY_FINGER && rest.some((child) => child.type === 'button') ? PROSE_ROW_FINGER : undefined} data-prose-row>
        <div className="min-w-0 flex-1">
          <Node node={first} act={act} />
        </div>
        <div className="flex shrink-0 items-center gap-8" style={PROSE_FIRST_LINE}>
          {nodes(rest, act)}
        </div>
      </div>
    )
  return (
    // A search box in a row (beside a sort) takes the room the rest leave.
    // On touch, lines that wrap sit 44 px apart centre to centre, so a 24 px button's finger square stays its own.
    <div style={BY_FINGER ? ROW_WRAP_FINGER : undefined} className={`flex min-w-0 flex-wrap items-center gap-8 ${JUSTIFY[node.justify ?? 'start']} [&>[data-search]]:min-w-160 [&>[data-search]]:flex-1`}>
      <AnswerRowContext.Provider value={answers}>{nodes(node.children, act)}</AnswerRowContext.Provider>
    </div>
  )
}

function Node({ node, act }: { node: ExtensionView; act: Act }): ReactNode {
  switch (node.type) {
    case 'stack':
      if (node.maxHeight) return <ScrollStack node={node} act={act} />
      if (node.group) return <GroupStack node={node} act={act} />
      return (
        <div className={`flex min-w-0 flex-col ${gapOf(node.gap)} ${fills(node) ? 'flex-1' : ''}`}>
          {nodes(node.children, act)}
        </div>
      )
    case 'row':
      return <Row node={node} act={act} />
    case 'heading':
      return <Heading node={node} act={act} />
    case 'text': {
      const text = (
        <Hinted hint={node.hint}>
          <span
            className={`min-w-0 ${TONES[node.tone ?? 'normal']} ${node.mono ? 'font-mono text-xs wrap-anywhere' : 'wrap-break-word'} ${node.small ? 'text-sm' : ''}`}
          >
            {node.text}
          </span>
        </Hinted>
      )
      if (!node.copy && !node.reveal) return text
      return (
        <div className="flex min-w-0 items-center gap-4">
          {text}
          {node.copy && <CopyButton text={node.text} label={`Copy ${node.text}`} />}
          {node.reveal && <RevealButton path={node.text} />}
        </div>
      )
    }
    case 'badge':
      return <Badges badges={[node]} />
    case 'notice':
      return <Notice node={node} act={act} />
    case 'slider':
      return <SliderRow node={node} act={act} />
    case 'elapsed':
      return (
        <Hinted hint={node.hint}>
          <Elapsed
            since={node.since}
            className={`${TONES[node.tone ?? 'normal']} ${node.mono ? 'font-mono text-xs' : ''} ${node.small ? 'text-sm' : ''}`}
          />
        </Hinted>
      )
    case 'button':
      return <ViewButton node={node} act={act} />
    case 'section':
      return <Section node={node} act={act} />
    case 'diff':
      return <DiffView node={node} act={act} />
    case 'link':
      return <Link text={node.text} url={node.url} />
    case 'list':
      return <List node={node} act={act} />
    case 'code':
      return (
        <Code
          text={node.text}
          language={node.language}
          maxLines={node.maxLines}
          follow={node.follow}
          lineNumbers={node.lineNumbers}
          fill={node.fill}
          goTo={node.goTo}
        />
      )
    case 'markdown':
      return <Markdown text={node.text} className="min-w-0 text-body leading-[1.6]" />
    case 'card':
      return <Card node={node} act={act} />
    case 'divider':
      return <hr className="border-border" />
    case 'empty':
      if (!node.title && !node.action) return <p className="text-sm text-faint">{node.text}</p>
      return (
        <div className="flex min-w-0 flex-col items-start gap-4" data-empty>
          {node.title && <p className="text-sm font-medium text-muted">{node.title}</p>}
          <p className="text-sm text-faint">{node.text}</p>
          {node.action && (
            <div className="-ml-8 pt-4">
              <ViewButton node={node.action} act={act} variant="ghost" />
            </div>
          )}
        </div>
      )
    case 'segmented':
      return <Segmented node={node} act={act} />
    case 'sort':
      return <SortControl node={node} act={act} />
    case 'form':
      return <Form node={node} act={act} />
    case 'switch':
      return <SettingSwitch node={node} />
    case 'picker':
      return <SettingPicker node={node} />
    case 'split':
      return <Split node={node} act={act} />
    case 'search':
      return <Search node={node} act={act} />
    case 'editor':
      return <Editor node={node} act={act} />
    case 'html':
      return (
        <HtmlFrame
          html={node.html}
          label={node.label}
          web={node.web}
          height={node.height}
          theme={node.theme}
          libraries={node.libraries}
          onError={node.errors ? (error) => act({ name: node.errors!, value: error }) : undefined}
          onSend={node.send ? (text) => act({ name: node.send!, value: text }) : undefined}
        />
      )
    case 'file':
      return <FileView node={node} />
    case 'icicle':
      return <Icicle node={node} act={act} />
    case 'breadcrumb':
      return <Breadcrumb node={node} act={act} />
    case 'message':
      return <QuotedMessage node={node} act={act} />
    case 'menu':
      return <ViewMenu node={node} act={act} />
    case 'actions':
      return <ActionsView node={node} act={act} />
    case 'copy':
      return <CopyText node={node} />
    case 'download': {
      const button = (
        <Button size="small" variant="ghost" onClick={() => downloadText(node.text, node.filename, node.mimeType)}>
          {node.label}
        </Button>
      )
      return withHint(button, node.hint, node.label)
    }
    default:
      return null
  }
}

const shortTime = (iso: string) => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return { short: '', full: '' }
  const today = date.toDateString() === new Date().toDateString()
  const short = today
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return { short, full: date.toLocaleString() }
}

// Clicks on the message's own controls (a link, a code block's Copy, its buttons) or a text selection don't jump.
const jumpsFrom = (target: EventTarget) =>
  !(target as Element).closest?.('a,button,input,textarea,[role="button"]') && !window.getSelection()?.toString()

function QuotedMessage({ node, act }: { node: Extract<ExtensionView, { type: 'message' }>; act: Act }) {
  const show = useContext(ShowMessageContext)
  const [open, setOpen] = useState(false)
  const long = node.text.length > FOLD_CHARS || node.text.split('\n').length > FOLD_LINES
  const folded = long && !open
  const { short, full } = shortTime(node.at)
  const head = (
    <span className="flex min-w-0 items-baseline gap-6">
      <span className="min-w-0 truncate font-medium">{node.author}</span>
      {short && (
        <time className="shrink-0 text-xs text-faint" dateTime={node.at}>
          {short}
        </time>
      )}
    </span>
  )
  return (
    <article
      className={`flex min-w-0 flex-col gap-4 rounded-lg border bg-bg px-10 py-8 ${show ? 'cursor-pointer transition-colors hover:bg-hover' : ''}`}
      data-quoted-entry={node.entry}
      onClick={show ? (e) => jumpsFrom(e.target) && show(node.entry) : undefined}
    >
      <div className="flex min-w-0 items-center gap-4">
        {show ? (
          <Hint text={node.hint ?? full} align="start">
            <button
              type="button"
              className="-mx-4 flex min-w-0 flex-1 rounded px-4 text-left"
              aria-label={`Show ${node.author}'s message${short ? ` from ${short}` : ''} in the chat`}
              onClick={() => show(node.entry)}
            >
              {head}
            </button>
          </Hint>
        ) : (
          <Hint text={full} align="start">
            <div className="flex min-w-0 flex-1">{head}</div>
          </Hint>
        )}
        {node.buttons?.map((child, i) => (
          <Node key={i} node={child} act={act} />
        ))}
      </div>
      <div className={folded ? 'relative max-h-[180px] overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]' : ''}>
        <Markdown text={node.text} className="min-w-0 text-body leading-[1.6]" />
      </div>
      {long && (
        <button
          type="button"
          className="w-fit rounded text-sm text-accent hover:underline"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </article>
  )
}

function Editor({ node, act }: { node: Extract<ExtensionView, { type: 'editor' }>; act: Act }) {
  const extension = useContext(ExtensionIdContext)
  const onTyping = useUnsent()
  const files = node.files && extension ? { folder: node.files, url: (path: string) => windowExtensionFileUrl(extension, path) } : undefined
  return (
    <MarkdownEditor
      docKey={node.key}
      text={node.text}
      label={node.label}
      placeholder={node.placeholder}
      autofocus={node.autofocus}
      completions={node.completions}
      jump={node.jump}
      files={files}
      onPaste={files && node.paste ? (picture) => act({ name: node.paste!, key: node.key, value: picture }) : undefined}
      onKeep={node.keep ? (theirs) => act({ name: node.keep!, key: node.key, value: theirs }) : undefined}
      onChange={(text) => act({ name: node.change, key: node.key, value: text })}
      onTyping={onTyping}
      onLink={node.links ? (target) => act({ name: node.links!, value: target }) : undefined}
      onTag={node.tags ? (tag) => act({ name: node.tags!, value: tag }) : undefined}
      width={node.width}
      size={node.size}
      fenced={node.fenced}
    />
  )
}

// extension: whose view it is, for pictures read from its folders (an editor's files); without it they stay text.
// showMessage: scrolls the chat the panel belongs to, for a quoted message; without it, a quote doesn't jump.
// name: the panel's, for "Couldn't show <name>." retry: asks the core to draw it again.
// chatCard: it's a card in the chat, so the buttons that answer it are as big as an approval card's.
type ViewerProps = {
  view?: ExtensionView
  error?: string
  act?: Act
  set?: SetValue
  reveal?: Reveal
  extension?: string
  showMessage?: ShowMessage
  name?: string
  retry?: () => void
  chatCard?: boolean
  /** A panel's view: retry, act, set, reveal and showMessage go to the core for it, unless given. */
  panel?: { chatId: string; id: string; place: PanelPlace; send: (m: ClientMessage) => void }
}

// How long a panel may take to draw before it shows it's loading, so a quick one never flashes.
export const LOADING_DELAY_MS = 150
// How long before it says the view hasn't come. It may still: whenever it does, it draws in the message's place.
export const NO_ANSWER_MS = 10_000

// Nothing for a moment, then the quiet dots where the view will draw, then that it hasn't answered. Only time connected
// to the core counts: a view that can't arrive isn't late. Keyed by the view it waits for, so the next one starts afresh.
function Loading({ name, retry }: Pick<ViewerProps, 'name' | 'retry'>) {
  const linked = useLinked()
  const [asked, setAsked] = useState(0)
  const [late, setLate] = useState(0)
  useEffect(() => {
    const timers = [setTimeout(() => setLate(1), LOADING_DELAY_MS)]
    if (linked) timers.push(setTimeout(() => setLate(2), NO_ANSWER_MS))
    return () => {
      timers.forEach(clearTimeout)
      setLate(0)
    }
  }, [linked, asked])
  const again = () => {
    setAsked(asked + 1)
    retry!()
  }
  return (
    <>
      {/* On the page before its words come, or a screen reader doesn't read them out. */}
      <span className="sr-only" role="status">
        {asked > 0 && late < 2 && 'Trying again…'}
      </span>
      {late > 1 ? (
        <NotShown name={name} retry={retry && again} />
      ) : (
        <LoadingBox>
          {late > 0 && (
            <span aria-hidden="true" data-loading-dots>
              <Dots label="Loading" className="text-faint" />
            </span>
          )}
        </LoadingBox>
      )}
    </>
  )
}

/** In a view's place: why it couldn't be drawn (error), or without one, that it hasn't come yet. */
function NotShown({ name, error, retry }: Pick<ViewerProps, 'name' | 'error' | 'retry'>) {
  return (
    <div role={error ? 'alert' : 'status'} className="flex min-w-0 flex-col items-start gap-6" data-panel-failed={error && ''}>
      <p className={`max-w-full text-sm wrap-break-word ${error ? 'text-red' : 'text-muted'}`}>
        {error ? `Couldn’t show ${name ?? 'this panel'}.` : `${name ?? 'This panel'} hasn’t answered yet.`}
      </p>
      {error && (
        <details className="min-w-0 max-w-full text-sm">
          <summary className="w-fit cursor-pointer text-muted hover:text-text">Details</summary>
          <pre className="mt-4 max-h-240 overflow-auto rounded border bg-bg px-8 py-6 font-mono text-xs whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
            {error}
          </pre>
        </details>
      )}
      {retry && (
        <Button
          size="small"
          variant="ghost"
          onClick={(e) => {
            retry()
            // Pressed by keyboard (a click with no count), focus stays in the panel when the button goes.
            if (e.detail === 0) handFocusOnIfGone(e.currentTarget)
          }}
        >
          Retry
        </Button>
      )}
    </div>
  )
}

export function ExtensionViewer({ view, error, act, set, reveal, extension, showMessage, name, retry, panel, chatCard = false }: ViewerProps) {
  if (panel && extension) {
    const { chatId, id, place, send } = panel
    retry ??= () => send({ type: 'extension.panel.get', chatId, extension, panel: id, place })
    act ??= (action) => send({ type: 'extension.panel.action', chatId, extension, panel: id, action })
    set ??= (key, value) => send({ type: 'extension.space.set', chatId, extension, key, value })
    reveal ??= (path) => send({ type: 'reveal', path })
    showMessage ??= (entry) => revealLater({ chatId, entry })
  }
  act ??= () => {}
  // Which renamable heading's field is open (HeadingRenameContext), by its rename action.
  const [renaming, setRenaming] = useState<string | undefined>(undefined)
  if (error) return <NotShown name={name} error={error} retry={retry} />
  if (!view) return <Loading key={[panel?.chatId, extension, panel?.id, name].join()} name={name} retry={retry} />
  const shown = onPairedDevice() ? deviceView(view) : view
  return (
    <HeadingRenameContext.Provider value={{ open: renaming, start: setRenaming, stop: () => setRenaming(undefined) }}>
    <SetValueContext.Provider value={set}>
      <RevealContext.Provider value={reveal}>
        <ExtensionIdContext.Provider value={extension}>
          <ShowMessageContext.Provider value={showMessage}>
            <InChatCardContext.Provider value={chatCard}>
              <Node node={shown} act={act} />
            </InChatCardContext.Provider>
          </ShowMessageContext.Provider>
        </ExtensionIdContext.Provider>
      </RevealContext.Provider>
    </SetValueContext.Provider>
    </HeadingRenameContext.Provider>
  )
}
