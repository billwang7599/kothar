// Kothar's one menu (PATTERNS.md → Actions, DESIGN.md → Menus): every dropdown, right-click menu and ⋯ draws its rows
// here, so they share one panel, one row, one highlight and one ⋯ button.
//
// - **Menu:** a dropdown from a trigger (a picker such as the mode or permission menu, or a button's choices).
// - **ContextMenu:** the same rows on right-click.
// - **MoreMenu:** a row's ⋯, which opens the shared searchable Actions list (actions-list.tsx) fed by the same entries,
//   so a mouse user and a keyboard user see one list. Every row's ⋯ is one: messages, accounts, the sidebar's spaces and
//   groups, the panel's hidden tabs, extension menus and the Marketplace's.
// - **PickerList:** the choices one entry stands for ("Move to…"), as that same searchable list, under the row.
// - **MoreButton:** the ⋯ itself, drawn one way everywhere.
//
// One look: rows 26 tall with 8 at the sides, names that wrap between words (never mid-word, never cut), keys and the
// tick in their own columns, a quieter second line where a row needs one. Danger rows are always red and sit last,
// under a divider. One wash glides between rows as the pointer or the arrow keys move (HoverGlide), red under a danger
// row. Menus open dozens of times a day, so they appear and go at once (INTERACTIONS.md [07]): no fade, rise or scale.
import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { ContextMenu as ContextPrimitive, DropdownMenu, Popover } from 'radix-ui'
import { ActionsList, arrange, focusList } from './actions-list.tsx'
import { Hint } from './controls.tsx'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { Icon } from './panel-icons.tsx'
import { Keys } from './shortcuts-page.tsx'
import { normalize, parseBinding, useBindings } from './shortcuts.ts'

/** A menu trigger's look at rest: muted, raised on hover and while its menu is open. */
export const TRIGGER_IDLE =
  'text-muted enabled:hover:bg-raised enabled:hover:text-text data-[state=open]:bg-raised data-[state=open]:text-text'

/** Something a menu does. */
export type MenuItem = {
  label: string
  run: () => void
  /** Red, and last under a divider: deletes, removes, signs out. */
  danger?: boolean
  /** Greyed out; a string says why, in the row's hint. */
  disabled?: boolean | string
  /** Its run puts focus somewhere itself (a name field opening in place), so the closing menu doesn't hand it back. */
  focuses?: boolean
  /** A short hint on an enabled row, for what its name can't say (an extension's entry hint). */
  hint?: string
  /** A tick column shows once any row has this; true ticks the row (a picker's current choice). */
  checked?: boolean
  /** A small icon before the name, such as a mode's. */
  icon?: ReactNode
  /** A quieter line under the name, such as what a profile allows. It wraps; the name never gives way to it. */
  detail?: ReactNode
  /** Keys that do the same, shown at the right (a binding such as 'Mod+K'). */
  keys?: string
  /** 'warning': an amber name, for a choice that loosens safety (Allow all). Danger rows are red already. */
  tone?: 'warning'
  /** data-* attributes on the row, for tests and styles. */
  data?: Record<`data-${string}`, string | undefined>
}
/** A heading over the rows after it, with keys at its right when the whole menu has one (⇧⇥). */
export type MenuHeading = { type: 'heading'; label: string; keys?: string }
export type MenuSeparator = { type: 'separator' }
export type MenuEntry = MenuItem | MenuHeading | MenuSeparator

const isItem = (entry: MenuEntry): entry is MenuItem => !('type' in entry)

/**
 * The entries as a menu shows them: danger rows moved last under one divider, and no divider at either end or two in a
 * row (so a caller can add sections without counting).
 */
export function arrangeMenu(entries: readonly MenuEntry[]): MenuEntry[] {
  const danger = entries.filter((e) => isItem(e) && e.danger)
  const rest = entries.filter((e) => !(isItem(e) && e.danger))
  const all = danger.length ? [...rest, { type: 'separator' } as const, ...danger] : rest
  const isSeparator = (e: MenuEntry | undefined) => !!e && !isItem(e) && e.type === 'separator'
  return all.filter((e, i, list) => !isSeparator(e) || (i > 0 && i < list.length - 1 && !isSeparator(list[i - 1])))
}

// ─── The panel and its rows ─────────────────────────────────────────────────────────────────────────────────────

