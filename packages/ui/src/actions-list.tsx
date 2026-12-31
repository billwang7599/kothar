import { macPickers } from './connection.ts'
import { createContext, useCallback, useContext, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ExtensionAction, ExtensionMenuItem, ExtensionView } from '@kothar/extension-api'
import { Popover } from 'radix-ui'
import { commandScore } from './command-score.ts'
import { Button, confirm, Hint } from './controls.tsx'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { ExtensionIdContext } from './extension-id.ts'
import { ListKeyHints } from './key-hints.tsx'
import { BY_FINGER } from './layout.ts'
import { HeadingRenameContext, type HeadingRename } from './name-field.tsx'
import { extensionTabId, openPopup } from './panel-tab.ts'
import { Keys } from './shortcuts-page.tsx'
import { bindings, editsText, matches, normalize, parseBinding, refusal, useBindings, type Binding } from './shortcuts.ts'

/**
 * A view's Actions (ExtensionView 'actions', PATTERNS.md → Actions): a visible "Actions ⌘K" button that opens a list
 * of everything but the view's one main action. Typing filters the list, ↑↓ move through it, ↵ runs the highlighted
 * entry and Esc closes it. The list opens and closes at once; only the highlight glides between rows (DESIGN.md,
 * Motion). An ActionsScope around a popup's or dock's content gives ⌘K and the entries' own keys while focus is in it.
 */

type ActionsNode = Extract<ExtensionView, { type: 'actions' }>
type Entry = Exclude<ExtensionMenuItem, { type: 'divider' }>
type Act = (action: ExtensionAction) => void

/** The action id ⌘K is under in Settings → Shortcuts. */
const ACTIONS_SHORTCUT = 'actions'
const NEEDS_DESKTOP = 'Needs the desktop app'
// The default spring with no bounce (DESIGN.md, Motion).

// The same picker a menu entry's pick uses (extension-view.tsx): the desktop app's, or none in a browser tab.
function pickerFor(kind: 'folder' | 'file'): ((title?: string) => Promise<string | null>) | undefined {
  const desktop = typeof window === 'undefined' ? undefined : macPickers()
  if (!desktop) return undefined
  if (kind === 'folder') return (title) => desktop.pickFolder(title)
  return async (title) => (await desktop.pickFiles(title))[0] ?? null
}

// Keys that edit text, beyond the system's own (refusal): an entry never takes them, so a field keeps them.
const TEXT_EDITING = ['Mod+B', 'Mod+I', 'Mod+U', 'Mod+Backspace', 'Alt+Backspace', 'Mod+Delete', 'Alt+Delete']
const MOVES_IN_TEXT = /\+(?:Arrow\w+|Home|End|PageUp|PageDown)$/

/**
 * An entry's keys if it may have them: a real combination with Mod, Ctrl or Alt, not the system's or a text-editing
 * key, and not one an app shortcut has now (⌘K included). Otherwise undefined, and the entry shows and takes none.
 */
export function usableKeys(keys: string | undefined, all: Record<string, Binding | null> = bindings()): Binding | undefined {
  const parsed = keys && parseBinding(keys)
  if (!parsed || refusal(keys) || !['Mod', 'Ctrl', 'Alt'].some((mod) => parsed.mods.has(mod as never))) return undefined
  const normal = normalize(keys)
  if (TEXT_EDITING.includes(normal) || MOVES_IN_TEXT.test(normal)) return undefined
  if (Object.values(all).some((taken) => taken && normalize(taken) === normal)) return undefined
  return normal
}

/** The entries as the list shows them: those that need a picker disabled without one, danger ones last under a divider. */
export function arrange(items: ExtensionMenuItem[]): { entries: Entry[]; firstDanger: number } {
  const entries = items
    .filter((item): item is Entry => !('type' in item))
    .map((item) => (!item.pick || pickerFor(item.pick.kind) ? item : { ...item, disabled: true, hint: NEEDS_DESKTOP }))
  const safe = entries.filter((item) => !item.danger)
  const danger = entries.filter((item) => item.danger)
  return { entries: [...safe, ...danger], firstDanger: danger.length && safe.length ? safe.length : -1 }
}

