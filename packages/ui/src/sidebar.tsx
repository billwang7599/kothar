import { lazy, Suspense, useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { AnimatePresence, m, useIsPresent, useReducedMotionConfig } from 'motion/react'
import { Dialog, HoverCard } from 'radix-ui'
import { bySpaceOrder, type ChatInfo, type ChatStatus, type ClientMessage, type EngineInfo, type SpaceGroup } from '@kothar/core/shared'
import { collapseGroup, useCollapsedGroups } from './collapsed-groups.ts'
import { Button, CHAT_NOUN, Chevron, ErrorText, Hint, MOTION, NAV_LABEL, showToast, useReturnFocus, useSettled, type ToastItem } from './controls.tsx'
import { foldChat, useFoldedChats } from './folded.ts'
import { chatTree, dotStatus, familyOf, folderName, folderOf, groupOf, workerRequests, type ChatView, type TreeRow } from './state.ts'
import { Keys } from './shortcuts-page.tsx'
import { actionFor, formatBinding, useBindings, type Binding } from './shortcuts.ts'
import { showsUnread } from './unread.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { ROW_GLIDE, ROW_SELECTED } from './row-states.ts'
import { ReorderSlide, useReorderRows, type ReorderItem } from './reorder.ts'
import { ContextMenu, MoreMenu, PickerList, type MenuItem } from './menu.tsx'
import { NameField, renameKeys } from './name-field.tsx'
import { DamagedSpaceRows, useDamagedSpaces } from './damaged-spaces.tsx'
import { moveSpace, moveTargets as spaceMoveTargets, spaceMenu } from './space-menu.ts'
import { Icon } from './panel-icons.tsx'
import { RovingContext, stopProps, useRoving, type Roving } from './sidebar-nav.tsx'
import { onServer } from './connection.ts'
import { BY_FINGER } from './layout.ts'

// Waiting is a ring, not a dot, so it reads without colour; the blinks rest under reduced motion. Idle draws nothing
// (status by exception, DESIGN.md): its 7 px slot stays empty, so a name never moves when its chat starts or stops.
const DOTS: Record<ChatStatus, string> = {
  idle: '',
  running: 'bg-green motion-safe:animate-blink',
  waiting: 'border-2 border-amber',
  // Amber means only "waiting on you": a chat on its way to idle blinks grey.
  stopping: 'bg-muted motion-safe:animate-blink',
}
/** A row's dot: its status's, or for an idle row the plain unread dot (as a folded group's), or none. */
const dotOf = (status: ChatStatus, unread: boolean) => (status === 'idle' && unread ? 'bg-text' : DOTS[status])
/** A row's status in words, for its name and description; an idle row says nothing unless it's unread. */
export function statusWords(status: ChatStatus, unread = false) {
  if (status === 'idle') return unread ? 'unread' : ''
  return status === 'waiting' ? 'waiting on you' : status
}
/** A folded row shows the busiest status among the workers it hides. */
const BUSIEST: ChatStatus[] = ['waiting', 'stopping', 'running', 'idle']
// Each level puts a worker's dot under its parent's name; deeper levels stop there, so a long chain of workers never
// pushes the row sideways. A top row's dot sits in the 16 px icon column the launchers, Home and New space share, and its
// name starts where theirs do (UI-11): the column's 16 px, then the 8 px gap. Each level is that 24 px further in, less
// the dot's 4 px inset, so the dot's left edge meets the parent's name.
const INDENTS = ['pl-8', 'pl-28', 'pl-52', 'pl-76']
// A space's status dot in the icon column: 4 px in and 5 px after (whole pixels, so it stays sharp), 16 px in all.
const DOT_IN_COLUMN = 'ml-4 mr-5'
// A row's ⋯: shown on hover, on keyboard focus, while its menu is open and always on touch screens. Its place is always
// kept (never display: none), so nothing in the row moves when the pointer comes in: the workers chevron beside it stays
// put under the click. Hidden, it still takes clicks (DESIGN.md, Revealed on hover): the browser doesn't always have
// :hover when a click lands (the first click into the window, after a menu closes under a still pointer, a tap), and a
// click-through ⋯ then opened the row instead. Keyboard focus only (:focus-visible, not focus-within): a mouse click
// focuses the row's button, and the menu hands focus back to its ⋯ on close, so focus-within kept the ⋯ up after the
// pointer left.
const ROW_ACTION =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none opacity-0 group-hover/row:opacity-100 ' +
  'group-has-[:focus-visible]/row:opacity-100 has-data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100'
// A group row's right side is three fixed slots, kept on every group row whatever its state (folded or not, hovered,
// with a dot or none), so each is one column down the list: the count (right-aligned, tabular, so 4 and 12 end at one
// edge), the status dot (an empty slot when there's none), and the ⋯ (its place kept at rest, as on every row). They
// share the space rows' grid: a group's count ends where a space's folded-subagent count does, its dot sits where
// that row's chevron is, and its ⋯ over theirs. The dot slot is centred on the chevron: change both together.
const GROUP_COUNT_SLOT = 'w-[19px] shrink-0 text-right text-xs text-faint tabular-nums'
const GROUP_DOT_SLOT = 'flex w-[19px] shrink-0 justify-center'
// The Spaces label's New group button: the same, shown on hover or focus with its place kept, and clickable hidden.
const LABEL_ACTION =
  'transition-opacity duration-120 ease-out motion-reduce:transition-none opacity-0 group-hover/label:opacity-100 ' +
  'focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
// While the sidebar is wide enough (its list's content at 216 px or more), every row keeps the same room at its end for
// the fold chevron and the ⋯, whether it has them or not, so folded-worker counts line up. The fold's room fits the
// chevron and a one-digit count; ten or more widens that row alone, by a digit. Narrower, the room goes to names. In
// px, not rem: the app's root font is 13px. Tailwind needs the classes in full.
const FOLD_SLOT_WIDE = '@min-[216px]:min-w-[33px]'
const MENU_SLOT_WIDE = 'hidden @min-[216px]:block w-[26px] shrink-0'
// On a touch screen the fold toggle keeps 44 px between its centre and the ⋯'s, so their finger squares don't overlap,
// and 12 px from the row's name, so its square (20 px wide, 44 px around) stops where the row starts.
const FOLD_BESIDE_MENU = { marginLeft: 12, marginRight: 22 }

// The groups move among themselves, as one more group of the shared reorder's items (no space's place is this).
const GROUPS = '\u0000groups'
// After a keyboard move, the row is focused again for this long, while the core's updates reorder the list.
const REFOCUS_MS = 1000
// A folded group's spaces pop out beside it on hover. The delays let the pointer cross from the row into the popup
// (Radix HoverCard keeps it open while the pointer is over either), and keep it from flashing as the pointer passes.
const PEEK_OPEN_MS = 200
const PEEK_CLOSE_MS = 150

// The peek popup's panel (a folded group's spaces), quiet like a menu's.
const MENU_PANEL = 'z-20 flex min-w-140 flex-col rounded-lg border bg-panel p-4 shadow-floating outline-none'

/**
 * A row's ⋯ (the shared searchable Actions list, menu.tsx), its place kept at rest and shown on hover or focus. A
 * right-click on the row (RowContext) lists the same entries in the same order.
 */
function RowMenu({ label, items, onOpenChange, roving }: { label: string; items: MenuItem[]; onOpenChange?: (open: boolean) => void; roving?: boolean }) {
  // In the list's one Tab stop the ⋯ is for the mouse: the keyboard opens the same list with ⌘K on the row (UI-09).
  return (
    <div className={`mr-2 shrink-0 ${ROW_ACTION}`} data-row-action>
      <MoreMenu label={`More for ${label}`} items={items} onOpenChange={onOpenChange} tabIndex={roving ? -1 : undefined} />
    </div>
  )
}

/** The row's right-click: the ⋯'s entries, in its order. */
function RowContext({ label, items, children }: { label: string; items?: MenuItem[]; children: ReactNode }) {
  if (!items) return children
  return (
    <ContextMenu label={label} items={items}>
      {children}
    </ContextMenu>
  )
}

// The shared reorder (reorder.ts), as a space's rows take it: the space they move with (a subagent's row moves with its
// space), and whether this row is the one that's pressed to drag it.
type Mover = ReturnType<typeof useReorderRows>
// How a dropped space's old row leaves when it lands in another group: straight away, as it's already out of view.
const GONE = { opacity: 0, transition: { duration: 0 } }
type Reorder = { mover: Mover; space: string; drags: boolean }

type RowProps = {
  row: TreeRow
  animate: boolean
  title: string
  // The chat's engine as the user knows it ("Claude Code"), for screen readers.
  engine: string
  selected: boolean
  // Shown as the chat's status while a worker below it waits for approval, since the user answers it here.
  status: ChatStatus
  // Bold: a space or Home whose own lead finished a turn the user hasn't seen.
  unread: boolean
  // In the sidebar list, rows keep room for the fold and ⋯ when the sidebar is wide. The group popup sizes itself to its
  // rows, so there they don't.
  narrowable?: boolean
  select: () => void
  menu?: MenuItem[]
  // The menu's Move to…: the places the space can go, listed under its row while open.
  moveTo?: { open: boolean; items: MenuItem[]; close: () => void }
  fold?: { folded: boolean; hidden: ChatView[]; toggle: () => void }
  reorder?: Reorder
  // Inside a sidebar group: one step further in.
  inGroup?: boolean
  // Renamed in place (name-field.tsx): its name turns into a field while active.
  rename?: Rename
  // Shown under its folded group only while it's the open chat (INTERACTIONS.md [08]).
  peeking?: boolean
  // Its key in the sidebar list's one Tab stop (UI-09); none in a group's popup, whose rows are tabbed as usual.
  roving?: string
  // The Actions list's keys as shown ("⌘K"), told to screen readers on a row with actions.
  actionKeys?: string
}

/** A row renamed in place: whether its field is open, what opens it, and what saving or cancelling does. */
type Rename = { active: boolean; start: () => void; done: (name: string) => void; cancel: () => void }

// The row whose name field just closed takes focus back as its button is drawn again (a ref, so no effect).
let refocusRow: string | null = null
const takeFocus = (id: string) => (el: HTMLElement | null) => {
  if (!el || refocusRow !== id) return
  refocusRow = null
  el.focus({ preventScroll: true })
}

function ChatRow(props: RowProps) {
  const { row, animate, title, engine, selected, status: own, unread, narrowable = true, select, menu, moveTo, fold, reorder, inGroup, rename, peeking, actionKeys } = props
  const roving = useRoving(props.roving)
  const { chat } = row
  const depth = row.depth + (inGroup ? 1 : 0)
  const status = fold?.folded ? BUSIEST.find((s) => [own, ...fold.hidden.map((c) => c.status)].includes(s))! : own
  const highlight = selected ? ROW_SELECTED : unread ? `text-text ${ROW_GLIDE}` : `text-muted hover:text-text ${ROW_GLIDE}`
  const words = statusWords(status, unread)
  const described = `${title} · ${engine}${chat.worker ? ' (subagent)' : ''}${words ? ` · ${words}` : ''}${menu && actionKeys ? ` · Actions: ${actionKeys}` : ''}`
  const home = chat.extension === 'home'
  // Dragged, the space (with its subagents' rows) lifts and follows the pointer while the rows it passes slide out of
  // its way, the same as every list (reorder.ts, INTERACTIONS.md [19]). Dropped into another group (or Pinned), it's
  // drawn anew there: the old row, leaving with the lift it had when let go, goes at once and unseen, since the rows that
  // slid already closed its room; the new one appears whole, where room was made for it, and settles in.
  // Whether the row is leaving is read in RowShell, not here: a presence change then redraws only the row's outer box,
  // not its name, ⋯ and tooltips.
  return (
    <RowContext label={chat.name} items={menu}>
    <RowShell className={highlight} animate={animate} reorder={reorder} peeking={peeking}>
      {rename?.active ? (
        // The name turns into its field where it stood, the dot kept, so nothing else in the row moves.
        <span className={`flex h-control min-w-0 flex-1 items-center gap-8 pr-2 ${INDENTS[Math.min(depth, INDENTS.length - 1)]}`} data-renaming={chat.id}>
          {home ? <HomeMark dot={dotOf(status, unread)} /> : <span aria-hidden className={`size-7 shrink-0 rounded-full ${DOT_IN_COLUMN} ${dotOf(status, unread)}`} />}
          <NameField
            label={`Rename ${chat.name}`}
            initial={chat.name}
            className="-ml-5"
            done={(name) => {
              refocusRow = chat.id
              rename.done(name)
            }}
            cancel={() => {
              refocusRow = chat.id
              rename.cancel()
            }}
          />
        </span>
      ) : (
      <Hint text={chat.name} whenCut align="start">
        <button
          ref={takeFocus(chat.id)}
          className={`flex h-control min-w-0 flex-1 items-center gap-8 pr-8 text-left whitespace-nowrap ${INDENTS[Math.min(depth, INDENTS.length - 1)]}`}
          aria-description={described}
          aria-keyshortcuts={[reorder?.drags && 'Alt+ArrowUp Alt+ArrowDown', rename && 'F2'].filter(Boolean).join(' ') || undefined}
          onClick={select}
          {...roving?.props}
          data-chat-id={chat.id}
          data-movable={reorder?.drags ? '' : undefined}
          {...(reorder?.drags && reorder.mover.handlers(reorder.space))}
          {...(rename
            ? renameKeys<HTMLButtonElement>(rename.start, reorder?.drags ? reorder.mover.onKeyDown(reorder.space) : undefined, true)
            : reorder?.drags && { onKeyDown: reorder.mover.onKeyDown(reorder.space) })}
        >
          {/* The status dot in the icon column; Home's house fills that column, so its dot sits on the house's corner. */}
          {home ? (
            <HomeMark dot={dotOf(status, unread)} status={status} stop={roving?.ref} />
          ) : (
            <span ref={roving?.ref} aria-hidden className={`size-7 shrink-0 rounded-full ${DOT_IN_COLUMN} ${dotOf(status, unread)}`} data-status={status} />
          )}
          {/* The name takes the rest of the row and keeps a few letters. */}
          <span
            className={`min-w-[2.5em] flex-1 truncate ${unread ? 'font-semibold' : ''}`}
            data-unread={unread || undefined}
          >
            {chat.name}
          </span>
          {words && <span className="sr-only" data-status-words>, {words}</span>}
        </button>
      </Hint>
      )}
      <span className={`flex shrink-0 justify-end ${narrowable ? FOLD_SLOT_WIDE : ''}`}>
        {fold && (
          <Hint text={fold.folded ? 'Show subagents' : 'Hide subagents'}>
            <Button
              variant="ghost"
              size="none"
              className="group mr-2 flex h-22 items-center gap-4 px-4 text-xs text-faint touch-hit"
              style={BY_FINGER ? FOLD_BESIDE_MENU : undefined}
              aria-label={fold.folded ? 'Show subagents' : 'Hide subagents'}
              aria-expanded={!fold.folded}
              data-open={fold.folded ? undefined : ''}
              data-fold-toggle
              tabIndex={roving ? -1 : undefined}
              onClick={fold.toggle}
            >
              {fold.folded && <span className="tabular-nums">{fold.hidden.length}</span>}
              <FoldChevron />
            </Button>
          </Hint>
        )}
      </span>
      {menu ? <RowMenu label={chat.name} items={menu} roving={!!roving} /> : narrowable && <span aria-hidden className={MENU_SLOT_WIDE} />}
      {moveTo && (
        <PickerList open={moveTo.open} onClose={moveTo.close} label={`Move ${chat.name} to`} items={moveTo.items} placeholder="Search groups" />
      )}
    </RowShell>
    </RowContext>
  )
}

/**
 * A row's outer box, the one part that knows whether the row is leaving (useIsPresent). Its children are drawn by
 * ChatRow, so when only the row's presence changes React keeps them as they are. What the right-click's trigger hands
 * its child (ref, handlers, data-state, style) goes on the box, as it did when the box was the trigger's child itself.
 */
type ShellProps = Omit<ComponentProps<typeof m.div>, 'className' | 'children'> & {
  className: string
  animate: boolean
  reorder?: Reorder
  peeking?: boolean
  children: ReactNode
}
function RowShell({ className, animate, reorder, peeking, children, style, ...trigger }: ShellProps) {
  const present = useIsPresent()
  const left = !present && !!reorder && reorder.mover.dragging === reorder.space
  const landed = !!reorder && reorder.mover.landed === reorder.space
  const moved = reorder?.mover.row(reorder.space)
  return (
    <m.div
      {...trigger}
      className={`group/row relative flex min-w-0 shrink-0 items-center rounded transition-[background-color,color,box-shadow] ${className}`}
      {...GLIDE_ROW}
      {...MOTION.collapse}
      initial={animate && !landed && MOTION.collapse.initial}
      exit={left ? GONE : MOTION.collapse.exit}
      data-reorder-row={reorder?.space}
      data-peeking={peeking || undefined}
      data-list-row
      {...moved}
      style={{ ...style, ...(left ? { display: 'none' } : moved?.style) }}
    >
      {children}
    </m.div>
  )
}

/**
 * Home's mark: the shared house icon (16 px, as Inbox's beside it) in the icon column, with its status dot on the house's
 * top-right corner, so the dot never pushes the name off the column every other row's starts at (UI-11).
 */
function HomeMark({ dot, status, stop }: { dot: string; status?: ChatStatus; stop?: (el: HTMLElement | null) => () => void }) {
  return (
    <span ref={stop} aria-hidden className="relative flex shrink-0" data-home-mark>
      <Icon icon="home" />
      {/* Kept when idle (an empty slot, as every row's), so the house never shifts when Home starts or stops. */}
      <span className={`absolute -top-1 -right-2 size-7 shrink-0 rounded-full ${dot}`} data-status={status} />
    </span>
  )
}

/** What the New space dialog is asked for. Renaming a space happens in place in the sidebar (name-field.tsx). */
export type NameRequest = { kind: 'new' }

type SidebarProps = {
  chats: ChatView[]
  selectedId: string
  // The user is looking at this window, so the open chat is being seen.
  looking?: boolean
  connected: boolean
  send: (m: ClientMessage) => void
  select: (chatId: string) => void
  askName: (request: NameRequest) => void
  // The New space shortcut, shown when the New space button is hovered.
  newSpaceKeys?: Binding | null
  // The user's groups of spaces, top to bottom (groups.json).
  groups?: SpaceGroup[]
  // The launchers (left-sidebar.tsx), first, above Home (a hairline between them).
  launchers?: ReactNode
  // The engines, so a row names its chat's engine ("Claude Code"), not its id.
  engines?: Pick<EngineInfo, 'id' | 'name'>[]
}

export function ChatNav({
  chats,
  selectedId,
  looking = true,
  connected,
  send,
  select,
  askName,
  newSpaceKeys,
  groups = [],
  launchers,
  engines = [],
}: SidebarProps) {
  const engineOf = (chat: ChatView) => engines.find((e) => e.id === chat.engine)?.name ?? chat.engine
  const offline = connected ? undefined : 'Lost connection to Kothar'
  const settled = useSettled(chats.length > 0)
  const damaged = useDamagedSpaces()
  const tree = chatTree(chats, groups)
  // When the order changes other than by a drag (⌥↑ / ⌥↓ once the core answers, another window), rows slide there.
  const reduce = !!useReducedMotionConfig()
  const list = useRef<HTMLElement>(null)
  const order = [...groups.map((g) => `group:${g.id}`), ...tree.active.map((r) => r.chat.id)]
  // Extension chats (Home) sort first; they sit above the spaces, apart from them.
  const firstSpace = tree.active.findIndex((r) => r.depth === 0 && !r.chat.extension)
  const split = firstSpace < 0 ? tree.active.length : firstSpace
  const folded = useFoldedChats()
  const collapsed = useCollapsedGroups()
  // A row is hidden while a chat above it is folded, unless it's the chat being viewed.
  const ancestors = (chat: ChatView): ChatView[] => {
    const parent = chats.find((c) => c.id === chat.parentId)
    return parent ? [parent, ...ancestors(parent)] : []
  }
  const shown = (row: TreeRow) => row.chat.id === selectedId || !ancestors(row.chat).some((c) => folded.has(c.id))
  const rootOf = (chat: ChatView) => ancestors(chat).at(-1) ?? chat
  const spaceRows = tree.active.slice(split)
  // Where a space sits: Pinned, a group (by id), or the ungrouped spaces ('').
  type Place = 'pinned' | string
  const placeOf = (space: ChatView): Place => (space.pinned ? 'pinned' : (groupOf(space, groups)?.id ?? ''))
  const rowsIn = (place: Place) => spaceRows.filter((r) => placeOf(rootOf(r.chat)) === place)
  const spacesIn = (place: Place) =>
    rowsIn(place)
      .filter((r) => r.depth === 0)
      .map((r) => r.chat)

  // A space opened while its group is folded (from ⌘O, the group's popup, a shortcut, a link or a notice) shows under
  // the group's header while it's the open one: just its row (and, for a subagent, the rows down to it), drawn from
  // selectedId alone. The group's saved fold never changes, so opening another chat folds the row away again.
  const selected = chats.find((c) => c.id === selectedId)
  const revealed = new Set(selected && !selected.archived ? [selected.id, ...ancestors(selected).map((c) => c.id)] : [])
  // Opening an archived chat opens the Archived fold, once per new open chat, so the user can still close it.
  const archivedFold = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (selected?.archived && archivedFold.current) archivedFold.current.open = true
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- on a new open chat only, not on every change to it
  }, [selectedId])

  // Naming a group inline: a new one (with the space that goes in it, from a space's menu) or a rename.
  const [naming, setNaming] = useState<{ kind: 'new'; chatId?: string } | { kind: 'rename'; groupId: string } | null>(
    null,
  )
  // The space whose Move to… list is open under its row.
  const [movingSpace, setMovingSpace] = useState<string | null>(null)
  // The space whose name is a field in its row, renamed in place.
  const [renamingSpace, setRenamingSpace] = useState<string | null>(null)
  // The list's one Tab stop (UI-09): the row last focused, until another chat opens; then the open chat's row again.
  const [stop, setStop] = useState<string | null>(null)
  const [stopFor, setStopFor] = useState(selectedId)
  if (stopFor !== selectedId) {
    setStopFor(selectedId)
    setStop(null)
  }
  const [lost] = useState(() => (key: string) => setStop((was) => (was === key ? null : was)))
  // The Archived fold's line goes once nothing is archived: then it's no longer the stop.
  const [archivedStop] = useState(() => () => () => lost('archived'))
  const actionKeys = formatBinding(useBindings().actions ?? null)
  const refocus = useRef<{ id: string; until: number } | null>(null)
  useEffect(() => {
    const pending = refocus.current
    if (!pending) return
    if (Date.now() > pending.until) refocus.current = null
    else document.querySelector<HTMLElement>(`nav [data-chat-id="${pending.id}"], nav [data-group-id="${pending.id}"]`)?.focus()
  }, [chats, groups])
  // group: into that group, or null for none; left out, the space stays in its own. With no index, an unpinned space
  // goes back where it was before it was pinned (the core keeps the spot).
  const move = (chat: ChatView, pinned: boolean, index?: number, group?: string | null) => moveSpace(send, chat, pinned, index, group)
  // Spaces and groups move through the shared reorder (reorder.ts), like every list: dragged or ⌥↑ / ⌥↓ (a
  // space's Move to… only changes its group). A space moves within Pinned, a group or the ungrouped ones, and can be dragged into any
  // of the others (the labels and group rows between them slide too); a group moves among the groups, its spaces with it.
  const places: Place[] = ['pinned', '', ...groups.map((g) => g.id)]
  const items: ReorderItem[] = connected
    ? [
        ...groups.map((g) => ({ id: g.id, label: g.name, group: GROUPS })),
        ...places.flatMap((place) => spacesIn(place).map((c) => ({ id: c.id, label: c.name, group: place }))),
      ]
    : []
  const mover = useReorderRows(
    items,
    (id, to, how) => {
      // From the keyboard the row keeps focus while the core's new order redraws the list.
      // oxlint-disable-next-line react/purity -- runs only from key, pointer and menu handlers, never during render
      if (how === 'key') refocus.current = { id, until: Date.now() + REFOCUS_MS }
      if (to.group === GROUPS) return send({ type: 'group.move', groupId: id, index: to.index })
      const chat = chats.find((c) => c.id === id)
      if (!chat) return
      // Into Pinned it pins; among unpinned spaces it joins their group (or none). Its own group is left as it is.
      const pinned = to.group === 'pinned'
      const into = pinned ? undefined : to.group || null
      move(chat, pinned, to.index, pinned || into === (groupOf(chat, groups)?.id ?? null) ? undefined : into)
    },
    // A space dropped onto a folded group glides into its header (its rows aren't drawn to settle among).
    { lanes: (group) => (group === GROUPS ? [GROUPS] : places), folded: (group) => collapsed.has(group) },
  )
  const reorder = (row: TreeRow): Reorder | undefined => {
    const space = rootOf(row.chat)
    if (!items.some((i) => i.id === space.id)) return undefined
    return { mover, space: space.id, drags: row.depth === 0 }
  }

  // The space's entries (space-menu.ts), the same ones ⌘K lists in its chat: renamed here in its row, and Move to…'s
  // list opening under the row (moveTargets).
  const chatMenu = (chat: ChatView): MenuItem[] =>
    spaceMenu(chat, {
      chats,
      send,
      offline,
      pinAt: spacesIn('pinned').length,
      rename: () => setRenamingSpace(chat.id),
      moveTo: () => setMovingSpace(chat.id),
    })
  const moveTargets = (chat: ChatView): MenuItem[] =>
    spaceMoveTargets(chat, { groups, send, offline, newGroup: () => setNaming({ kind: 'new', chatId: chat.id }) })
  const spaceRename = (chat: ChatView): Rename => ({
    active: renamingSpace === chat.id,
    start: () => setRenamingSpace(chat.id),
    done: (name) => {
      setRenamingSpace(null)
      send({ type: 'chat.rename', chatId: chat.id, name })
    },
    cancel: () => setRenamingSpace(null),
  })
  const pinnedRows = rowsIn('pinned')
  // peeking: shown under its folded group only while it's open (revealed). It isn't dragged from there, since the
  // group draws none of the rows it would move among; unfolded, the same row (same key) stays put and becomes movable.
  const row = (row: TreeRow, peeking = false) => {
    const { chat } = row
    const folder = folderOf(chats, chat) ?? 'Not tied to a folder'
    const below = familyOf(chats, chat.id).filter((c) => c.id !== chat.id && c.archived === chat.archived)
    const isFolded = folded.has(chat.id)
    const asksBelow = !chat.worker && workerRequests(chats, chat.id).length > 0
    const root = rootOf(chat)
    return (
      <ChatRow
        key={chat.id}
        row={row}
        animate={settled.current}
        title={`${chat.name}: ${folder}`}
        engine={engineOf(chat)}
        selected={chat.id === selectedId}
        status={asksBelow ? 'waiting' : dotStatus(chat)}
        unread={showsUnread(chat, looking && chat.id === selectedId)}
        select={() => select(chat.id)}
        menu={chat.extension || chat.worker ? undefined : chatMenu(chat)}
        // Kept mounted, so closing hands focus back to the row; the list is worked out only while open.
        moveTo={
          chat.extension || chat.worker
            ? undefined
            : { open: movingSpace === chat.id, items: movingSpace === chat.id ? moveTargets(chat) : [], close: () => setMovingSpace(null) }
        }
        fold={below.length ? { folded: isFolded, hidden: below, toggle: () => foldChat(chat.id, !isFolded) } : undefined}
        reorder={peeking ? undefined : reorder(row)}
        peeking={peeking}
        roving={`chat:${chat.id}`}
        actionKeys={actionKeys}
        inGroup={!root.archived && !root.extension && placeOf(root) !== 'pinned' && placeOf(root) !== ''}
        rename={chat.extension || chat.worker || !connected ? undefined : spaceRename(chat)}
      />
    )
  }

  const nameGroup = (name: string) => {
    if (!naming || !connected) return setNaming(null)
    if (naming.kind === 'new') send({ type: 'group.create', name, ...(naming.chatId && { chatId: naming.chatId }) })
    else send({ type: 'group.rename', groupId: naming.groupId, name })
    setNaming(null)
  }
  // Its spaces go back to the ungrouped ones, so Undo is enough: it brings the group back where it was, with them.
  const deleteGroup = (group: SpaceGroup, index: number) => {
    const chatIds = chats
      .filter((c) => c.group === group.id && !c.parentId && !c.extension)
      .sort(bySpaceOrder)
      .map((c) => c.id)
    send({ type: 'group.delete', groupId: group.id })
    showToast({
      message: `Deleted group “${group.name}”`,
      action: {
        label: 'Undo',
        run: () => send({ type: 'group.create', name: group.name, restore: { id: group.id, index, chatIds } }),
      },
    })
  }
  const groupBlock = (group: SpaceGroup, index: number) => {
    const rows = rowsIn(group.id)
    const isCollapsed = collapsed.has(group.id)
    const toggle = () => collapseGroup(group.id, !isCollapsed)
    // What a collapsed group hides: the busiest status among its spaces and their workers, and whether any is unread.
    const statuses = rows.map((r) =>
      !r.chat.worker && workerRequests(chats, r.chat.id).length > 0 ? 'waiting' : dotStatus(r.chat),
    )
    const unread = rows.some((r) => r.depth === 0 && showsUnread(r.chat, looking && r.chat.id === selectedId))
    // A space dragged over a folded group goes in at its top: the group lights up, since its rows can't open a gap.
    const into = isCollapsed && !!mover.dragging && mover.over?.group === group.id
    const menu: MenuItem[] = [
      {
        label: 'Rename',
        disabled: offline,
        run: () => setNaming({ kind: 'rename', groupId: group.id }),
        focuses: true,
      },
      { label: 'Delete group', danger: true, disabled: offline, run: () => deleteGroup(group, index) },
    ]
    const renaming = naming?.kind === 'rename' && naming.groupId === group.id
    // What the folded group's popup lists: its spaces, each showing the busiest status among it and its workers.
    const peek: Peek = {
      spaces: rows
        .filter((r) => r.depth === 0)
        .map((r) => {
          const below = rows.filter((w) => w.depth > 0 && rootOf(w.chat).id === r.chat.id).map((w) => dotStatus(w.chat))
          const own = !r.chat.worker && workerRequests(chats, r.chat.id).length > 0 ? 'waiting' : dotStatus(r.chat)
          return {
            chat: r.chat,
            title: `${r.chat.name}: ${folderOf(chats, r.chat) ?? 'Not tied to a folder'}`,
            engine: engineOf(r.chat),
            status: BUSIEST.find((s) => [own, ...below].includes(s))!,
            unread: showsUnread(r.chat, looking && r.chat.id === selectedId),
            selected: r.chat.id === selectedId,
          }
        }),
      blocked: !!mover.dragging,
      // Picked from the popup, the group stays folded and the space shows under it while open, like from ⌘O.
      select,
    }
    // How many of its spaces are in that top status (or unread, with nothing busy): shown beside the dot when it's more
    // than one.
    const top = BUSIEST.find((s) => statuses.includes(s)) ?? 'idle'
    const needing = peek.spaces.filter((space) => (top === 'idle' ? space.unread : space.status === top)).length
    return (
      <div
        key={`group:${group.id}`}
        role="group"
        aria-label={group.name}
        className="flex flex-col gap-1 rounded"
        data-reorder-row={connected ? group.id : undefined}
        {...(connected && mover.row(group.id))}
      >
        <GroupRow
          group={group}
          animate={settled.current}
          collapsed={isCollapsed}
          count={rows.filter((r) => r.depth === 0).length}
          status={top}
          unread={unread}
          needing={needing}
          toggle={toggle}
          menu={menu}
          renaming={renaming}
          rename={nameGroup}
          cancelRename={() => setNaming(null)}
          startRename={connected ? () => setNaming({ kind: 'rename', groupId: group.id }) : undefined}
          peek={peek}
          into={into}
          slide={mover.fixed(group.id)}
          drag={connected ? { press: mover.handlers(group.id), onKeyDown: mover.onKeyDown(group.id) } : undefined}
          actionKeys={actionKeys}
        />
        <AnimatePresence presenceAffectsLayout={false}>
          {isCollapsed
            ? rows.filter((r) => revealed.has(r.chat.id)).map((r) => row(r, true))
            : rows.filter(shown).map((r) => row(r))}
        </AnimatePresence>
      </div>
    )
  }
  // The stop when none is held (or it can't take focus): the open chat's row, which is always drawn unless archived,
  // else the list's first row. New group and New space can't take focus while offline.
  const top = tree.active[0]
  const fallback = selected && !selected.archived ? `chat:${selected.id}` : top ? `chat:${top.chat.id}` : 'new-space'
  const held = stop && (connected || (stop !== 'new-space' && stop !== 'new-group')) ? stop : null
  const roving: Roving = { stop: held ?? fallback, focus: setStop, lost }
  return (
    <RovingContext.Provider value={roving}>
    <ReorderSlide order={order} list={list} reduce={reduce}>
    {/* Its right side is scroll-inset's 14 px scrollbar gutter (pr-0); Firefox gets it as padding (styles.css). */}
    <nav ref={list} className="@container relative isolate flex min-w-0 flex-1 scroll-inset flex-col gap-1 overflow-x-hidden overflow-y-auto pt-10 pr-0 pb-8 pl-8" data-reorder onKeyDown={listKeys}>
      {/* One hover wash for the whole list, gliding from row to row (the launchers have their own). */}
      <HoverGlide />
      {launchers}
      {/* Home covers every space, so a hairline sets it apart from the launchers above it. Only between the two: with
          either gone (Home off, or every launcher hidden), the list starts on what's left, with no line dangling. */}
      <AnimatePresence initial={false} presenceAffectsLayout={false}>
        {launchers && split > 0 && (
          <m.div key="home-rule" role="separator" data-home-rule className="mx-8 my-12 h-px shrink-0 bg-border" {...MOTION.fade} />
        )}
      </AnimatePresence>
      <AnimatePresence presenceAffectsLayout={false}>{tree.active.slice(0, split).filter(shown).map((r) => row(r))}</AnimatePresence>
      {pinnedRows.length > 0 && (
        <>
          <h2 id="pinned-label" className={NAV_LABEL} data-reorder-fixed="pinned" style={mover.fixed('pinned')}>
            Pinned
          </h2>
          <div role="group" aria-labelledby="pinned-label" className="flex flex-col gap-1">
            <AnimatePresence presenceAffectsLayout={false}>{pinnedRows.filter(shown).map((r) => row(r))}</AnimatePresence>
          </div>
        </>
      )}
      {/* On a touch screen New group sits in the label's 44 px, so its finger square (touch-hit) leaves the row below. */}
      <div className="group/label flex items-center rounded" data-reorder-fixed="" style={BY_FINGER ? { ...mover.fixed(''), minHeight: 44 } : mover.fixed('')}>
        <h2 id="spaces-label" className={`${NAV_LABEL} flex-1 rounded`}>
          {CHAT_NOUN.many}
        </h2>
        <Hint text="New group" side="right">
          <Button
            variant="ghost"
            size="icon"
            aria-label="New group"
            className={`${BY_FINGER ? '' : 'mt-10 '}mr-2 ${LABEL_ACTION}`}
            disabled={!connected}
            onClick={() => setNaming({ kind: 'new' })}
            {...stopProps(roving, 'new-group')}
          >
            <FolderPlusIcon />
          </Button>
        </Hint>
      </div>
      {groups.map(groupBlock)}
      {naming?.kind === 'new' && (
        <GroupNameInput label="New group name" initial="" done={nameGroup} cancel={() => setNaming(null)} />
      )}
      <div role="group" aria-labelledby="spaces-label" className="flex flex-col gap-1">
        <AnimatePresence presenceAffectsLayout={false}>{rowsIn('').filter(shown).map((r) => row(r))}</AnimatePresence>
      </div>
      <DamagedSpaceRows spaces={damaged} connected={connected} send={send} />
      <Hint text={newSpaceKeys && <Keys binding={newSpaceKeys} />} side="right">
        {/* As wide and tall as a space row: its + in the icon column, its label where every name starts. It sits in the
            list, so the list's one wash glides onto it from the last space (GLIDE_ROW) rather than it lighting its own;
            held, it darkens a step like every glide row (styles.css). */}
        <button
          type="button"
          className="flex h-control w-full shrink-0 items-center gap-8 rounded px-8 text-muted enabled:hover:text-text disabled:text-faint"
          disabled={!connected}
          onClick={() => askName({ kind: 'new' })}
          {...stopProps(roving, 'new-space')}
          {...GLIDE_ROW}
          data-new-space
        >
          <Icon icon="plus" />
          New {CHAT_NOUN.one}
        </button>
      </Hint>

      {tree.archived.length > 0 && (
        <details
          ref={archivedFold}
          className="group mt-auto"
          // Folded shut, the rows inside can't be the stop: Tab would find nothing to land on.
          onToggle={(e) => {
            if (!e.currentTarget.open && stop?.startsWith('chat:') && tree.archived.some((r) => `chat:${r.chat.id}` === stop)) setStop(null)
          }}
        >
          <summary
            className={`list-none ${NAV_LABEL}`}
            {...stopProps(roving, 'archived')}
          >
            <FoldChevron />
            <span ref={archivedStop}>Archived ({tree.archived.filter((r) => r.depth === 0).length})</span>
          </summary>
          <AnimatePresence presenceAffectsLayout={false}>{tree.archived.filter(shown).map((r) => row(r))}</AnimatePresence>
        </details>
      )}
      <span role="status" aria-live="polite" className="sr-only" data-reorder-said>
        {mover.said}
      </span>
    </nav>
    </ReorderSlide>
    </RovingContext.Provider>
  )
}