/** The panel every menu draws: above dialogs (Settings is one), never wider than the window, scrolling when tall. */
export const MENU_PANEL =
  'z-50 flex max-w-[min(320px,calc(100vw-16px))] min-w-160 flex-col overflow-y-auto rounded-lg border material p-4 text-text shadow-floating outline-none'
// The wash under the highlighted row: red under a danger row, as its name is.
const WASH = 'rounded-sm bg-wash'
const DANGER_WASH = '[&:has([data-danger][data-highlighted])>[data-glide-wash]]:bg-red/10'
const ROW = 'relative flex min-h-26 cursor-default gap-8 rounded-sm px-8 py-4 text-sm outline-none data-disabled:text-faint'
const HEADING = 'flex min-h-22 items-center justify-between gap-12 px-8 text-xs text-faint'
const SEPARATOR = 'mx-4 my-4 h-px shrink-0 bg-border'

// The parts both Radix menus share, so one renderer draws a dropdown's rows and a right-click menu's. Only these four,
// each named: passing a whole Radix namespace keeps every part of it in the app (submenus, radio items, arrows).
type Kit = Pick<typeof DropdownMenu, 'Separator' | 'Label' | 'Item' | 'CheckboxItem'> | Pick<typeof ContextPrimitive, 'Separator' | 'Label' | 'Item' | 'CheckboxItem'>
const DROPDOWN_KIT: Kit = { Separator: DropdownMenu.Separator, Label: DropdownMenu.Label, Item: DropdownMenu.Item, CheckboxItem: DropdownMenu.CheckboxItem }
const CONTEXT_KIT: Kit = { Separator: ContextPrimitive.Separator, Label: ContextPrimitive.Label, Item: ContextPrimitive.Item, CheckboxItem: ContextPrimitive.CheckboxItem }

/** A binding's keys as the menu shows them, or none if it doesn't parse. */
function KeysOf({ keys, className = '' }: { keys: string; className?: string }) {
  const parsed = parseBinding(keys)
  if (!parsed) return <kbd className={`font-sans tracking-[0.06em] ${className}`}>{keys}</kbd>
  return <Keys binding={normalize(keys)} className={`text-faint ${className}`} />
}

/**
 * Whether the last pick moves focus itself (MenuItem.focuses): set as a row runs, read once as the menu closes, so the
 * menu hands focus back to its trigger only when nothing else took it. afterPick: Menu's.
 */
export function useKeptFocus(afterPick?: () => boolean) {
  const picked = useRef<MenuItem>(undefined)
  return {
    pick: (item: MenuItem) => {
      picked.current = item
      item.run()
    },
    onCloseAutoFocus: (e: Event) => {
      if (picked.current && (picked.current.focuses || afterPick?.())) e.preventDefault()
      picked.current = undefined
    },
  }
}

function Rows({ kit, entries, pick }: { kit: Kit; entries: readonly MenuEntry[]; pick: (item: MenuItem) => void }) {
  const shown = arrangeMenu(entries)
  const ticks = shown.some((e) => isItem(e) && e.checked !== undefined)
  const icons = shown.some((e) => isItem(e) && e.icon !== undefined)
  return shown.map((entry, i) => {
    if (!isItem(entry)) {
      if (entry.type === 'separator') return <kit.Separator key={`-${i}`} className={SEPARATOR} />
      return (
        <kit.Label key={`h${i}:${entry.label}`} className={HEADING}>
          <span>{entry.label}</span>
          {entry.keys && <KeysOf keys={entry.keys} className="text-xs" />}
        </kit.Label>
      )
    }
    const reason = typeof entry.disabled === 'string' ? entry.disabled : entry.hint
    const tone = entry.danger ? 'text-red' : entry.tone === 'warning' ? 'text-amber' : ''
    // A row with a tick is a checkbox item, so screen readers hear "checked" (a picker's current choice).
    const checkable = entry.checked !== undefined
    const Row = (checkable ? kit.CheckboxItem : kit.Item) as typeof DropdownMenu.CheckboxItem
    const row = (
      <Row
        key={`${i}:${entry.label}`}
        {...(checkable && { checked: entry.checked })}
        disabled={!!entry.disabled}
        onSelect={() => pick(entry)}
        {...GLIDE_ROW}
        {...entry.data}
        data-danger={entry.danger || undefined}
        className={`${ROW} ${entry.detail ? 'items-start' : 'items-center'}`}
      >
        {ticks && (
          <span aria-hidden="true" className={`grid w-14 shrink-0 place-items-center text-accent ${entry.detail ? 'h-18' : ''}`}>
            {entry.checked && <Icon icon="check" size={14} />}
          </span>
        )}
        {icons && (
          <span aria-hidden="true" className={`grid w-14 shrink-0 place-items-center text-muted ${entry.detail ? 'h-18' : ''}`}>
            {entry.icon}
          </span>
        )}
        {/* The name wraps between words and is never cut; the keys column gives way first. */}
        <span className="flex min-w-[8ch] flex-1 flex-col [overflow-wrap:normal] [word-break:normal]">
          <span className={entry.disabled ? '' : tone}>{entry.label}</span>
          {entry.detail && <span className="text-xs text-muted">{entry.detail}</span>}
        </span>
        {entry.keys && <KeysOf keys={entry.keys} className="min-w-0 shrink truncate" />}
      </Row>
    )
    return reason ? (
      <Hint key={`${i}:${entry.label}`} text={reason} side="left">
        {row}
      </Hint>
    ) : (
      row
    )
  })
}