/**
 * Runs an entry as a button would: asking first, or picking a path, where it says to, then opening its popup
 * (ExtensionMenuItem.popup) with the extension's id. A Rename entry opens its heading's field in place instead
 * (ExtensionMenuItem.rename).
 */
async function runEntry(entry: Entry, act: Act, headings?: HeadingRename, extension?: string) {
  if (entry.disabled) return
  if (entry.rename !== undefined) return headings?.start(entry.rename)
  if (entry.confirm && !(await confirm(entry.confirm))) return
  if (!entry.pick) act(entry.action)
  else {
    const path = await pickerFor(entry.pick.kind)?.(entry.pick.title)
    if (!path) return
    act({ name: entry.action.name, value: path })
  }
  if (entry.popup && extension) openPopup(extensionTabId(extension, entry.popup))
}

// ─── Scope ──────────────────────────────────────────────────────────────────────────────────────────────────────

type Registered = { el: HTMLElement; toggle: () => void; press: (e: KeyboardEvent) => boolean }
const ScopeContext = createContext<Set<Registered> | undefined>(undefined)

/**
 * Around a popup's or a dock's content: while focus is anywhere in it (a portalled list or dialog of its own included,
 * as React sends their keys up through it), ⌘K opens (or closes) the first Actions view in it, by place on the page, and an
 * entry's own keys run that entry. Keys something inside already handled are left alone.
 */
export function ActionsScope({ children }: { children: ReactNode }) {
  const [views] = useState(() => new Set<Registered>())
  const keys = useBindings()
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || editsText(e) || !views.size) return
    if (matches(e, keys[ACTIONS_SHORTCUT] ?? null)) {
      const first = [...views].sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0]
      if (!first?.el.isConnected) return
      e.preventDefault()
      first.toggle()
      return
    }
    for (const view of views) {
      if (view.press(e)) return e.preventDefault()
    }
  }
  return (
    <ScopeContext.Provider value={views}>
      <div className="contents" onKeyDown={onKeyDown}>
        {children}
      </div>
    </ScopeContext.Provider>
  )
}

// ─── The button and its list ────────────────────────────────────────────────────────────────────────────────────

/** The view itself: the Actions button, and the list it opens. Draws nothing when it has no entries. */
export function ActionsView({ node, act }: { node: ActionsNode; act: Act }) {
  const views = useContext(ScopeContext)
  const headings = useContext(HeadingRenameContext)
  const extension = useContext(ExtensionIdContext)
  // Whether the last entry run opened a field in place (Rename), so the closing list leaves focus there.
  const kept = useRef(false)
  const [open, setOpen] = useState(false)
  const all = useBindings()
  const { entries, firstDanger } = arrange(node.items)
  const press = (e: KeyboardEvent) => {
    const entry = entries.find((item) => !item.disabled && matches(e, usableKeys(item.keys, all) ?? null))
    if (!entry) return false
    setOpen(false)
    void runEntry(entry, act, headings, extension)
    return true
  }
  // Registered while it's on the page, again whenever its entries or the keys change, so presses see the latest.
  const register = useCallback(
    (el: HTMLElement | null) => {
      if (!el || !views) return
      const view = { el, toggle: () => setOpen((was) => !was), press }
      views.add(view)
      return () => void views.delete(view)
    },
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- press reads entries and all, which these stand for
    [views, node.items, all, act, extension],
  )
  if (!entries.length) return null
  const run = (entry: Entry) => {
    kept.current = entry.rename !== undefined
    setOpen(false)
    void runEntry(entry, act, headings, extension)
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <ActionsButton ref={register} label={node.label} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          // No animation: it's there at once, and gone at once (DESIGN.md, Motion).
          className="z-30 flex max-h-[min(360px,var(--radix-popover-content-available-height))] w-[min(320px,calc(100vw-16px))] flex-col overflow-hidden rounded-lg border material shadow-floating outline-none"
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            focusList(e.currentTarget)
          }}
          onCloseAutoFocus={(e) => {
            if (kept.current) e.preventDefault()
            kept.current = false
          }}
          // A popover is a dialog to screen readers: it's named for its list.
          aria-label={node.label ?? 'Actions'}
        >
          <ActionsList label={node.label ?? 'Actions'} entries={entries} firstDanger={firstDanger} keys={all} run={run} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Focuses an opened list's search field, or a short list's listbox, which has none. */
