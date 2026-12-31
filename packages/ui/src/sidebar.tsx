import { useCallback, useRef, useState, type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { AnimatePresence, m, useReducedMotionConfig } from 'motion/react'
import type { ChatStatus, ClientMessage, EngineInfo } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, Hint, MOTION, NAV_LABEL, SECTION_LABEL, showToast, useCollapse, useEdgeFade, useSettled } from './controls.tsx'
import { foldChat, useFoldedChats } from './folded.ts'
import { chatTree, dotStatus, familyOf, folderOf, workerRequests, type ChatView, type TreeRow } from './state.ts'
import { Keys } from './shortcuts-page.tsx'
import { actionFor, formatBinding, useBindings, type Binding } from './shortcuts.ts'
import { showsUnread } from './unread.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { ROW_GLIDE, ROW_SELECTED } from './row-states.ts'
import { ReorderSlide, useReorderRows, type ReorderItem } from './reorder.ts'
import { ContextMenu, MoreMenu, type MenuItem } from './menu.tsx'
import { NameField, renameKeys } from './name-field.tsx'
import { DamagedSpaceRows } from './damaged-spaces.tsx'
import { useDamagedSpaces } from './damaged-spaces-store.ts'
import { spaceMenu, subagentMenu } from './space-menu.ts'
import { holdOrder, listedAt, olderOpen, openOlder, releaseOrder, SECTIONS, sectionOf, useOlder, useSpaceOrder, type Section } from './space-order.ts'
import { Icon } from './panel-icons.tsx'
import { RovingContext, stopProps, useRoving, type Roving } from './sidebar-nav.tsx'
import { onServer } from './connection.ts'
import { BY_FINGER } from './layout.ts'
import { lateView } from './late.ts'

// Waiting is a ring, not a dot, so it reads without colour; the blinks rest under reduced motion. Idle draws nothing
// (status by exception, DESIGN.md): its 7 px slot stays empty, so a name never moves when its chat starts or stops.
const DOTS: Record<ChatStatus, string> = {
  idle: '',
  running: 'bg-green motion-safe:animate-blink',
  waiting: 'border-2 border-amber',
  // Amber means only "waiting on you": a chat on its way to idle blinks grey.
  stopping: 'bg-muted motion-safe:animate-blink',
}
/** A row's dot: its status's, or for an idle row the plain unread dot (as a folded Older's), or none. */
const dotOf = (status: ChatStatus, unread: boolean) => (status === 'idle' && unread ? 'bg-text' : DOTS[status])
/** A row's status in words, for its name and description; an idle row says nothing unless it's unread. */
export function statusWords(status: ChatStatus, unread = false) {
  if (status === 'idle') return unread ? 'unread' : ''
  return status === 'waiting' ? 'waiting on you' : status
}
/** A folded row shows the busiest status among the workers it hides. */
const BUSIEST: ChatStatus[] = ['waiting', 'stopping', 'running', 'idle']
// Each level puts a worker's dot under its parent's name; deeper levels stop there, so a long chain of workers never
// pushes the row sideways. A top row's dot sits in the 16 px icon column the launchers and New space share, and its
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
// While the sidebar is wide enough (its list's content at 216 px or more), every row keeps the same room at its end for
// the fold chevron and the ⋯, whether it has them or not, so folded-worker counts line up. The fold's room fits the
// chevron and a one-digit count; ten or more widens that row alone, by a digit. Narrower, the room goes to names. In
// px, not rem: the app's root font is 13px. Tailwind needs the classes in full.
const FOLD_SLOT_WIDE = '@min-[216px]:min-w-[33px]'
const MENU_SLOT_WIDE = 'hidden @min-[216px]:block w-[26px] shrink-0'
// On a touch screen the fold toggle keeps 44 px between its centre and the ⋯'s, so their finger squares don't overlap,
// and 12 px from the row's name, so its square (20 px wide, 44 px around) stops where the row starts.
const FOLD_BESIDE_MENU = { marginLeft: 12, marginRight: 22 }

// A space being named: its field going, however it goes, lets the list move again (a ref, so no effect).
const naming = () => () => releaseOrder('naming')

/**
 * A row's ⋯ (the shared searchable Actions list, menu.tsx), its place kept at rest and shown on hover or focus. A
 * right-click on the row (RowContext) lists the same entries in the same order.
 */