// ─── Menu (a dropdown) ──────────────────────────────────────────────────────────────────────────────────────────

type Placement = Pick<ComponentProps<typeof DropdownMenu.Content>, 'align' | 'side'>

type MenuProps = Placement & {
  /** The trigger: a button, which the menu wraps (asChild), so it keeps its own look and gets data-state="open". */
  children: ReactNode
  /** What the menu offers, or a function read as it opens (so it reflects the moment it opens). */
  items: readonly MenuEntry[] | (() => readonly MenuEntry[])
  /** The trigger's hover hint, hidden while the menu is open. */
  hint?: ReactNode
  disabled?: boolean
  /** For a menu something else opens too (the header's permission chip asks the composer's). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** A wider panel for rows with a second line (pickers). */
  wide?: boolean
  /** Moves focus on as a pick closes the menu (to the message box, say); false leaves it to the trigger. */
  afterPick?: () => boolean
}

/**
 * A dropdown from its trigger. Not modal, so the page behind keeps scrolling and the trigger gets focus back on close.
 * Arrow keys move the gliding highlight, typing jumps to a row by its first letters, ↵ runs it, Esc closes.
 */
export function Menu({ children, items, hint, disabled, open, onOpenChange, wide, afterPick, align = 'start', side = 'bottom' }: MenuProps) {
  const [shown, setShown] = useState(false)
  const isOpen = open ?? shown
  const focus = useKeptFocus(afterPick)
  const change = (next: boolean) => {
    setShown(next)
    onOpenChange?.(next)
  }
  const trigger = (
    <DropdownMenu.Trigger asChild disabled={disabled}>
      {children}
    </DropdownMenu.Trigger>
  )
  return (
    <DropdownMenu.Root modal={false} open={isOpen} onOpenChange={change}>
      {hint ? <Hint text={!isOpen && hint}>{trigger}</Hint> : trigger}
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          side={side}
          sideOffset={4}
          collisionPadding={8}
          className={`${MENU_PANEL} ${DANGER_WASH} relative isolate max-h-[min(520px,var(--radix-dropdown-menu-content-available-height))] ${wide ? 'min-w-220' : ''}`}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          data-menu
        >
          <HoverGlide follow="[data-highlighted]" className={WASH} />
          <Rows kit={DROPDOWN_KIT} entries={typeof items === 'function' ? items() : items} pick={focus.pick} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

// ─── ContextMenu (right-click) ──────────────────────────────────────────────────────────────────────────────────

type ContextProps = {
  children: ReactNode
  items: readonly MenuEntry[] | (() => readonly MenuEntry[])
  disabled?: boolean
  /** What screen readers call the menu: "Notes icon". */
  label?: string
  /** data-* attributes on the panel, for tests and styles. */
  data?: Record<`data-${string}`, string | undefined>
}

/** The same rows on right-click (or the keyboard's menu key) over children, which it wraps (asChild). */
export function ContextMenu({ children, items, disabled, label, data }: ContextProps) {
  const focus = useKeptFocus()
  return (
    <ContextPrimitive.Root modal={false}>
      <ContextPrimitive.Trigger asChild disabled={disabled}>
        {children}
      </ContextPrimitive.Trigger>
      <ContextPrimitive.Portal>
        <ContextPrimitive.Content
          collisionPadding={8}
          aria-label={label}
          className={`${MENU_PANEL} ${DANGER_WASH} relative isolate max-h-[min(520px,var(--radix-context-menu-content-available-height))]`}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          data-menu
          {...data}
        >
          <HoverGlide follow="[data-highlighted]" className={WASH} />
          <Rows kit={CONTEXT_KIT} entries={typeof items === 'function' ? items() : items} pick={focus.pick} />
        </ContextPrimitive.Content>
      </ContextPrimitive.Portal>
    </ContextPrimitive.Root>
  )
}

// ─── The ⋯ button ───────────────────────────────────────────────────────────────────────────────────────────────

/** Three dots, filled, on the 16 grid at the icon size. */
function MoreIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="shrink-0">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  )
}