export function focusList(content: EventTarget | null) {
  ;(content as HTMLElement | null)?.querySelector<HTMLElement>('[data-actions-search], [data-actions-keys]')?.focus()
}

type ButtonProps = { label?: string; ref?: (el: HTMLButtonElement | null) => void } & React.ComponentProps<'button'>

/** A ghost button reading Actions, with ⌘K (as remapped in Settings → Shortcuts) after it, but not on a touch screen. */
function ActionsButton({ label, ref, ...props }: ButtonProps) {
  const keys = useBindings()[ACTIONS_SHORTCUT] ?? null
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="small"
      aria-label={label && label !== 'Actions' ? label : undefined}
      className="inline-flex shrink-0 items-center gap-6"
      data-actions-button
      {...props}
    >
      Actions
      {keys && !BY_FINGER && <Keys binding={keys} className="text-faint" />}
    </Button>
  )
}

type ListProps = {
  label: string
  entries: Entry[]
  firstDanger: number
  keys: Record<string, Binding | null>
  run: (entry: Entry) => void
  /** A small icon before an entry's name (a hidden tab's), when the list has them. */
  iconOf?: (entry: Entry) => ReactNode
  /** The search field's placeholder: "Search actions", or what a picker holds ("Search groups"). */
  placeholder?: string
}

/**
 * Lists this short or shorter are read at a glance, so they open without a search field (a reply's ⋯ with only
 * Delete showed one); the list itself takes focus and the keys. Longer ones get the field.
 */
export const SEARCH_FROM = 4

// Letters typed in a short list count together until a pause this long, as in a Mac menu.
const TYPED_MS = 800
const folded = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * The search field and the entries under it, as one listbox; what's typed filters by name (commandScore). A short
 * list (under SEARCH_FROM entries) has no field: the listbox takes focus and the same keys, and typing moves the
 * highlight to the entry that starts with what's typed. A list with the field ends
 * with the line naming its keys (ListKeyHints), as the palettes do.
 */