function RowMenu({ label, items, roving }: { label: string; items: MenuItem[]; roving?: boolean }) {
  // In the list's one Tab stop the ⋯ is for the mouse: the keyboard opens the same list with ⌘K on the row (UI-09).
  return (
    <div className={`mr-2 shrink-0 ${ROW_ACTION}`} data-row-action>
      <MoreMenu label={`More for ${label}`} items={items} tabIndex={roving ? -1 : undefined} />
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

// The shared reorder (reorder.ts), as a pinned space's rows take it (a subagent's row moves with its space), and whether
// this row is the one that's pressed to drag it.
type Mover = ReturnType<typeof useReorderRows>
type Reorder = { mover: Mover; drags: boolean }

type RowProps = {
  row: TreeRow
  animate: boolean
  title: string
  // The chat's engine as the user knows it ("Claude Code"), for screen readers.
  engine: string
  selected: boolean
  // Shown as the chat's status while a worker below it waits for approval, since the user answers it here.
  status: ChatStatus
  // Bold: a space whose own lead finished a turn the user hasn't seen.
  unread: boolean
  select: () => void
  menu?: MenuItem[]
  fold?: { folded: boolean; hidden: ChatView[]; toggle: () => void }
  // The space it's in: itself, or the one its subagent is below.
  space: string
  // Only the pinned ones are put in order by hand.
  reorder?: Reorder
  // Renamed in place (name-field.tsx): its name turns into a field while active.
  rename?: Rename
  // Its key in the sidebar list's one Tab stop (UI-09).
  roving?: string
  // The Actions list's keys as shown ("⌘K"), told to screen readers on a row with actions.
  actionKeys?: string
}

/** A row renamed in place: whether its field is open, what opens it, and what saving or cancelling does. */
type Rename = { active: boolean; start: () => void; done: (name: string) => void | false; cancel: () => void }
const NOT_RENAMED = 'Not renamed: Kothar isn’t connected. The new name is still in the sidebar, to save once it’s back.'

// The row whose name field just closed takes focus back as its button is drawn again (a ref, so no effect).
let refocusRow: string | null = null
const takeFocus = (id: string) => (el: HTMLElement | null) => {
  if (!el || refocusRow !== id) return
  refocusRow = null
  el.focus({ preventScroll: true })
}

function ChatRow(props: RowProps) {
  const { row, animate, title, engine, selected, status: own, unread, select, menu, fold, space, reorder, rename, actionKeys } = props
  const roving = useRoving(props.roving)
  const { chat } = row
  const status = fold?.folded ? BUSIEST.find((s) => [own, ...fold.hidden.map((c) => c.status)].includes(s))! : own
  const highlight = selected ? ROW_SELECTED : unread ? `text-text ${ROW_GLIDE}` : `text-muted hover:text-text ${ROW_GLIDE}`
  const words = statusWords(status, unread)
  const described = `${title} · ${engine}${chat.worker ? ' (subagent)' : ''}${words ? ` · ${words}` : ''}${menu && actionKeys ? ` · Actions: ${actionKeys}` : ''}`
  // Dragged, a pinned space (with its subagents' rows) lifts and follows the pointer while the rows it passes slide out of
  // its way, the same as every list (reorder.ts, INTERACTIONS.md [19]).
  // Whether the row is leaving is read in RowShell, not here: a presence change then redraws only the row's outer box,
  // not its name, ⋯ and tooltips.
  return (
    <RowContext label={chat.name} items={menu}>
    <RowShell className={highlight} animate={animate} space={space} reorder={reorder}>
      {rename?.active ? (
        // The name turns into its field where it stood, the dot kept, so nothing else in the row moves.
        <span className={`flex h-control min-w-0 flex-1 items-center gap-8 pr-2 ${INDENTS[Math.min(row.depth, INDENTS.length - 1)]}`} data-renaming={chat.id} ref={naming}>
          <span aria-hidden className={`size-7 shrink-0 rounded-full ${DOT_IN_COLUMN} ${dotOf(status, unread)}`} />
          <NameField
            label={`Rename ${chat.name}`}
            initial={chat.name}
            className="-ml-5"
            done={(name) => {
              if (rename.done(name) === false) return false
              refocusRow = chat.id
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
          className={`flex h-control min-w-0 flex-1 items-center gap-8 pr-8 text-left whitespace-nowrap ${INDENTS[Math.min(row.depth, INDENTS.length - 1)]}`}
          aria-description={described}
          aria-keyshortcuts={[reorder?.drags && 'Alt+ArrowUp Alt+ArrowDown', rename && 'F2'].filter(Boolean).join(' ') || undefined}
          onClick={select}
          {...roving?.props}
          data-chat-id={chat.id}
          data-movable={reorder?.drags ? '' : undefined}
          {...(reorder?.drags && reorder.mover.handlers(space))}
          {...(rename
            ? renameKeys<HTMLButtonElement>(rename.start, reorder?.drags ? reorder.mover.onKeyDown(space) : undefined, true)
            : reorder?.drags && { onKeyDown: reorder.mover.onKeyDown(space) })}
        >
          {/* The status dot, in the icon column. */}
          <span ref={roving?.ref} aria-hidden className={`size-7 shrink-0 rounded-full ${DOT_IN_COLUMN} ${dotOf(status, unread)}`} data-status={status} />
          {/* The name takes the rest of the row and keeps a few letters. An Arabic or Hebrew one reads from its own side
              (dir), so it's cut at its end too, and stays beside the dot like the rest. */}
          <span
            dir="auto"
            className={`min-w-[2.5em] flex-1 truncate ${unread ? 'font-semibold' : ''}`}
            data-unread={unread || undefined}
          >
            {chat.name}
          </span>
          {words && <span className="sr-only" data-status-words>, {words}</span>}
        </button>
      </Hint>
      )}
      <span className={`flex shrink-0 justify-end ${FOLD_SLOT_WIDE}`}>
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
      {menu ? <RowMenu label={chat.name} items={menu} roving={!!roving} /> : <span aria-hidden className={MENU_SLOT_WIDE} />}
    </RowShell>
    </RowContext>
  )
}

/**
 * A row's outer box, the one part that knows whether the row is leaving (useCollapse). Its children are drawn by
 * ChatRow, so when only the row's presence changes React keeps them as they are. What the right-click's trigger hands
 * its child (ref, handlers, data-state, style) goes on the box, as it did when the box was the trigger's child itself.
 */
type ShellProps = Omit<ComponentProps<typeof m.div>, 'className' | 'children'> & {
  className: string
  animate: boolean
  space: string
  reorder?: Reorder
  children: ReactNode
}
function RowShell({ className, animate, space, reorder, children, style, ...trigger }: ShellProps) {
  const moved = reorder?.mover.row(space)
  const collapse = useCollapse(animate)
  return (
    <m.div
      {...trigger}
      className={`group/row relative flex min-w-0 shrink-0 items-center rounded transition-[background-color,color,box-shadow] ${className}`}
      {...GLIDE_ROW}
      {...collapse}
      data-reorder-row={space}
      data-list-row
      {...moved}
      style={{ ...style, ...moved?.style }}
    >
      {children}
    </m.div>
  )
}

/** What the New space dialog is asked for. Renaming a space happens in place in the sidebar (name-field.tsx). */
export type NameRequest = { kind: 'new'; forInbox?: true }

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
  // The launchers (left-sidebar.tsx), first, above extensions' own chats (a hairline between them).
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
  launchers,
  engines = [],
}: SidebarProps) {
  const engineOf = (chat: ChatView) => engines.find((e) => e.id === chat.engine)?.name ?? chat.engine
  const offline = connected ? undefined : 'Lost connection to Kothar'
  const settled = useSettled(chats.length > 0)
  const damaged = useDamagedSpaces()
  useSpaceOrder()
  useOlder()
  const tree = chatTree(chats, listedAt)
  // When the order changes other than by a drag (a space written to, ⌥↑ / ⌥↓ once the core answers), rows slide there.
  const reduce = !!useReducedMotionConfig()
  const list = useRef<HTMLElement>(null)
  // With no scrollbar at rest, a list cut between two rows would look whole.
  const [fade] = useEdgeFade<HTMLElement>('y')
  const listed = useCallback((nav: HTMLElement | null) => {
    list.current = nav
    const unfade = fade(nav)
    // The browser's own leave: React's isn't told when what the pointer went to (a menu) is gone.
    const left = () => releaseOrder('pointer')
    nav?.addEventListener('pointerleave', left)
    return () => {
      nav?.removeEventListener('pointerleave', left)
      left()
      unfade?.()
    }
  }, [fade])
  // Extensions' own chats sort first; they sit above the spaces, apart from them.
  const firstSpace = tree.findIndex((r) => r.depth === 0 && !r.chat.extension)
  const split = firstSpace < 0 ? tree.length : firstSpace
  const folded = useFoldedChats()
  // Found by id, and the rows sorted into their places once: looked up through every chat for every row, they slowed
  // every draw of a big sidebar.
  const byId = new Map(chats.map((c) => [c.id, c]))
  // A row is hidden while a chat above it is folded, unless it's the chat being viewed.
  const ancestors = (chat: ChatView): ChatView[] => {
    const parent = chat.parentId === undefined ? undefined : byId.get(chat.parentId)
    return parent ? [parent, ...ancestors(parent)] : []
  }
  const shown = (row: TreeRow) => row.chat.id === selectedId || !ancestors(row.chat).some((c) => folded.has(c.id))
  const rootOf = (chat: ChatView) => ancestors(chat).at(-1) ?? chat
  // The open space shows under a folded Older while it's the open one: just its row (and, for a subagent, the rows down to
  // it), drawn from selectedId alone. The fold never changes, so opening another space folds the row away again.
  const selected = byId.get(selectedId)
  const revealed = new Set(selected ? [selected.id, ...ancestors(selected).map((c) => c.id)] : [])
  const spaces = tree.slice(split).filter((r) => r.depth === 0).map((r) => r.chat)
  const olderShown = olderOpen(spaces)

  // The space whose name is a field in its row, renamed in place.
  const [renamingSpace, setRenamingSpace] = useState<string | null>(null)
  const nameSpace = (id: string) => {
    holdOrder('naming', chats)
    setRenamingSpace(id)
  }
  // The list's one Tab stop (UI-09): the row last focused, until another chat opens; then the open chat's row again.
  const [stop, setStop] = useState<string | null>(null)
  const [stopFor, setStopFor] = useState(selectedId)
  if (stopFor !== selectedId) {
    setStopFor(selectedId)
    setStop(null)
  }
  const [lost] = useState(() => (key: string) => setStop((was) => (was === key ? null : was)))
  const actionKeys = formatBinding(useBindings().actions ?? null)
  // Only the pinned spaces are put in order by hand, through the shared reorder (reorder.ts); the rest sort themselves.
  const pinned: ReorderItem[] = connected ? spaces.filter((c) => c.pinned).map((c) => ({ id: c.id, label: c.name })) : []
  const mover = useReorderRows(pinned, (id, to) => send({ type: 'chat.move', chatId: id, pinned: true, index: to.index }))
  // The space's entries (space-menu.ts), the same ones ⌘K lists in its chat: renamed here in its row.
  const chatMenu = (chat: ChatView): MenuItem[] => spaceMenu(chat, { chats, send, offline, rename: () => nameSpace(chat.id) })
  // A subagent's row has a ⋯ only once a restart left it over, to remove it.
  const leftOverMenu = (chat: ChatView): MenuItem[] | undefined => {
    const items = subagentMenu(chat, { chats, send, offline })
    return items.length ? items : undefined
  }
  const spaceRename = (chat: ChatView): Rename => ({
    active: renamingSpace === chat.id,
    start: () => nameSpace(chat.id),
    done: (name) => {
      if (!connected) {
        showToast({ message: NOT_RENAMED })
        return false
      }
      setRenamingSpace(null)
      send({ type: 'chat.rename', chatId: chat.id, name })
    },
    cancel: () => setRenamingSpace(null),
  })
  // Waiting too while a subagent below it asks, since the user answers it here.
  const statusOf = (chat: ChatView): ChatStatus => (!chat.worker && workerRequests(chats, chat.id).length > 0 ? 'waiting' : dotStatus(chat))
  const unreadOf = (chat: ChatView) => showsUnread(chat, looking && chat.id === selectedId)
  const row = (row: TreeRow) => {
    const { chat } = row
    const folder = folderOf(chats, chat) ?? 'Not tied to a folder'
    const below = familyOf(chats, chat.id).slice(1)
    const isFolded = folded.has(chat.id)
    const root = rootOf(chat)
    return (
      <ChatRow
        key={chat.id}
        row={row}
        animate={settled.current}
        title={`${chat.name}: ${folder}`}
        engine={engineOf(chat)}
        selected={chat.id === selectedId}
        status={statusOf(chat)}
        unread={unreadOf(chat)}
        select={() => select(chat.id)}
        menu={chat.extension ? undefined : chat.worker ? leftOverMenu(chat) : chatMenu(chat)}
        fold={below.length ? { folded: isFolded, hidden: below, toggle: () => foldChat(chat.id, !isFolded) } : undefined}
        space={root.id}
        reorder={pinned.some((p) => p.id === root.id) ? { mover, drags: row.depth === 0 } : undefined}
        roving={`chat:${chat.id}`}
        actionKeys={actionKeys}
        // A name being typed as the connection goes stays in its field.
        rename={chat.extension || chat.worker || (!connected && renamingSpace !== chat.id) ? undefined : spaceRename(chat)}
      />
    )
  }

  // One flat list, headings and rows alike, so a space that goes to another section keeps its row: it glides there, and
  // the focus in it stays.
  const listing: ReactNode[] = []
  const drawn: string[] = []
  const hidden: ChatView[] = []
  let under: Section | undefined
  for (const r of tree.slice(split)) {
    if (r.depth === 0 && sectionOf(r.chat) !== under) {
      under = sectionOf(r.chat)
      drawn.push(`section:${under}`)
      // Older's says what it hides, so it's drawn once that's known.
      if (under !== 'older') {
        listing.push(
          <h2 key={`section:${under}`} className={NAV_LABEL} data-reorder-fixed={under}>
            {SECTIONS[under]}
          </h2>,
        )
      }
    }
    if (under === 'older' && !olderShown && !revealed.has(r.chat.id)) hidden.push(r.chat)
    else if (shown(r)) {
      drawn.push(r.chat.id)
      listing.push(row(r))
    }
  }
  if (under === 'older') {
    const older = (
      <OlderLabel
        key="section:older"
        open={olderShown}
        count={spaces.filter((c) => sectionOf(c) === 'older').length}
        status={BUSIEST.find((s) => hidden.some((c) => statusOf(c) === s)) ?? 'idle'}
        unread={hidden.some(unreadOf)}
      />
    )
    listing.splice(drawn.indexOf('section:older'), 0, older)
  }
  // The stop when none is held (or it can't take focus): the open chat's row, which is always drawn, else the list's first
  // row. New space can't take focus while offline.
  const top = tree[0]
  const fallback = selected ? `chat:${selected.id}` : top && !hidden.includes(top.chat) ? `chat:${top.chat.id}` : 'new-space'
  const held = stop && (connected || stop !== 'new-space') ? stop : null
  const roving: Roving = { stop: held ?? fallback, focus: setStop, lost }
  return (
    <RovingContext.Provider value={roving}>
    <ReorderSlide order={drawn} list={list} reduce={reduce}>
    {/* Its right side is scroll-inset's 14 px scrollbar gutter (pr-0); Firefox gets it as padding (styles.css). */}
    <nav ref={listed} className="edge-fade-y @container relative isolate flex min-w-0 flex-1 scroll-inset flex-col gap-1 overflow-x-hidden overflow-y-auto pt-10 pr-0 pb-8 pl-8" data-reorder onKeyDown={listKeys} onPointerOver={(e) => pointerIn(e, chats)}>
      {/* One hover wash for the whole list, gliding from row to row (the launchers have their own). */}
      <HoverGlide />
      {launchers}
      {/* A hairline sets extensions' own chats apart from the launchers above them. Only between the two: with either
          gone, the list starts on what's left, with no line dangling. */}
      <AnimatePresence initial={false} presenceAffectsLayout={false}>
        {launchers && split > 0 && (
          <m.div key="home-rule" role="separator" data-home-rule className="mx-8 my-12 h-px shrink-0 bg-border" {...MOTION.fade} />
        )}
      </AnimatePresence>
      <AnimatePresence presenceAffectsLayout={false}>{tree.slice(0, split).filter(shown).map((r) => row(r))}</AnimatePresence>
      <AnimatePresence presenceAffectsLayout={false}>{listing}</AnimatePresence>
      <DamagedSpaceRows spaces={damaged} connected={connected} send={send} />
      <Hint text={newSpaceKeys && <Keys binding={newSpaceKeys} />} side="right">
        {/* As wide and tall as a space row: its + in the icon column, its label where every name starts. It sits in the
            list, so the list's one wash glides onto it from the last space (GLIDE_ROW) rather than it lighting its own;
            held, it darkens a step like every glide row (styles.css). */}
        <button
          type="button"
          className="mt-10 flex h-control w-full shrink-0 items-center gap-8 rounded px-8 text-muted enabled:hover:text-text disabled:text-faint"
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

      <span role="status" aria-live="polite" className="sr-only" data-reorder-said>
        {mover.said}
      </span>
    </nav>
    </ReorderSlide>
    </RovingContext.Provider>
  )
}

/**
 * The sidebar list's keys (UI-09), Apple and Raycast style: ↑/↓ move between its rows (launchers, spaces, Older,
 * New space), Home and End to its ends, → and ← show and hide a row's subagents or Older's spaces, and ⌘K (the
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
    // A row with no Actions (a launcher) leaves ⌘K to the chat's.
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
  const rows = [...list.querySelectorAll<HTMLElement>('[data-roving]')]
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

/** The list holds still under a pointer (space-order.ts); a finger isn't one that rests there. */
function pointerIn(e: PointerEvent<HTMLElement>, chats: ChatView[]) {
  // Not from a menu drawn elsewhere: React passes its events up through the portal.
  if (e.pointerType !== 'touch' && e.currentTarget.contains(e.target as Node)) holdOrder('pointer', chats)
}

/** Older's heading, which folds it. Folded, it says how many spaces are in it, and what the hidden ones are up to. */
function OlderLabel({ open, count, status, unread }: { open: boolean; count: number; status: ChatStatus; unread: boolean }) {
  const roving = useRoving('older')
  const words = open ? '' : statusWords(status, unread)
  return (
    <h2 className="mt-10 shrink-0" data-reorder-fixed="older" data-list-row>
      <button
        type="button"
        className={`group h-control w-full rounded px-8 text-left hover:text-text ${SECTION_LABEL} ${ROW_GLIDE}`}
        aria-expanded={open}
        data-open={open ? '' : undefined}
        data-older
        onClick={() => openOlder(!open)}
        {...roving?.props}
        {...GLIDE_ROW}
      >
        <span ref={roving?.ref}>{SECTIONS.older}</span>
        <FoldChevron />
        {!open && <span className="ml-auto text-xs tabular-nums">{count}</span>}
        {words && <span role="img" aria-label={words} className={`size-7 shrink-0 rounded-full ${dotOf(status, unread)}`} data-status={status} data-older-dot />}
      </button>
    </h2>
  )
}

/**
 * The fold chevron, hidden from screen readers: its › is CSS content, which counts toward the name of the button or
 * summary it sits in, so Older read as "Older ›" ("Older greater than"). aria-expanded already says open or shut.
 */
function FoldChevron() {
  return (
    <span aria-hidden="true" className="contents" data-fold-chevron>
      <Chevron />
    </span>
  )
}

// pl-7 plus the button's 1px border puts the gear in the icon column every list row above shares (UI-11).
const FOOTER_ROW = 'flex h-control w-full min-w-0 items-center gap-8 pr-8 pl-7 text-left'

type FooterProps = { settingsKeys?: Binding | null; openSettings: () => void }

// Computers (computers/*), only in the desktop app: one quiet This Mac row until it's opened, a server is shown, or one
// was added (the section leaves `kothar.computers` set). Its code loads only then.
// If its code doesn't load, Try again shows in its place (late.ts).
const ComputersSection = lateView(() => import('./computers/section.tsx').then((m) => m.default), { fallback: () => <ThisMac /> })
const COMPUTERS_KEY = 'kothar.computers'

const ThisMac = ({ open }: { open?: () => void }) => (
  <Button variant="ghost" size="none" className={FOOTER_ROW} onClick={open} data-computers-entry>
    <Icon icon="terminal" />
    This Mac
  </Button>
)

function Computers() {
  const [open, setOpen] = useState(() => onServer() || !!localStorage.getItem(COMPUTERS_KEY))
  return open ? <ComputersSection /> : <ThisMac open={() => setOpen(true)} />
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