// touch-hit: a finger's 44 px around it on a touch screen (styles.css).
const MORE_SIZES = { small: 'size-24 touch-hit', normal: 'size-26 touch-hit' }

type MoreButtonProps = ComponentProps<'button'> & {
  /** What it's for, as screen readers hear it: "More for this message". */
  label: string
  /** 24 beside text (rows, messages); 26 beside the composer's other 26 px buttons. */
  size?: keyof typeof MORE_SIZES
  /** Tinted in the accent, for a ⋯ that holds something switched on (the narrow composer's picked mode). */
  active?: boolean
}

/** The ⋯ everywhere: a quiet icon button that lights on hover and stays lit while its menu is open. */
export function MoreButton({ label, size = 'small', active, className = '', ...props }: MoreButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={`grid shrink-0 place-items-center rounded transition-[opacity,background-color,color] duration-(--fast) disabled:cursor-default disabled:opacity-50 ${MORE_SIZES[size]} ${
        active
          ? 'bg-accent/10 text-accent'
          : TRIGGER_IDLE
      } data-[state=open]:opacity-100 ${className}`}
      data-more-button
      {...props}
    >
      <MoreIcon />
    </button>
  )
}

// ─── MoreMenu (a row's ⋯: the searchable Actions list) ──────────────────────────────────────────────────────────

type MoreMenuProps = Placement & {
  /** The ⋯'s name for screen readers: "More for this message". Also names the list. */
  label: string
  items: readonly MenuEntry[] | (() => readonly MenuEntry[])
  disabled?: boolean
  /** The ⋯'s hover hint. */
  hint?: ReactNode
  /** Classes on the ⋯, such as showing it only on hover (COPY_REVEAL). */
  className?: string
  /** data-* attributes on the ⋯. */
  data?: Record<`data-${string}`, string | undefined>
  /** For a ⋯ in a roving toolbar, which hands out its own tab stops. */
  tabIndex?: number
  /** Told as the list opens and closes (a group row keeps its hover popup shut while its ⋯ is open). */
  onOpenChange?: (open: boolean) => void
}

// The searchable list's panel, the ⋯'s, a picker's and a chat's ⌘K (chat/chat-actions.tsx) alike.
export const LIST_PANEL =
  'z-50 flex max-h-[min(360px,var(--radix-popover-content-available-height))] w-[min(280px,calc(100vw-16px))] flex-col overflow-hidden rounded-lg border material text-text shadow-floating outline-none'

/**
 * A row's ⋯ (PATTERNS.md → Actions, Rows): it opens the shared Actions list for the row's entries, the same list ⌘K
 * opens in a popup. Typing filters at once, ↑↓ move the gliding highlight, ↵ runs, Esc closes and focus goes back to
 * the ⋯. Danger rows sit last under a divider, in red. Headings and dividers given are dropped: it's one flat list.
 */