/**
 * The sidebar list's keys (UI-09), Apple and Raycast style: ↑/↓ move between its rows (launchers, Home, groups, spaces,
 * New space), Home and End to its ends, → and ← show and hide a row's subagents or a group's spaces, and ⌘K (the
 * Actions keys), the context-menu key or ⇧F10 open the row's Actions, the same list its ⋯ opens. Enter opens the row,
 * as a button does. ⌥↑ / ⌥↓ (moving a row) and F2 (renaming it) are the row's own, handled before this.
 */
function listKeys(e: KeyboardEvent<HTMLElement>) {
  const list = e.currentTarget
  const target = e.target as HTMLElement
  // Not from a menu or popup drawn elsewhere (React passes their keys up through the portal), nor from a name field.
  if (e.defaultPrevented || !list.contains(target) || target.closest('input, textarea, [contenteditable="true"]')) return
  const box = target.closest<HTMLElement>('[data-list-row]')
  const own = target.closest<HTMLElement>('[data-roving]') ?? box?.querySelector<HTMLElement>('[data-roving]') ?? null
  if (!own) return
  const actions = actionFor(e.nativeEvent, { actions: () => {} }) === 'actions'
  if (actions || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey)) {
    const more = box?.querySelector<HTMLElement>('[data-row-action] button')
    // A row with no Actions (Home, a launcher) leaves ⌘K to the chat's.
    if (!more) return
    e.preventDefault()
    e.stopPropagation()
    more.click()
    return
  }
  if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const fold = own.hasAttribute('aria-expanded') ? own : box?.querySelector<HTMLElement>('[data-fold-toggle]')
    if (!fold) return
    e.preventDefault()
    if ((fold.getAttribute('aria-expanded') === 'true') === (e.key === 'ArrowLeft')) fold.click()
    return
  }
  const rows = [...list.querySelectorAll<HTMLElement>('[data-roving]')].filter((row) => {
    // A row folded away in the Archived fold isn't one to land on; the fold's own line is.
    const fold = row.closest('details')
    return !fold || fold.open || row.tagName === 'SUMMARY'
  })
  const at = rows.indexOf(own)
  const to =
    e.key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1)
    : e.key === 'ArrowUp' ? Math.max(at - 1, 0)
    : e.key === 'Home' ? 0
    : e.key === 'End' ? rows.length - 1
    : -1
  if (to < 0 || at < 0) return
  e.preventDefault()
  rows[to]!.focus()
}

