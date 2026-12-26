// The changes line (DESIGN.md → Changes line): one quiet line under a reply that changed something, saying what in a
// few words ("3 files · 1 note · 1 rule changed +42 −7"). Clicking it folds open a short list below; a file's row opens
// its diff in place (the file before the reply → as it was when the reply ended, from the core's kept copies), and an
// extension's row opens where its thing lives. A row whose extension is off or gone still shows, faint, with why.
// A turn that changed one thing says it whole on the line ("Edited pager.ts +3 −2", "Remembered: … · Undo").
//
// No effects: a diff is asked for in the click that opens it, and its answer comes back through changesDiffed
// (main.tsx), as find's does. What's open is kept per chat until reload, so a row that scrolls away and back is as it
// was.
import { AnimatePresence, m, useReducedMotionConfig } from 'motion/react'
import { useRef, useState, useSyncExternalStore, type ComponentProps, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import type { ExtensionAction } from '@kothar/extension-api'
import type { ChangeItem, ClientMessage, CoreMessage, NoteViewInfo } from '@kothar/core/shared'
import { Button, Chevron, Hint, MOTION } from '../controls.tsx'
import type { DiffView as Diff } from '../diff-view.tsx'
import { lateView } from '../late.ts'
import { HoverGlide, GLIDE_ROW } from '../hover-glide.tsx'
import { SPRING } from '../motion-tokens.ts'
import { Icon } from '../panel-icons.tsx'
import type { BuiltinIcon } from '@kothar/core/shared'
import type { PanelView } from '../state.ts'
import { NoteView } from './note-view.tsx'
import { CHANGES_CARD, FAINT_TRUNCATE, MONO_COUNT } from '../shared-classes.ts'
import { onPairedDevice } from '../paired-device.ts'

/**
 * The diff view (diff-view.tsx), loaded late (late.ts): the changes line opens a file's diff only on a click, or for one
 * left open at launch, whose patch is asked of the core anyway. Fetched once the window is idle; until it's in, the same
 * Loading… line the patch shows while it's on its way, so nothing new flashes. If it fails, Try again in its place.
 */
export const DiffView = lateView<ComponentProps<typeof Diff>>(() => import('../diff-view.tsx').then(({ DiffView }) => DiffView), {
  idle: true,
  fallback: () => <div className="px-6 pb-4 text-sm text-faint">Loading…</div>,
})

/** Lines a file's diff shows before "more lines". */
const DIFF_LINES = 20

/** Where an extension's row can open: which extensions are on, their names, and the panels the chat has now. */
export type ChangeTargets = {
  names: Record<string, string>
  on: readonly string[]
  panels: readonly string[]
}

type Props = {
  chatId: string
  changeKey: string
  items: readonly ChangeItem[]
  targets?: ChangeTargets
  connected: boolean
  send: (m: ClientMessage) => void
  openPanel?: (extension: string, panel: string, action?: ExtensionAction) => void
  noteViews?: readonly NoteViewInfo[]
  detailViews?: Record<string, PanelView>
}

// The icon a kind gets; anything else an extension reports gets the pencil.
const KIND_ICONS: Record<string, BuiltinIcon> = { file: 'file', note: 'note', artifact: 'layers', rule: 'brain', skill: 'sparkle' }
const iconOf = (kind: string): BuiltinIcon => KIND_ICONS[kind] ?? 'pencil'

const countOf = (item: ChangeItem) => item.count ?? 1
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const nameOf = (path: string) => path.split('/').at(-1) ?? path
const dirOf = (label: string) => (label.includes('/') ? label.slice(0, label.lastIndexOf('/') + 1) : '')

/** The line's words: each kind's count, in the order they came (files first), then "changed". */
export function summaryOf(items: readonly ChangeItem[]): string {
  const kinds = new Map<string, { n: number; plural?: string }>()
  for (const item of items) {
    const was = kinds.get(item.kind)
    kinds.set(item.kind, { n: (was?.n ?? 0) + countOf(item), plural: was?.plural ?? item.plural })
  }
  const parts = [...kinds].map(([kind, { n, plural }]) => `${n} ${n === 1 ? kind : (plural ?? `${kind}s`)}`)
  return `${parts.join(' · ')} changed`
}

// A file whose lines changed but weren't counted: git or the disk didn't answer, or the turn changed a great deal
// (turn-files.ts). A binary or too big one has none to count.
const uncounted = (item: ChangeItem) => item.kind === 'file' && item.added === undefined && !item.binary && !item.big

/** Lines added and removed across the turn, when anything has counts and no file's were left out. */
export function totalsOf(items: readonly ChangeItem[]) {
  const counted = items.filter((i) => i.added !== undefined || i.removed !== undefined)
  if (!counted.length || items.some(uncounted)) return undefined
  return { added: counted.reduce((s, i) => s + (i.added ?? 0), 0), removed: counted.reduce((s, i) => s + (i.removed ?? 0), 0) }
}

/** What a lone change says on the line itself. */
export function wholeOf(item: ChangeItem): string {
  if (item.kind === 'file') {
    const name = nameOf(item.label)
    return item.state === 'new' ? `New file ${name}` : item.state === 'deleted' ? `Deleted ${name}` : `Edited ${name}`
  }
  if (item.detail === 'new') return `New ${item.kind}: ${item.label}`
  return item.label
}

function Counts({ added, removed }: { added?: number; removed?: number }) {
  return (
    <span className={MONO_COUNT} data-change-counts>
      {added ? <span className="text-green">+{added}</span> : null}
      {added && removed ? ' ' : null}
      {removed ? <span className="text-red">−{removed}</span> : null}
    </span>
  )
}

type Diffed = { patch?: string; gone?: true; loading?: true }
const LOADING: Diffed = { loading: true }
let nextId = 1
// Diffs fetched, by chat, turn and file (a row opened again shows at once), and those asked for, by request id.
const patches = new Map<string, Diffed>()
const asked = new Map<number, string>()
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const pending = (cacheKey: string) => [...asked.values()].includes(cacheKey)
// A file's diff as it stands: fetched, being fetched (LOADING), or not asked for yet.
const usePatch = (cacheKey: string) => useSyncExternalStore(subscribe, () => patches.get(cacheKey) ?? (pending(cacheKey) ? LOADING : undefined))
// What's open, by chat and turn (the list) and by file (its diff), until reload.
const opened = new Map<string, boolean>()

/** The core's answer to a changes line's diff, routed to the row that asked (main.tsx). */
export function changesDiffed(message: Extract<CoreMessage, { type: 'changes.diffed' }>) {
  const { id, patch } = message
  asked.delete(id)
  patches.set(`${message.chatId}/${message.key}/${message.diff}`, patch === undefined ? { gone: true } : { patch })
  changed()
}

/** Forgets what's open and fetched (tests). */
export function resetChangesLine() {
  patches.clear()
  opened.clear()
  asked.clear()
}

export function ChangesLine(props: Props) {
  const { chatId, changeKey, items } = props
  const id = `${chatId}/${changeKey}`
  const [open, setOpen] = useState(() => opened.get(id) === true)
  const line = useRef<HTMLButtonElement>(null)
  const reduce = useReducedMotionConfig() ?? false
  const lone = items.length === 1 && countOf(items[0]!) === 1 ? items[0]! : undefined
  // A lone rule with a live view (Memory's Remembered … · Undo) is drawn whole on the line, its button in reach.
  if (lone?.view && lone.extension) {
    return (
      // As wide as the column allows (never w-fit: the rule's text is a flex-1 child, which would shrink to a sliver).
      <div className="changes-line flex min-h-28 w-full max-w-640 min-w-0 items-start gap-8 px-6 py-3 text-sm text-muted" data-changes-line="lone">
        <span className="flex mt-3 shrink-0"><Icon icon={iconOf(lone.kind)} size={14} /></span>
        <NoteView
          bare
          chatId={chatId}
          extension={lone.extension}
          view={lone.view}
          text={lone.label}
          offered={props.noteViews}
          views={props.detailViews}
          connected={props.connected}
          send={props.send}
        />
      </div>
    )
  }
  const toggle = (next = !open) => {
    opened.set(id, next)
    setOpen(next)
    if (lone?.kind === 'file' && next) fetchDiff(props, lone)
  }
  const totals = totalsOf(items)
  // A lone extension change opens straight to the thing, as its row would.
  const target = lone && lone.kind !== 'file' ? targetOf(props, lone) : undefined
  if (lone && lone.kind !== 'file') {
    return (
      <div className="changes-line w-fit max-w-full min-w-0" data-changes-line="lone">
        <LineButton
          icon={iconOf(lone.kind)}
          disabled={!target?.open}
          {...(target?.open && { onClick: target.open })}
          hint={target?.why}
        >
          <span className="truncate">{wholeOf(lone)}</span>
          {lone.detail && lone.detail !== 'new' && <span className="shrink-0 text-faint">{lone.detail}</span>}
          {target?.off && <span className="shrink-0 text-faint">{target.off}</span>}
          {totals && <Counts {...totals} />}
        </LineButton>
      </div>
    )
  }
  const list = lone ? (
    <div className={CHANGES_CARD} data-changes-list>
      <FileDiff {...props} item={lone} />
    </div>
  ) : (
    <ChangeList {...props} close={() => (toggle(false), line.current?.focus())} />
  )
  return (
    <div className="changes-line flex w-full max-w-640 min-w-0 flex-col" data-changes-line={lone ? 'lone' : 'many'}>
      <LineButton ref={line} icon="diff" expanded={open} onClick={() => toggle()}>
        <span className="truncate">{lone ? wholeOf(lone) : summaryOf(items)}</span>
        {totals && <Counts {...totals} />}
        <Chevron />
      </LineButton>
      {reduce ? (
        // Reduce Motion: it's simply there, and simply gone.
        open && <div className="min-w-0">{list}</div>
      ) : (
        <AnimatePresence initial={false}>
          {open && (
            <m.div
              key="list"
              className="min-w-0"
              initial={MOTION.collapse.initial}
              animate={MOTION.collapse.animate}
              exit={MOTION.collapse.exit}
              transition={{ default: SPRING.base, opacity: { duration: 0.12 } }}
            >
              {list}
            </m.div>
          )}
        </AnimatePresence>
      )}
    </div>
  )
}

type LineButtonProps = {
  icon: BuiltinIcon
  expanded?: boolean
  disabled?: boolean
  hint?: string | undefined
  onClick?: () => void
  children: ReactNode
  ref?: Ref<HTMLButtonElement>
}

// The line itself: no box; the shared hover wash, and the text goes to --text.
function LineButton({ icon, expanded, disabled, hint, onClick, children, ref }: LineButtonProps) {
  const button = (
    <button
      ref={ref}
      type="button"
      className="group flex min-h-28 w-fit max-w-full min-w-0 items-center gap-8 rounded px-6 py-3 text-left text-sm text-muted transition-colors enabled:hover:bg-raised/50 enabled:hover:text-text aria-disabled:cursor-default"
      {...(expanded !== undefined && { 'aria-expanded': expanded, ...(expanded && { 'data-open': '' }) })}
      {...(disabled ? { 'aria-disabled': true } : { onClick })}
      data-changes-button
    >
      <span className="flex shrink-0"><Icon icon={icon} size={14} /></span>
      {children}
    </button>
  )
  return hint ? <Hint text={hint}>{button}</Hint> : button
}

// Where an extension's row opens, or why it can't: the extension is off, or not installed.
function targetOf(props: Props, item: ChangeItem): { open?: () => void; off?: string; why?: string } {
  const { extension, panel } = item
  if (!extension) return {}
  const targets = props.targets
  const name = targets?.names[extension] ?? capital(extension)
  if (targets && !targets.on.includes(extension)) {
    const installed = targets.names[extension] !== undefined
    return installed
      ? { off: `${name} is off`, why: `Turn ${name} on to open it` }
      : { off: `${name} isn’t installed`, why: `Install ${name} from the Marketplace to open it` }
  }
  if (!panel || !props.openPanel || (targets && !targets.panels.includes(`${extension}/${panel}`))) return {}
  const open = props.openPanel
  return { open: () => open(extension, panel, item.action) }
}

// Asks the core for a file's diff, in the click that opens it; its answer lands in patches (changesDiffed).
function fetchDiff(props: Props, item: ChangeItem) {
  if (item.diff === undefined || !props.connected) return
  const cacheKey = `${props.chatId}/${props.changeKey}/${item.diff}`
  if (patches.has(cacheKey) || pending(cacheKey)) return
  const id = nextId++
  asked.set(id, cacheKey)
  props.send({ type: 'changes.diff', id, chatId: props.chatId, key: props.changeKey, diff: item.diff, name: item.label })
  changed()
}

// A file's diff, drawn with the shared diff view once it's come.
function FileDiff(props: Props & { item: ChangeItem }) {
  const { item, chatId, changeKey } = props
  const cacheKey = `${chatId}/${changeKey}/${item.diff}`
  const got = usePatch(cacheKey)
  const openFile = item.path && props.connected && !onPairedDevice()
    ? () => props.send({ type: 'file.open', chatId, path: item.path!, in: 'editor' })
    : undefined
  const why =
    item.binary ? 'A binary file, so no lines to show' : item.big ? 'Too big to show' : item.diff === undefined || got?.gone ? 'No diff kept' : undefined
  return (
    <div className="flex min-w-0 flex-col gap-4" data-change-diff>
      <div className="flex min-w-0 items-center gap-8 px-6 pt-2 text-xs text-muted">
        <span className="min-w-0 truncate font-mono">{item.label}</span>
        <span className="flex-1" />
        {openFile && (
          <Button variant="ghost" size="small" onClick={openFile}>
            Open file
          </Button>
        )}
      </div>
      {why ? (
        <div className="px-6 pb-4 text-sm text-muted">{why}</div>
      ) : got?.patch ? (
        <DiffView node={{ type: 'diff', key: `changes/${cacheKey}`, text: got.patch, maxLines: DIFF_LINES }} act={() => {}} />
      ) : got?.loading ? (
        <div className="px-6 pb-4 text-sm text-faint">Loading…</div>
      ) : (
        // Opened before a reload or while offline: asked for on a click.
        <Button variant="ghost" size="small" className="mx-6 mb-4 w-fit" disabled={!props.connected} onClick={() => fetchDiff(props, item)}>
          Show changes
        </Button>
      )}
    </div>
  )
}

// The opened list: rows grouped by kind with a hairline between groups, ↑/↓ moving, Esc folding back to the line.
function ChangeList(props: Props & { close: () => void }) {
  const { items, chatId, changeKey } = props
  const [diffs, setDiffs] = useState<ReadonlySet<number>>(
    () => new Set(items.flatMap((item, i) => (opened.get(`${chatId}/${changeKey}/${i}`) ? [i] : []))),
  )
  const groups: { kind: string; rows: { item: ChangeItem; i: number }[] }[] = []
  items.forEach((item, i) => {
    const last = groups.at(-1)
    if (last?.kind === item.kind) last.rows.push({ item, i })
    else groups.push({ kind: item.kind, rows: [{ item, i }] })
  })
  const toggleDiff = (i: number) => {
    const next = new Set(diffs)
    const now = !next.has(i)
    if (now) next.add(i)
    else next.delete(i)
    opened.set(`${chatId}/${changeKey}/${i}`, now)
    if (now) fetchDiff(props, items[i]!)
    setDiffs(next)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return props.close()
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-change-row]:not([aria-disabled])')]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const next = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (!next) return
    e.preventDefault()
    next.focus()
  }
  return (
    <div className={CHANGES_CARD} data-changes-list onKeyDown={onKeyDown}>
      {groups.map((group, g) => (
        <div key={`${group.kind}-${g}`} className={g ? 'mt-4 border-t pt-4' : ''}>
          <div className="relative isolate flex flex-col">
            <HoverGlide />
            {group.rows.map(({ item, i }) => (
              <div key={i} className="flex min-w-0 flex-col">
                <Row {...props} item={item} diffOpen={diffs.has(i)} toggleDiff={() => toggleDiff(i)} />
                {diffs.has(i) && (
                  <div className="mx-4 mb-6">
                    <FileDiff {...props} item={item} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

const ROW = 'flex min-h-32 w-full min-w-0 items-center gap-10 rounded px-8 py-4 text-left text-sm'

function Row(props: Props & { item: ChangeItem; diffOpen: boolean; toggleDiff: () => void }) {
  const { item } = props
  if (item.kind === 'file') {
    const counted = item.added !== undefined || item.removed !== undefined
    return (
      <button type="button" className={`${ROW} text-text`} aria-expanded={props.diffOpen} onClick={props.toggleDiff} data-change-row="file" {...GLIDE_ROW}>
        <span className="flex shrink-0 text-muted"><Icon icon="file" size={14} /></span>
        <span className="min-w-0 shrink truncate font-mono">{nameOf(item.label)}</span>
        {(dirOf(item.label) || item.state) && (
          <span className={FAINT_TRUNCATE}>
            {dirOf(item.label) && <span className="font-mono">{dirOf(item.label)}</span>}
            {dirOf(item.label) && item.state && ' · '}
            {item.state}
          </span>
        )}
        <span className="flex-1" />
        {counted ? <Counts added={item.added} removed={item.removed} /> : <span className="shrink-0 text-xs text-faint">changed</span>}
      </button>
    )
  }
  const target = targetOf(props, item)
  const detail = [capital(item.kind), item.detail, target.off].filter(Boolean).join(' · ')
  if (item.view && item.extension && !target.off) {
    // A live row (a rule with its Undo), drawn by its extension.
    return (
      <div className={`${ROW} items-start text-text`} data-change-row="view" {...GLIDE_ROW}>
        <span className="flex mt-3 shrink-0 text-muted"><Icon icon={iconOf(item.kind)} size={14} /></span>
        <NoteView
          bare
          chatId={props.chatId}
          extension={item.extension}
          view={item.view}
          text={item.label}
          offered={props.noteViews}
          views={props.detailViews}
          connected={props.connected}
          send={props.send}
        />
      </div>
    )
  }
  const body = (
    <>
      <span className="flex shrink-0 text-muted"><Icon icon={iconOf(item.kind)} size={14} /></span>
      <span className={`min-w-0 truncate ${target.off ? 'text-muted' : ''}`}>{item.label}</span>
      <span className={FAINT_TRUNCATE}>{detail}</span>
      <span className="flex-1" />
      {(item.added !== undefined || item.removed !== undefined) && <Counts added={item.added} removed={item.removed} />}
    </>
  )
  if (target.open) {
    return (
      <button type="button" className={`${ROW} text-text`} onClick={target.open} data-change-row="open" {...GLIDE_ROW}>
        {body}
      </button>
    )
  }
  const row = (
    <div className={`${ROW} text-text`} aria-disabled={target.off ? true : undefined} data-change-row="plain" tabIndex={target.off ? 0 : -1} {...GLIDE_ROW}>
      {body}
    </div>
  )
  return target.why ? <Hint text={target.why}>{row}</Hint> : row
}