export function ActionsList({ label, entries, firstDanger, keys, run, iconOf, placeholder = 'Search actions' }: ListProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const searchable = entries.length >= SEARCH_FROM
  const ticks = entries.some((entry) => entry.checked !== undefined)
  const shown = query.trim()
    ? entries
        .map((entry, at) => ({ entry, at, score: commandScore({ label: entry.label, group: '', words: entry.hint }, query) }))
        .filter((x) => x.score !== null)
        .sort((a, b) => b.score! - a.score! || a.at - b.at)
        .map((x) => x.entry)
    : entries
  // While searching it's one flat list ranked by match; the divider is only for the whole list.
  const divider = query.trim() ? -1 : firstDanger
  // The highlight never rests on a disabled entry (a report's Open subagent chat once that chat is gone): it starts on
  // the first one that works, and keys and the pointer pass over the rest. None that works: no highlight.
  const usable = (from: number, step: 1 | -1) => {
    for (let k = 0; k < shown.length; k++) {
      const i = (((from + step * k) % shown.length) + shown.length) % shown.length
      if (!shown[i]!.disabled) return i
    }
    return -1
  }
  const at = shown.length ? usable(Math.min(active, shown.length - 1), 1) : -1
  const typed = useRef({ text: '', at: 0 })
  const typeAhead = (e: KeyboardEvent<HTMLElement>) => {
    const now = Date.now()
    const before = now - typed.current.at < TYPED_MS ? typed.current.text : ''
    // A space only goes on with a name, never starts one.
    if (e.key === ' ' && !before) return
    e.preventDefault()
    const text = before + folded(e.key)
    typed.current = { text, at: now }
    const found = shown.findIndex((entry) => !entry.disabled && folded(entry.label).startsWith(text))
    if (found >= 0) setActive(found)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      if (at >= 0) setActive(usable(at + step, step))
    } else if (e.key === 'Home' && !query) {
      e.preventDefault()
      setActive(Math.max(0, usable(0, 1)))
    } else if (e.key === 'End' && !query) {
      e.preventDefault()
      setActive(Math.max(0, usable(shown.length - 1, -1)))
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      const entry = shown[at]
      if (entry && !entry.disabled) run(entry)
    } else if (!searchable && [...e.key].length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
      typeAhead(e)
    }
  }
  // The active row stays in view as keys move it; the list's HoverGlide draws its highlight.
  const measure = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' })
  const activeId = at >= 0 ? `${listId}-${at}` : undefined
  return (
    <>
      {searchable && (
        <input
          role="combobox"
          aria-label={`Search ${label}`}
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          placeholder={placeholder}
          className="h-34 w-full shrink-0 border-b bg-transparent px-12 text-sm outline-none placeholder:text-faint"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
          data-actions-search
        />
      )}
      {shown.length ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          className="relative isolate min-h-0 flex-1 overflow-y-auto p-4 outline-none"
          // Without the field, the list is what's focused as it opens; the highlighted row shows where the keys are.
          {...(!searchable && { tabIndex: -1, 'aria-activedescendant': activeId, onKeyDown, 'data-actions-keys': '' })}
        >
          <HoverGlide follow='[aria-selected="true"]' className="rounded-sm bg-wash" />
          {shown.map((entry, i) => {
            const keysOf = usableKeys(entry.keys, keys)
            const row = (
              <li
                key={`${i}:${entry.label}`}
                id={`${listId}-${i}`}
                ref={i === at ? measure : undefined}
                role="option"
                aria-selected={i === at}
                aria-disabled={entry.disabled || undefined}
                aria-description={entry.disabled ? entry.hint : undefined}
                {...GLIDE_ROW}
                data-danger={entry.danger || undefined}
                className={`relative flex min-h-26 cursor-default items-center gap-12 rounded-sm px-8 py-4 text-sm ${
                  entry.disabled ? 'text-faint' : entry.danger ? 'text-red' : ''
                } ${i === divider ? 'mt-8 before:absolute before:inset-x-0 before:-top-4 before:border-t before:border-border' : ''}`}
                onPointerMove={() => i !== at && !entry.disabled && setActive(i)}
                onClick={() => !entry.disabled && run(entry)}
              >
                {/* The name wraps between words and is never cut; the keys column gives way first. */}
                {iconOf && (
                  <span aria-hidden="true" className="-mr-4 grid w-14 shrink-0 place-items-center text-muted">
                    {iconOf(entry)}
                  </span>
                )}
                {ticks && (
                  <span aria-hidden="true" className="w-12 shrink-0">
                    {entry.checked ? '✓' : ''}
                  </span>
                )}
                <span className="min-w-[8ch] flex-1 [overflow-wrap:normal] [word-break:normal]">
                  {entry.checked && <span className="sr-only">(selected) </span>}
                  {entry.label}
                  {/* A finger has no hover to bring up why it's off. */}
                  {BY_FINGER && entry.disabled && entry.hint && <span className="block text-sm" aria-hidden="true">{entry.hint}</span>}
                </span>
                {keysOf && <Keys binding={keysOf} className="min-w-0 shrink truncate text-faint" />}
              </li>
            )
            return entry.hint ? (
              <Hint key={`${i}:${entry.label}`} text={entry.hint} side="left">
                {row}
              </Hint>
            ) : (
              row
            )
          })}
        </ul>
      ) : (
        <p className="px-12 py-8 text-sm text-faint">No actions match</p>
      )}
      {/* A list with a field is long enough to be worked by keys; a short one is read at a glance, so no line. */}
      {searchable && <ListKeyHints className="border-t px-12 py-4" />}
    </>
  )
}