// What a group's row needs to be dragged (reorder.ts): the press handlers and ⌥↑ / ⌥↓.
type GroupDrag = { press: ReturnType<Mover['handlers']>; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void }

type PeekSpace = { chat: ChatView; title: string; engine: string; status: ChatStatus; unread: boolean; selected: boolean }
/** A folded group's popup: its spaces, whether something (a drag) keeps it shut, and what picking one does. */
type Peek = {
  spaces: PeekSpace[]
  blocked: boolean
  select: (chatId: string) => void
}

type GroupRowProps = {
  group: SpaceGroup
  animate: boolean
  collapsed: boolean
  count: number
  status: ChatStatus
  unread: boolean
  // How many spaces are in `status` (or unread, when it's idle); a count shows beside the dot from two up.
  needing: number
  toggle: () => void
  menu: MenuItem[]
  renaming: boolean
  rename: (name: string) => void
  cancelRename: () => void
  // F2 on the row opens its name field (a double-click folds it); none while offline.
  startRename?: () => void
  // A space dragged over it while it's folded goes in.
  into: boolean
  // Its offset while a space dragged across it makes it slide (reorder.ts fixed).
  slide?: CSSProperties
  drag?: GroupDrag
  peek?: Peek
  // The Actions list's keys as shown ("⌘K"), told to screen readers.
  actionKeys?: string
}