export function MoreMenu(props: MoreMenuProps) {
  const { label, items, disabled, hint = 'More', className = '', data, tabIndex, onOpenChange } = props
  const { align = 'end', side = 'bottom' } = props
  const [open, setShown] = useState(false)
  const setOpen = (next: boolean) => {
    setShown(next)
    onOpenChange?.(next)
  }
  const keys = useBindings()
  const focus = useKeptFocus()
  const trigger = (
    <Popover.Trigger asChild disabled={disabled}>
      <MoreButton label={label} className={className} disabled={disabled} tabIndex={tabIndex} {...data} />
    </Popover.Trigger>
  )
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {hint ? <Hint text={!open && hint}>{trigger}</Hint> : trigger}
      {/* Only while open: every row has a ⋯, and a closed list's portal is two Presence trees that show nothing. It has
          no closing animation to wait for, so it goes the moment it closes, as before. */}
      {open && (
        <Popover.Portal>
          <Popover.Content
            align={align}
            side={side}
            sideOffset={4}
            collisionPadding={8}
            // No animation: it's there at once, and gone at once (DESIGN.md, Motion).
            className={LIST_PANEL}
            onOpenAutoFocus={(e) => {
              e.preventDefault()
              focusList(e.currentTarget)
            }}
            onCloseAutoFocus={focus.onCloseAutoFocus}
            // A popover is a dialog to screen readers: it's named for its list.
            aria-label={label}
            data-menu
          >
            <MoreList label={label} items={typeof items === 'function' ? items() : items} keys={keys} close={() => setOpen(false)} pick={focus.pick} />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  )
}

/** The entries as Actions list entries: each one's index is its action, so a pick runs the entry it came from. */
type MoreListProps = {
  label: string
  items: readonly MenuEntry[]
  keys: ReturnType<typeof useBindings>
  close: () => void
  pick: (item: MenuItem) => void
  placeholder?: string
}
export function MoreList({ label, items, keys, close, pick, placeholder }: MoreListProps) {
  const own = items.filter(isItem)
  const { entries, firstDanger } = arrange(
    own.map((item, i) => ({
      label: item.label,
      action: { name: String(i) },
      ...(item.danger && { danger: true }),
      ...(item.disabled && { disabled: true }),
      ...(typeof item.disabled === 'string' ? { hint: item.disabled } : item.hint && { hint: item.hint }),
      ...(item.keys && { keys: item.keys }),
      ...(item.checked !== undefined && { checked: item.checked }),
    })),
  )
  return (
    <ActionsList
      label={label}
      entries={entries}
      firstDanger={firstDanger}
      keys={keys}
      placeholder={placeholder}
      iconOf={own.some((item) => item.icon !== undefined) ? (entry) => own[Number(entry.action?.name)]?.icon : undefined}
      run={(entry) => {
        const item = own[Number(entry.action?.name)]
        if (!item) return close()
        // Noted before the list closes, so its close knows whether to hand focus back.
        pick({ ...item, run: () => {} })
        close()
        item.run()
      }}
    />
  )
}

// ─── PickerList (a second list one entry opens: "Move to…") ─────────────────────────────────────────────────────

type PickerListProps = {
  /** Whether it's open; its owner opens it from an entry (focuses: true) and closes it on onClose. */
  open: boolean
  onClose: () => void
  /** What screen readers call the list: "Move Alpha to". */
  label: string
  items: readonly MenuEntry[]
  /** The search field's placeholder once the list is long enough for one: "Search groups". */
  placeholder?: string
}

/**
 * The choices one menu entry stands for ("Move to…" → each group, then New group…), as the same searchable Actions
 * list a ⋯ opens, under the row the entry came from. So a long list of look-alike entries ("Move to Work", "Move to
 * Play"…) is one entry in the menu, and one keyboard-first list after it: typing filters, ↑↓ move, ↵ picks, Esc closes.
 * It opens and closes at once, as menus do. Put it inside the row (positioned): it anchors to the row's whole box with
 * an invisible layer of its own, so it wraps nothing. Closed without a pick (or by a pick that doesn't move focus
 * itself), focus goes back to the row's own button.
 */
export function PickerList({ open, onClose, label, items, placeholder }: PickerListProps) {
  const keys = useBindings()
  const focus = useKeptFocus()
  const anchor = useRef<HTMLSpanElement>(null)
  return (
    <Popover.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Popover.Anchor asChild>
        <span ref={anchor} aria-hidden className="pointer-events-none absolute inset-0" data-picker-anchor />
      </Popover.Anchor>
      <Popover.Portal>
          <Popover.Content
            align="start"
            side="bottom"
            sideOffset={4}
            collisionPadding={8}
            className={LIST_PANEL}
            onOpenAutoFocus={(e) => {
              e.preventDefault()
              focusList(e.currentTarget)
            }}
            onCloseAutoFocus={(e) => {
              focus.onCloseAutoFocus(e)
              if (e.defaultPrevented) return
              // It has no trigger to go back to: the row's own button takes focus instead.
              e.preventDefault()
              anchor.current?.parentElement?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
            }}
            aria-label={label}
            data-menu
            data-picker
          >
            <MoreList label={label} items={items} keys={keys} close={onClose} pick={focus.pick} placeholder={placeholder} />
          </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
