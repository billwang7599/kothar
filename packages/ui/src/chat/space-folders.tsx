// A space's folders and files, where agents edit each, its work folder and its install command: a small panel opened
// from the folder button in the chat's top bar. It replaced the Context tab's Folders section. Folders and files dropped
// on the button or the panel are added to the space. Core messages are the Context tab's (context.add and the rest).
import { useRef, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Popover } from 'radix-ui'
import type { ClientMessage, ContextItem } from '@kothar/core/shared'
import { Button, Hint, MOTION, showToast } from '../controls.tsx'
import { dropFailureText, FolderIcon, useDropPaths, type DropFailure, type droppedPaths, type Pickers } from '../context-parts.tsx'
import { lateView } from '../late.ts'
import { ask } from '../context-saves.ts'
import { onPairedDevice } from '../paired-device.ts'
import { usePathsShown } from '../paths.ts'
import { folderName, lineOf, type ChatView, type State } from '../state.ts'
import type { FoldersBody as Body } from './folders-body.tsx'
import { HEADER_GIVES_WAY } from './header-gives-way.ts'

export const FOLDERS_TITLE = 'Folders and files'

// Asks the open chat's folders panel to open (an empty space's Add a folder in a browser tab, where a path is typed):
// each call bumps the count, and the panel opens when it changes.
let openAsks = 0
const openListeners = new Set<() => void>()
export function openFoldersPanel() {
  openAsks++
  for (const listener of openListeners) listener()
}
const subscribeOpen = (listener: () => void) => {
  openListeners.add(listener)
  return () => openListeners.delete(listener)
}
const openAsked = () => openAsks
/** The button's words for a space with no folder yet. */
export const NO_FOLDER_LABEL = 'Add a folder'
/** The same where one can't be added: on a paired device, and in a subagent's view-only chat. */
export const NO_FOLDER_AWAY = 'No folders'

/**
 * The panel's body (folders-body.tsx, with the folder rows of context-panel.tsx), loaded late (late.ts): fetched once
 * the window is idle, so the panel opens with it already in; opened sooner, it fills in the moment its file has loaded.
 */
export const FoldersPanelBody = lateView<ComponentProps<typeof Body>>(() => import('./folders-body.tsx').then(({ FoldersBody }) => FoldersBody), {
  idle: true,
  // Only if it's opened before then: the panel's heading, so it never opens blank.
  fallback: () => (
    <div className="flex flex-col gap-12 py-12 pl-12">
      <h2 className="px-8 pr-12 text-ui font-semibold">{FOLDERS_TITLE}</h2>
    </div>
  ),
})

export type SpaceFoldersProps = {
  chat: ChatView
  chats: ChatView[]
  // The chat's context items (chat.context), undefined until they arrive; only its folders and files are shown.
  items?: ContextItem[]
  readOnly: boolean
  connected: boolean
  send: (m: ClientMessage) => void
  terminalErrors?: State['terminalErrors']
  /** The desktop app's pickers (`window.kothar`); a browser tab has none and types paths instead. */
  pickers?: Pickers
  /** In the chat header: the button's words give way as the header narrows (HEADER_GIVES_WAY), leaving its icon. */
  narrows?: boolean
}

/**
 * The folder button in a space's top bar, and its panel. It names the space's first folder (+N for more), or says Add
 * a folder; a subagent's shows its space's and adds none, as its one session, already running, would never be told.
 * A drop on a space's button or its panel adds what's dropped.
 */