const NEEDING: Record<ChatStatus, string> = { waiting: 'waiting', stopping: 'stopping', running: 'running', idle: 'unread' }
/** What a folded group's dot says to screen readers, from two up: "2 waiting", "3 unread". */
const needingLabel = (count: number, status: ChatStatus) => `${count} ${NEEDING[status]}`

/**
 * False once the component has unmounted. Radix's hover card can leave an open timer behind when it's opened twice
 * within its delay, so its callbacks check this before setting state.
 */
function useAlive() {
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  return alive
}

/** A group's row: its chevron and name; collapsed, how many spaces it holds and a dot when one is busy or unread. */
function GroupRow(props: GroupRowProps) {
  const { group, animate, collapsed, count, status, unread, toggle, menu, renaming, into, slide, drag, peek, actionKeys } = props
  const roving = useRoving(`group:${group.id}`)
  // Collapsed, a busy space inside shows its status here; unread with nothing busy shows a plain dot.
  const dot = collapsed && status !== 'idle' ? DOTS[status] : collapsed && unread ? 'bg-text' : undefined
  const dotLabel = props.needing > 1 ? needingLabel(props.needing, status) : statusWords(status, true)
  const [peeking, setPeeking] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const alive = useAlive()
  // The whole row (⋯ included) is what's hovered, so the pointer can cross the ⋯ on its way to the popup; the popup
  // opens just past the sidebar's edge rather than over it.
  const [gap, setGap] = useState(6)
  const button = useRef<HTMLButtonElement>(null)
  const measure = () => {
    const row = button.current?.parentElement
    const edge = row?.closest('nav')?.getBoundingClientRect().right
    if (row && edge !== undefined) setGap(Math.max(6, Math.round(edge - row.getBoundingClientRect().right) + 6))
  }
  // Only a folded group pops out (unfolded, its spaces are already in the sidebar), and never mid-drag, with its ⋯
  // menu open or while it's being renamed.
  const canPeek = !!peek && collapsed && !peek.blocked && !menuOpen && !renaming
  // Shut when something blocks it, so it doesn't pop back once the drag or menu is over.
  if (peeking && !canPeek) setPeeking(false)
  if (renaming) {
    return <GroupNameInput label="Group name" initial={group.name} done={props.rename} cancel={props.cancelRename} />
  }
  return (
    <HoverCard.Root
      open={peeking && canPeek}
      onOpenChange={(open) => {
        if (!alive.current) return
        if (open) measure()
        setPeeking(open && canPeek)
      }}
      openDelay={PEEK_OPEN_MS}
      closeDelay={PEEK_CLOSE_MS}
    >
      <RowContext label={group.name} items={menu}>
      <HoverCard.Trigger asChild>
        <m.div
          className={`group/row relative flex min-w-0 shrink-0 items-center rounded text-muted transition-colors hover:text-text ${ROW_GLIDE} ${into ? 'bg-accent/15 text-text ring-1 ring-accent' : ''}`}
          {...GLIDE_ROW}
          data-list-row
          data-reorder-fixed={group.id}
          style={slide}
          {...MOTION.collapse}
          initial={animate && MOTION.collapse.initial}
        >
          <Hint text={group.name} whenCut align="start">
            <button
              ref={button}
              className="group flex h-control min-w-0 flex-1 items-center gap-8 pr-2 pl-8 text-left whitespace-nowrap"
              aria-expanded={!collapsed}
              aria-description={actionKeys ? `Actions: ${actionKeys}` : undefined}
              {...roving?.props}
              data-open={collapsed ? undefined : ''}
              data-group-id={group.id}
              onClick={toggle}
              data-movable={drag ? '' : undefined}
              aria-keyshortcuts={[drag && 'Alt+ArrowUp Alt+ArrowDown', props.startRename && 'F2'].filter(Boolean).join(' ') || undefined}
              {...drag?.press}
              {...(props.startRename ? renameKeys<HTMLButtonElement>(props.startRename, drag?.onKeyDown) : { onKeyDown: drag?.onKeyDown })}
            >
              <ChevronColumn />
              <span ref={roving?.ref} className={`min-w-0 flex-1 truncate ${unread && collapsed ? 'font-semibold text-text' : ''}`}>
                {group.name}
              </span>
              {/* Three fixed slots: count, dot, then the ⋯ after the button. Only a folded group fills the first two. */}
              <span className="flex shrink-0 items-center" data-slots>
                <span className={GROUP_COUNT_SLOT} data-count-slot>
                  {collapsed && <span data-count>{count}</span>}
                </span>
                <span className={GROUP_DOT_SLOT} data-dot-slot>
                  {dot && (
                    <span
                      role="img"
                      aria-label={dotLabel}
                      className={`size-7 shrink-0 rounded-full ${dot}`}
                      data-status={status}
                      data-group-dot
                    />
                  )}
                </span>
              </span>
            </button>
          </Hint>
          <RowMenu
            label={group.name}
            items={menu}
            roving={!!roving}
            onOpenChange={(open) => {
              setMenuOpen(open)
              if (open) setPeeking(false)
            }}
          />
        </m.div>
      </HoverCard.Trigger>
      </RowContext>
      {peek && (
        <HoverCard.Portal>
          <HoverCard.Content asChild side="right" align="start" sideOffset={gap} collisionPadding={8} alignOffset={-4}>
            <m.div
              role="group"
              aria-label={`${group.name}: its ${CHAT_NOUN.many}`}
              data-group-peek={group.id}
              className={`${MENU_PANEL} max-h-[min(60vh,var(--radix-hover-card-content-available-height))] w-max max-w-[min(280px,calc(100vw-16px))] gap-1 overflow-y-auto`}
              initial={MOTION.menu.initial}
              animate={MOTION.menu.animate}
              transition={MOTION.menu.transition}
            >
              {peek.spaces.length === 0 ? (
                <p className="px-8 py-4 text-sm text-faint">No {CHAT_NOUN.many}.</p>
              ) : (
                peek.spaces.map((space) => (
                  <ChatRow
                    key={space.chat.id}
                    row={{ chat: space.chat, depth: 0 }}
                    animate={false}
                    title={space.title}
                    engine={space.engine}
                    selected={space.selected}
                    status={space.status}
                    unread={space.unread}
                    narrowable={false}
                    select={() => {
                      setPeeking(false)
                      peek.select(space.chat.id)
                    }}
                  />
                ))
              )}
            </m.div>
          </HoverCard.Content>
        </HoverCard.Portal>
      )}
    </HoverCard.Root>
  )
}

