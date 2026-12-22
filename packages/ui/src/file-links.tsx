// File links in a chat: a path an agent or the user mentions becomes a link once the core says it exists for the chat.
// Click opens it where the chat's file opener shows files (Changes), else in the user's editor; ⌘-click shows it in
// Finder; right-click offers the editor, a terminal at its folder, Finder and copying the path. A file the core finds
// outside the chat's folders is a link too, but a click only shows it in Finder; opening it in its app asks first
// (⌘-click or the menu's Open…). The core does the checking and the opening, so this works the same in the desktop
// app and a browser tab.
import { createContext, memo, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import type { ClientMessage, CoreMessage, WorkFolder } from '@kothar/core/shared'
import { confirm, Hint } from './controls.tsx'
import { ContextMenu } from './menu.tsx'
import { splitByRefs, type FileRef } from './file-refs.ts'
import { isMac } from './shortcuts.ts'

/* The answers to files.check, kept for the window: a path found stays a link; one not found is asked about again
 * after a while, since agents create files as they work. Each link subscribes to its own answer, so an answer
 * re-renders only the links that asked. */

const RECHECK_MS = 30_000
const BATCH_MS = 30
const MAX_BATCH = 200

type Answer = { path: string | null; outside?: true; at: number }
const answers = new Map<string, Answer>()
const pending = new Map<string, Set<string>>()
const listeners = new Set<() => void>()
let flush: ReturnType<typeof setTimeout> | undefined

const keyOf = (chatId: string, path: string) => `${chatId}\0${path}`
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

function ask(chatId: string, path: string, send: (m: ClientMessage) => void) {
  const answer = answers.get(keyOf(chatId, path))
  if (answer && (answer.path || Date.now() - answer.at < RECHECK_MS)) return
  // Asked now: not a link until the answer comes, and not asked again for a while if it never does.
  answers.set(keyOf(chatId, path), { path: null, at: Date.now() })
  pending.set(chatId, (pending.get(chatId) ?? new Set()).add(path))
  flush ??= setTimeout(() => {
    flush = undefined
    for (const [id, paths] of pending) {
      const all = [...paths]
      for (let i = 0; i < all.length; i += MAX_BATCH) send({ type: 'files.check', chatId: id, paths: all.slice(i, i + MAX_BATCH) })
    }
    pending.clear()
  }, BATCH_MS)
}

/** Keeps the core's answer to files.check. */
export function fileLinksChecked(message: Extract<CoreMessage, { type: 'files.checked' }>) {
  const at = Date.now()
  const outside = new Set(message.outside)
  for (const [path, found] of Object.entries(message.paths)) {
    answers.set(keyOf(message.chatId, path), { path: found, ...(found && outside.has(path) && { outside: true as const }), at })
  }
  for (const listener of listeners) listener()
}

/** Forgets every answer (tests). */
export function forgetFileLinks() {
  answers.clear()
  pending.clear()
  if (flush) clearTimeout(flush)
  flush = undefined
}

/** Where paths are links: the chat they're checked for, and how to open them. Without it, paths stay text. */
export type FileLinkScope = {
  chatId: string
  send: (m: ClientMessage) => void
  connected: boolean
  // What the editor item does (editorLabel), for the menu, and the hint when there's no viewer.
  editor: string
  // What a plain click does when an extension shows the chat's files (FileOpenerInfo.label), such as Open in Changes.
  viewer?: string
}
export const FileLinks = createContext<FileLinkScope | undefined>(undefined)

/** Text whose paths aren't links: a reply still typing out, where a half-typed path would be asked about. */
export function NoFileLinks({ children }: { children: ReactNode }) {
  return <FileLinks.Provider value={undefined}>{children}</FileLinks.Provider>
}

/** What a click does, for the menu and the hint: Open in Zed, Open with the default app. */
export function editorLabel(workFolder: Pick<WorkFolder, 'editor' | 'editors'>) {
  if (workFolder.editor === 'custom') return 'Open with your command'
  const name = workFolder.editors?.find((e) => e.id === workFolder.editor)?.name
  return name ? `Open in ${name}` : 'Open with the default app'
}

/** The core's answer for path in scope's chat, once it answers; asks if it hasn't been asked. */
function useAnswer(scope: Pick<FileLinkScope, 'chatId' | 'send'> | undefined, path: string) {
  const answer = useSyncExternalStore(subscribe, () => (scope ? answers.get(keyOf(scope.chatId, path)) : undefined))
  const { chatId, send } = scope ?? {}
  useEffect(() => {
    if (chatId && send) ask(chatId, path, send)
  }, [chatId, send, path])
  return answer
}

/** The absolute path the core found for path in scope's chat's folders, once it answers (not one outside them). */
export function useFound(scope: Pick<FileLinkScope, 'chatId' | 'send'> | undefined, path: string) {
  const answer = useAnswer(scope, path)
  return (!answer?.outside && answer?.path) || undefined
}

type LinkProps = Omit<FileRef, 'start' | 'end'> & { children: ReactNode }

/** A path as a link, once the core finds it for the chat; until then, and outside a chat, just its text. */
export function FileLink({ path, line, col, children }: LinkProps) {
  const scope = useContext(FileLinks)
  const answer = useAnswer(scope, path)
  const found = answer?.path
  if (!scope || !found) return <>{children}</>
  if (answer.outside) return <OutsideLink scope={scope} found={found} line={line} col={col}>{children}</OutsideLink>
  const { chatId, send, connected, viewer } = scope
  const open = (where: 'editor' | 'terminal' | 'viewer') =>
    send({ type: 'file.open', chatId, path: found, ...(line && { line }), ...(col && { col }), in: where })
  const reveal = () => send({ type: 'reveal', path: found })
  const click = (e: { metaKey: boolean; ctrlKey: boolean }) => {
    if (!connected) return
    if (isMac() ? e.metaKey : e.ctrlKey) reveal()
    else open(viewer ? 'viewer' : 'editor')
  }
  const at = line ? `${found}:${line}${col ? `:${col}` : ''}` : found
  const finder = isMac() ? 'Show in Finder' : 'Show in folder'
  return (
    <ContextMenu
      disabled={!connected}
      items={[
        ...(viewer ? [{ label: viewer, run: () => open('viewer') }] : []),
        { label: scope.editor, run: () => open('editor') },
        { label: 'Open folder in Terminal', run: () => open('terminal') },
        { label: finder, run: reveal },
        { label: 'Copy path', run: () => void navigator.clipboard?.writeText(found) },
      ]}
    >
      <Hint text={<span className="wrap-break-word">{`${viewer ?? scope.editor}: ${at}. ${isMac() ? '⌘' : 'Ctrl+'}click: ${finder}. Right-click for more.`}</span>}>
        {linkSpan({ found, connected, click, children })}
      </Hint>
    </ContextMenu>
  )
}

type Click = (e: { metaKey: boolean; ctrlKey: boolean }) => void

// The link itself, called rather than rendered as a component, so the Hint and menu triggers get the span itself.
function linkSpan({ found, connected, click, outside, children }: { found: string; connected: boolean; click: Click; outside?: boolean; children: ReactNode }) {
  return (
    <span
      role="link"
      tabIndex={0}
      data-file-link={found}
      data-outside={outside || undefined}
      aria-disabled={!connected || undefined}
      className="cursor-pointer rounded-sm underline decoration-faint decoration-dotted underline-offset-2 hover:decoration-current focus-visible:outline-2 aria-disabled:cursor-default"
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        if (connected) click(e)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !connected) return
        e.preventDefault()
        click(e)
      }}
    >
      {children}
    </span>
  )
}