export function SpaceFolders(props: SpaceFoldersProps) {
  const { chat, chats, items, readOnly, connected, send, pickers } = props
  const [open, setOpen] = useState(false)
  const asked = useSyncExternalStore(subscribeOpen, openAsked, openAsked)
  const [seen, setSeen] = useState(asked)
  if (asked !== seen) {
    setSeen(asked)
    setOpen(true)
  }
  const paths = usePathsShown()
  const line = lineOf(chats, chat)
  // Before the items arrive, the chats' own lists: the space's first, down to this chat.
  const folders = items ? items.filter((i) => i.section === 'folders').map((i) => i.path) : [...line].reverse().flatMap((c) => c.folders)
  const first = folders[0]
  const none = chat.worker || onPairedDevice() ? NO_FOLDER_AWAY : NO_FOLDER_LABEL
  const label = first ? (paths.header ? first : folderName(first)) : none
  const drop = useFolderDrop({ chatId: chat.id, canAdd: !readOnly && !chat.worker && connected, send, pickers, open })
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Hint text={first ?? none} whenCut side="bottom" align="start">
        <Popover.Trigger asChild>
          <Button
            variant="ghost"
            size="small"
            className={`relative flex max-w-full min-w-0 shrink items-center text-muted hover:text-text ${drop.over ? 'bg-raised text-text' : ''}`}
            aria-label={`${FOLDERS_TITLE}: ${first ? [label, ...folders.slice(1).map(folderName)].join(', ') : none}`}
            data-space-folders-button
            {...drop.handlers}
          >
            <FolderIcon />
            {/* One line of what fits: the name shortens to a few letters, then the count drops onto a second line, which
                doesn't show, and last the name goes, with the gaps before them (margins, so they're clipped too). The
                icon keeps its size and its place throughout. */}
            <span className={`flex h-[1lh] min-w-0 flex-wrap overflow-hidden ${props.narrows ? HEADER_GIVES_WAY.folderWords : ''}`} data-folder-words>
              <span className={`ml-6 max-w-max min-w-0 flex-[1_1_3ch] truncate ${first && paths.header ? 'font-mono' : ''}`}>{label}</span>
              {folders.length > 1 && <span className={`ml-6 shrink-0 text-faint ${props.narrows ? HEADER_GIVES_WAY.folderCount : ''}`}>+{folders.length - 1}</span>}
            </span>
          </Button>
        </Popover.Trigger>
      </Hint>
      <Popover.Portal>
        <Popover.Content
          align="start"
          side="bottom"
          sideOffset={4}
          collisionPadding={8}
          aria-label={FOLDERS_TITLE}
          data-space-folders
          className="z-40 flex max-h-[min(560px,var(--radix-popover-content-available-height))] w-[min(420px,calc(100vw-16px))] flex-col overflow-hidden rounded-lg border material text-text shadow-floating outline-none"
          {...drop.handlers}
        >
          {/* A menu-like thing: an 80 ms fade, no rise (DESIGN.md, Motion). */}
          <m.div className="relative flex min-h-0 flex-col overflow-y-auto" {...MOTION.menu}>
            {drop.overlay}
            <FoldersPanelBody {...props} failures={drop.failures} dismiss={drop.dismiss} />
          </m.div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/**
 * Folders and files dropped on the button or the panel are added to the space: `handlers` go on each drop area, and
 * `overlay` (the dashed "Drop to add" box) inside the panel. A refusal shows in the panel while it's open, else as a
 * toast.
 */
function useFolderDrop({ chatId, canAdd, send, pickers, open }: {
  chatId: string
  canAdd: boolean
  send: (m: ClientMessage) => void
  pickers?: Pickers
  open: boolean
}) {
  const [failed, setFailed] = useState<{ chatId: string; list: DropFailure[] }>()
  // Whether the panel is still open when a drop's answer comes back, for that answer's callback.
  const showing = useRef(false)
  // oxlint-disable-next-line react/refs -- the latest value, for a callback after this render
  showing.current = open
  const addAll = (dropped: ReturnType<typeof droppedPaths>) => {
    setFailed(undefined)
    for (const section of ['folders', 'files'] as const) {
      for (const path of dropped[section]) {
        ask(send, { type: 'context.add', chatId, section, path }, (error) => {
          if (!error) return
          const failure = { path, error }
          if (!showing.current) return showToast({ message: dropFailureText(failure), kind: 'error' })
          setFailed((was) => ({ chatId, list: [...(was?.chatId === chatId ? was.list : []), failure] }))
        })
      }
    }
  }
  const drop = useDropPaths(canAdd ? addAll : undefined, pickers)
  const failures = failed?.chatId === chatId ? failed.list : []
  const dismiss = (path: string) => setFailed((was) => was && { ...was, list: was.list.filter((f) => f.path !== path) })
  const overlay = (
    <AnimatePresence>
      {drop.over && (
        <m.div
          key="drop"
          className="pointer-events-none absolute inset-8 z-10 grid place-items-center rounded-lg border-2 border-dashed border-accent bg-bg/85 px-12 text-center text-body text-muted"
          {...MOTION.fade}
        >
          Drop to add folders and files
        </m.div>
      )}
    </AnimatePresence>
  )
  return { over: drop.over, handlers: drop.handlers, overlay, failures, dismiss }
}