/** Names a group in place (the shared NameField), its chevron kept: Enter or clicking away saves, Esc cancels. */
function GroupNameInput({ label, initial, done, cancel }: { label: string; initial: string; done: (name: string) => void; cancel: () => void }) {
  return (
    <div className="flex h-control shrink-0 items-center gap-8 pr-8 pl-8" data-group-naming>
      <ChevronColumn />
      <NameField label={label} initial={initial} done={done} cancel={cancel} className="-ml-4" />
    </div>
  )
}

/**
 * The fold chevron, hidden from screen readers: its › is CSS content, which counts toward the name of the button or
 * summary it sits in, so a group read as "› Work" ("greater than Work"). aria-expanded already says open or shut.
 */
function FoldChevron() {
  return (
    <span aria-hidden="true" className="contents" data-fold-chevron>
      <Chevron />
    </span>
  )
}

/** A group's chevron, centred in the 16 px icon column, so the group's name starts where every row's does (UI-11). */
function ChevronColumn() {
  return (
    <span aria-hidden="true" className="flex w-16 shrink-0 justify-center" data-chevron-column>
      <FoldChevron />
    </span>
  )
}

function FolderPlusIcon() {
  return (
    <svg className="size-14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path
        d="M2 4.5V12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3a1 1 0 0 0-1 1ZM8 7.5v3.5M6.25 9.25h3.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}

type NameDialogProps = {
  request: NameRequest | null
  /** Every chat, so a new space can say its name is taken and see when it has been made. */
  chats?: Pick<ChatInfo, 'id' | 'name' | 'parentId' | 'extension'>[]
  toasts?: ToastItem[]
  /** The desktop app's folder picker; a browser types the path. */
  pickFolder?: (title?: string) => Promise<string | null>
  connected: boolean
  send: (m: ClientMessage) => void
  close: () => void
  /** Import from your setup instead: several folders at once, each its own space, and other apps' config. */
  importProjects?: () => void
}

/** Whether another space already has this name, ignoring case and spaces around it. */
export const nameTaken = (chats: NonNullable<NameDialogProps['chats']>, name: string) => {
  const wanted = name.trim().toLowerCase()
  return !!wanted && chats.some((c) => !c.parentId && !c.extension && c.name.trim().toLowerCase() === wanted)
}

/** New space: its name, then an optional folder that can fill the name in. Spaces are renamed in place, not here. */
export function NameDialog({ request, chats = [], toasts = [], pickFolder, connected, send, close, importProjects }: NameDialogProps) {
  const [shown, setShown] = useState<NameRequest | null>(null)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [named, setNamed] = useState(false)
  // A space made with a folder waits for the core: it may refuse the folder, and the dialog stays open to say why.
  const [sent, setSent] = useState<{ after: number; known: Set<string> } | null>(null)
  if (request && request !== shown) {
    setShown(request)
    setName('')
    setFolder('')
    setNamed(false)
    setSent(null)
  }
  const focus = useReturnFocus()
  // A space just made takes focus in its message box, unless another dialog is still open under this one.
  const created = useRef(false)
  const takenId = useId()
  const errorId = useId()
  const taken = nameTaken(chats, name)
  const error = sent ? toasts.findLast((t) => t.id > sent.after && t.kind === 'error')?.message : undefined
  const made = !!sent && !error && chats.some((c) => !sent.known.has(c.id))
  const waiting = !!sent && !error && !made
  useEffect(() => {
    if (!made) return
    created.current = true
    close()
  }, [made, close])
  const chooseFolder = (path: string) => {
    setFolder(path)
    setSent(null)
    if (!named) setName(path.trim() ? folderName(path.trim()) : '')
  }
  const pick = async () => {
    const picked = await pickFolder?.(`Choose a folder for the new ${CHAT_NOUN.one}`)
    if (picked) chooseFolder(picked)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!request || !connected || !name.trim() || waiting) return
    if (folder.trim()) {
      setSent({ after: toasts.at(-1)?.id ?? 0, known: new Set(chats.map((c) => c.id)) })
      send({ type: 'chat.create', name, folders: [folder.trim()] })
      return
    } else send({ type: 'chat.create', name })
    created.current = true
    close()
  }
  return (
    <Dialog.Root open={!!request} onOpenChange={(open) => open || close()}>
        {request && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 bg-backdrop" {...MOTION.popup} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={() => {
                created.current = false
                focus.remember()
              }}
              onCloseAutoFocus={(e) => {
                if (created.current && !document.querySelector('[role="dialog"][data-state="open"]')) e.preventDefault()
                else focus.restore(e)
              }}
            >
              <m.form
                className="fixed inset-0 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(420px,calc(100vw-32px))] flex-col gap-12 scroll-inset overflow-y-auto rounded-xl border bg-panel pt-14 pr-2 pb-16 pl-16 text-text shadow-overlay"
                {...MOTION.popup}
                onSubmit={submit}
              >
                <Dialog.Title className="display text-[16px] leading-[1.2]">
                  New {CHAT_NOUN.one}
                </Dialog.Title>
                <div className="flex flex-col gap-4">
                  <label className="flex flex-col gap-4">
                    <span className="text-muted">Name</span>
                    <input
                      value={name}
                      aria-describedby={taken ? takenId : undefined}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        setName(e.target.value)
                        setNamed(true)
                      }}
                    />
                  </label>
                  {taken && (
                    <p id={takenId} className="text-sm text-muted">
                      A {CHAT_NOUN.one} with this name exists.
                    </p>
                  )}
                </div>
                <div className="flex flex-col gap-4">
                  <label className="flex flex-col gap-4">
                    <span className="flex items-baseline gap-8">
                      <span className="text-muted">Folder</span>
                      <span className="text-sm text-faint">Optional</span>
                    </span>
                    <span className="flex gap-6">
                      <input
                        className="min-w-0 flex-1 font-mono text-sm"
                        value={folder}
                        placeholder="~/code/project"
                        spellCheck={false}
                        aria-invalid={error ? true : undefined}
                        aria-describedby={error ? errorId : undefined}
                        onChange={(e) => chooseFolder(e.target.value)}
                      />
                      {pickFolder && (
                        <Button type="button" disabled={!connected} onClick={() => void pick()}>
                          Choose…
                        </Button>
                      )}
                    </span>
                  </label>
                  {error && (
                    <div id={errorId}>
                      <ErrorText>{error}</ErrorText>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap justify-end gap-8">
                  {importProjects && (
                    <Hint text="Folders, MCP servers, skills and instructions">
                      <Button type="button" variant="ghost" className="mr-auto" disabled={!connected} onClick={importProjects}>
                        Import from your setup…
                      </Button>
                    </Hint>
                  )}
                  {/* Cancel and Create wrap as a pair, so a narrow window never leaves Create alone on a row. */}
                  <span className="ml-auto flex gap-8" data-dialog-buttons>
                    <Dialog.Close asChild>
                      {/* Ghost, so it never outweighs Create, the one main button (disabled-looking until there's a name). */}
                      <Button type="button" variant="ghost">
                        Cancel
                      </Button>
                    </Dialog.Close>
                    <Button variant="primary" disabled={!connected || !name.trim() || waiting}>
                      {waiting ? 'Creating…' : 'Create'}
                    </Button>
                  </span>
                </div>
              </m.form>
            </Dialog.Content>
          </Dialog.Portal>
        )}
    </Dialog.Root>
  )
}