/** A file outside the chat's folders: a click shows it in Finder; opening it in its app asks first. */
function OutsideLink({ scope, found, line, col, children }: { scope: FileLinkScope; found: string; line?: number | undefined; col?: number | undefined; children: ReactNode }) {
  const { chatId, send, connected } = scope
  const reveal = () => send({ type: 'file.open', chatId, path: found, in: 'finder' })
  const open = async () => {
    const name = found.split('/').pop() || found
    const yes = await confirm({ text: `Open ${name}?`, body: "It's outside this chat's folders.", ok: 'Open' })
    if (yes) send({ type: 'file.open', chatId, path: found, ...(line && { line }), ...(col && { col }), outside: true })
  }
  const click: Click = (e) => void ((isMac() ? e.metaKey : e.ctrlKey) ? open() : reveal())
  const finder = isMac() ? 'Show in Finder' : 'Show in folder'
  return (
    <ContextMenu
      disabled={!connected}
      items={[
        { label: finder, run: reveal },
        { label: 'Open…', run: () => void open() },
        { label: 'Copy path', run: () => void navigator.clipboard?.writeText(found) },
      ]}
    >
      <Hint text={<span className="wrap-break-word">{`${finder}: ${found}. Outside this chat's folders. ${isMac() ? '⌘' : 'Ctrl+'}click: Open…`}</span>}>
        {linkSpan({ found, connected, click, outside: true, children })}
      </Hint>
    </ContextMenu>
  )
}

/** Plain text with its paths as links. Text with no path-like run renders as the string itself. */
export const LinkedText = memo(function LinkedText({ text }: { text: string }) {
  const scope = useContext(FileLinks)
  if (!scope) return <>{text}</>
  const parts = splitByRefs(text)
  if (parts.length === 1 && typeof parts[0] === 'string') return <>{text}</>
  return (
    <>
      {parts.map((part, i) =>
        typeof part === 'string' ? (
          part
        ) : (
          <FileLink key={i} path={part.path} line={part.line} col={part.col}>
            {text.slice(part.start, part.end)}
          </FileLink>
        ),
      )}
    </>
  )
})