// pl-7 plus the button's 1px border puts the gear in the icon column every list row above shares (UI-11).
const FOOTER_ROW = 'flex h-control w-full min-w-0 items-center gap-8 pr-8 pl-7 text-left'

type FooterProps = { settingsKeys?: Binding | null; openSettings: () => void }

// Computers (computers/*), only in the desktop app: one quiet This Mac row until it's opened, a server is shown, or one
// was added (the section leaves `kothar.computers` set). Its code loads only then.
const ComputersSection = lazy(() => import('./computers/section.tsx'))
const COMPUTERS_KEY = 'kothar.computers'

function Computers() {
  const [open, setOpen] = useState(() => onServer() || !!localStorage.getItem(COMPUTERS_KEY))
  const entry = (
    <Button variant="ghost" size="none" className={FOOTER_ROW} onClick={() => setOpen(true)} data-computers-entry>
      <Icon icon="terminal" />
      This Mac
    </Button>
  )
  return open ? <Suspense fallback={entry}><ComputersSection /></Suspense> : entry
}

/** The sidebar's bottom: Computers (desktop only), then Settings with its shortcut on hover. */
export function SidebarFooter({ settingsKeys, openSettings }: FooterProps) {
  return (
    <div className="flex flex-col gap-1 px-8 pb-10">
      {window.kothar?.servers && <Computers />}
      <Hint text={settingsKeys && <Keys binding={settingsKeys} />} side="right">
        <Button variant="ghost" size="none" className={FOOTER_ROW} onClick={openSettings} data-settings-row>
          <Icon icon="gear" />
          Settings
        </Button>
      </Hint>
    </div>
  )
}
