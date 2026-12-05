// What a space's folders and files look like wherever they're shown (the folders panel, chat/space-folders.tsx): each
// folder's row with where agents edit it and the files agents read from it, the Add row, the work folder and install
// command; About you, the global AGENTS.md's editor (Settings → Agents); and the permission switches' names. The Context
// tab that held them once is gone.
import { Fragment, useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import {
  allowsAll,
  ASK_FIRST_COMMANDS,
  editsAnywhere,
  FOLDER_MODES,
  GLOBAL_CONTEXT,
  GIT_MODES,
  PERMISSION_SWITCHES,
  switchedOn,
  type ClientMessage,
  type ContextItem,
  type FolderMode,
  type GitMode,
  type PermissionSwitch,
  type PermissionSwitches,
  type WorkFolder,
  type Worktree,
} from '@kothar/core/shared'
import { Button, Chevron, confirm, ErrorText, Hint, MOTION, Select, showToast } from './controls.tsx'
import { ask, clearAgentsDraft, keepAgentsDraft, loadAgentsDraft, saveAgents } from './context-saves.ts'
import { CopyRow } from './folder-copies.tsx'
import { usePathsShown } from './paths.ts'
import { ESTIMATE_HINT, Tokens } from './settings/tool-cost.tsx'
import { folderName, terminalKey, type State } from './state.ts'

export const PERMISSIONS: Record<PermissionSwitch, { label: string; about: string; amberWhileOn?: true }> = {
  allowAll: {
    label: 'Allow all',
    about:
      'On: no sandbox, and every request is approved without asking, logins and keys included, and so are merging or ' +
      'discarding a subagent’s changes and an agent’s forget. Only folders set to Read only stay read only. The other ' +
      'switches are kept for when you turn it off. From the chat’s next message.',
    amberWhileOn: true,
  },
  editAnywhere: {
    label: 'Allow edits outside the work folder, asking first',
    about:
      'On: no sandbox, and edits outside the work folder and the folders set to Edit in place ask you first. Off: ' +
      'agents write only in the chat’s folder in the work folder and in folders set to Edit in place, and edits ' +
      'elsewhere are denied. From the chat’s next message.',
    amberWhileOn: true,
  },
  autoRunCommands: {
    label: 'Run commands without asking',
    about:
      'Agents run shell commands without asking you first, but only while the chat is sandboxed: with Allow edits ' +
      'outside the work folder, asking first, on, or on a system Kothar can’t sandbox, every command asks but plain reads.',
  },
  autoNetworkCommands: {
    label: 'Run network commands without asking',
    about:
      `Agents also run commands that publish or reach the network (${ASK_FIRST_COMMANDS.join(', ')}) without ` +
      'asking you first. Only matters while Run commands without asking is on; off, those commands ask.',
  },
  autoEnvCommands: {
    label: 'Let commands use .env files without asking',
    about:
      '.env files often hold keys and passwords. On: sandboxed commands that read or edit a project’s .env files, ' +
      'and reads of them, run without asking you first. SSH keys, other logins and Kothar’s saved accounts still ' +
      'ask. Only matters while Run commands without asking is on.',
  },
  autoFetch: {
    label: 'Fetch web pages without asking',
    about: 'Agents read web pages and search the web without asking you first.',
  },
  autoMcp: {
    label: 'Use MCP tools without asking',
    about:
      'Agents use the tools of the MCP servers turned on in the space without asking you first. They run on their own ' +
      'servers, outside the sandbox. Kothar’s own tools never ask.',
  },
  autoReadInSpace: {
    label: 'Read in the space without asking',
    about:
      'Agents read and search files in the space without asking you first: its work folder, its checkouts and the ' +
      'folders in its Context. Reads outside it ask, as do paths that lead out through .. or a symlink. Logins, keys ' +
      'and .env files still ask. Only matters while Read anywhere without asking is off.',
  },
  autoRead: {
    label: 'Read anywhere without asking',
    about:
      'Agents read and search files outside the work folder, and run commands that only read (ls, cat, grep, ' +
      'git status, git log…), without asking, sandboxed or not. Logins and keys still ask: ~/.ssh, ~/.aws, ' +
      '~/.gnupg, ~/.config/gh, Keychains, .netrc, .env files (unless Let commands use .env files without asking lets ' +
      'them through) and Kothar’s saved accounts.',
  },
}
// What Allow all does, shown under it while it's on.
export const ALLOW_ALL_ON = 'No sandbox, and every request is approved without asking, logins and keys included.'

/** Turns Allow all on only once the user says yes in a danger confirm; turning it off never asks. */
export async function setAllowAll(enabled: boolean, scope: string, apply: (enabled: boolean) => void) {
  const body =
    'Agents run without the sandbox, and every request is approved without asking: logins and keys, merging or ' +
    'discarding a subagent’s changes, and forget. Only folders set to Read only stay read only.'
  if (enabled && !(await confirm({ text: `Allow everything ${scope}?`, body, ok: 'Allow all', danger: true }))) return
  apply(enabled)
}

export const FOLDED_SWITCHES = `The other ${PERMISSION_SWITCHES.length - 1} switches and the allowed SSH hosts are kept, but not used while Allow all is on.`
/** What a space's folders panel says before any folder or file is added. */
export const NO_PATHS = 'No folders or files yet. Agents read what you add here.'
/** What an empty About you (the global AGENTS.md) says. */
export const AGENTS_EMPTY = {
  global: 'Empty. Instructions here go to every agent, in every space.',
}
const GLOBAL_SOURCE = 'Global'
/** The global AGENTS.md: what you tell every agent. Edited only in Settings → Agents → About you. */
export const ABOUT_YOU = 'About you'
/** What a chat's own items are labelled: a space's are the space's, a subagent's its own. */
export const OWN_SOURCE = { space: 'This space', subagent: 'This subagent' }
/** Which folder rows the user opened, kept across remounts. They start closed. */
const OPEN_KEY = 'kothar.contextOpen'
const PILL = 'shrink-0 rounded-full bg-raised px-8 py-2 text-xs font-normal text-muted'
const NOT_FOUND = 'ml-6 shrink-0 self-center rounded-full bg-amber/10 px-8 py-2 text-xs font-normal text-amber'
const FOLDER_MODE_UI: Record<FolderMode, { label: string; about: string }> = {
  edit: {
    label: 'Edit in place',
    about:
      'Agents write in this folder itself, still sandboxed. Logins, keys and .env files in it still ask. It has no ' +
      'git history, so an edit can’t be undone.',
  },
  copy: {
    label: 'Work on a copy',
    about:
      'Kothar copies this folder into the work folder once, and agents write only there. You review their changes ' +
      'and copy them back. node_modules and .git folders inside it aren’t copied.',
  },
  readOnly: { label: 'Read only', about: 'Agents read this folder but never write in it.' },
}
// Where agents edit a git folder (Settings → General → Where agents edit, and each folder's own pick).
export const GIT_MODE_UI: Record<GitMode, { label: string; about: string }> = {
  folder: {
    label: 'In the folder',
    about:
      'Agents edit and commit in this folder itself, on the branch it has checked out, as Claude Code does. ' +
      'Subagents share it, so there’s nothing of theirs to review or merge: their changes are in the folder.',
  },
  worktree: {
    label: 'On a separate branch',
    about:
      'Kothar checks this folder out in the work folder on a branch of its own (a git worktree), and agents work ' +
      'there. Your folder isn’t touched until you merge. Subagents can each get their own branch, reviewed before ' +
      'it’s merged.',
  },
}
const GIT_MODE_HINT = 'A pick here is for this chat and the subagents it starts. From the chat’s next message.'
export const EDIT_IN_PLACE_WARNING = 'No git here, so edits can’t be undone.'
const FOLDER_MODE_HINT ='A pick here is for this chat and the subagents it starts. From the chat’s next message.'
const PREVIEW = 'scroll-inset scroll-inset-tight max-h-160 overflow-auto rounded border bg-bg px-8 py-6 font-mono text-xs whitespace-pre-wrap text-muted'

type ItemProps = {
  item: ContextItem
  chatId: string
  source: string
  /** What the chat's own items are labelled: This space, or This subagent. */
  ownLabel: string
  readOnly: boolean
  send: (m: ClientMessage) => void
}

type TerminalErrors = State['terminalErrors']

function TerminalIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M4.5 6.25 6.75 8 4.5 9.75M8.5 10h3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Opens the user's terminal app at a folder; the core does it, so it works in a browser tab too. */
function TerminalButton({ chatId, path, what, disabled, send }: {
  chatId: string
  path: string
  what: string
  disabled?: boolean
  send: (m: ClientMessage) => void
}) {
  return (
    <Hint text="Open in Terminal">
      <Button
        variant="ghost"
        size="icon"
        className="relative grid shrink-0 place-items-center"
        aria-label={`Open ${what} in Terminal`}
        disabled={disabled}
        onClick={() => send({ type: 'terminal.open', chatId, path })}
      >
        <TerminalIcon />
      </Button>
    </Hint>
  )
}

function TerminalError({ chatId, path, errors }: { chatId: string; path: string; errors?: TerminalErrors }) {
  const error = errors?.[terminalKey(chatId, path)]
  return error ? <p className="text-xs leading-[1.45] wrap-break-word text-red">{error}</p> : null
}

/** Where a card's item comes from, in the words every card uses. */
const sourceWords = (item: ContextItem, chatId: string, source: string, own: string) =>
  item.from === chatId ? own : item.linked ? linkedName(item.path) : item.from === GLOBAL_CONTEXT ? GLOBAL_SOURCE : `From ${source}`

const openKeys = (): string[] => {
  try {
    const keys = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '[]')
    return Array.isArray(keys) ? keys : []
  } catch {
    return []
  }
}

/** Whether a card or row is open, by its path; closed until the user opens it, and kept across remounts. */
export function useOpen(key: string) {
  const [open, setOpen] = useState(() => openKeys().includes(key))
  const toggle = () => {
    const others = openKeys().filter((k) => k !== key)
    localStorage.setItem(OPEN_KEY, JSON.stringify(open ? others : [...others, key]))
    setOpen(!open)
  }
  return { open, toggle }
}

/** A linked instruction file's card title: its home-relative path, such as ~/.claude/CLAUDE.md. */
const linkedName = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, '~')

function CardBody({ collapsed, className, children }: { collapsed: boolean; className: string; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {!collapsed && (
        <m.div {...MOTION.collapse}>
          <div className={`flex flex-col ${className}`}>{children}</div>
        </m.div>
      )}
    </AnimatePresence>
  )
}

/** How long typing pauses before an AGENTS.md saves. */
export const AGENTS_SAVE_MS = 600

type SaveState = { saving: boolean; saved: boolean; error?: string }

/** Saves an AGENTS.md as it's typed, and asks keep mine or use theirs when the file changes under unsaved typing. */
function useAgentsAutosave({ item, writable, send }: { item: ContextItem; writable: boolean; send: (m: ClientMessage) => void }) {
  const path = item.path
  const [start] = useState(() => {
    const kept = writable ? loadAgentsDraft(path) : undefined
    if (!kept || kept.text === item.text) return { text: item.text, base: item.text, theirs: undefined }
    return { text: kept.text, base: kept.base, theirs: kept.base === item.text ? undefined : item.text }
  })
  const [text, setText] = useState(start.text)
  const [base, setBase] = useState(start.base)
  const [theirs, setTheirs] = useState<string | undefined>(start.theirs)
  const [save, setSave] = useState<SaveState>({ saving: false, saved: false })
  // Sent texts not yet echoed back, so a save's own echo isn't taken for an outside change.
  const sent = useRef(new Set<string>())
  const [was, setWas] = useState(item.text)
  if (item.text !== was) {
    setWas(item.text)
    if (item.text === text || sent.current.has(item.text)) {
      sent.current.delete(item.text)
      setBase(item.text)
    } else if (text === base) {
      setText(item.text)
      setBase(item.text)
      setTheirs(undefined)
    } else setTheirs(item.text)
  }
  const dirty = writable && text !== base && theirs === undefined
  const write = (value: string, over: string) => {
    sent.current.add(value)
    setSave({ saving: true, saved: false })
    saveAgents(send, path, { text: value, base: over }, (error, current) => {
      sent.current.delete(value)
      if (current !== undefined) {
        setTheirs(current)
        return setSave({ saving: false, saved: false })
      }
      setSave(error ? { saving: false, saved: false, error } : { saving: false, saved: true })
      if (!error) setBase(value)
    })
  }
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => write(text, base), AGENTS_SAVE_MS)
    return () => clearTimeout(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- write is a fresh closure each render
  }, [dirty, text, base])
  const latest = useRef({ dirty, text, base })
  // oxlint-disable-next-line react/refs -- the latest values, for a flush on leaving
  latest.current = { dirty, text, base }
  useEffect(() => {
    const flush = () => {
      const { dirty, text, base } = latest.current
      if (dirty && !sent.current.has(text)) saveAgents(send, path, { text, base })
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [path, send])
  const edit = (value: string) => {
    setText(value)
    setSave({ saving: false, saved: false })
    if (value === base) clearAgentsDraft(path)
    else keepAgentsDraft(path, { text: value, base })
  }
  const keepMine = () => {
    const outside = theirs ?? base
    setBase(outside)
    setTheirs(undefined)
    keepAgentsDraft(path, { text, base: outside })
    write(text, outside)
  }
  const useTheirs = () => {
    const outside = theirs ?? base
    setText(outside)
    setBase(outside)
    setTheirs(undefined)
    setSave({ saving: false, saved: false })
    clearAgentsDraft(path)
  }
  return { text, edit, save, theirs, keepMine, useTheirs }
}

function SaveStatus({ save, theirs, keepMine, useTheirs }: Pick<ReturnType<typeof useAgentsAutosave>, 'save' | 'theirs' | 'keepMine' | 'useTheirs'>) {
  if (theirs !== undefined) {
    return (
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4 text-xs text-amber" role="status">
        <span className="min-w-0 flex-1">Changed outside Kothar while you were typing.</span>
        <span className="flex gap-6">
          <Button size="small" onClick={keepMine}>
            Keep mine
          </Button>
          <Button size="small" onClick={useTheirs}>
            Use theirs
          </Button>
        </span>
      </div>
    )
  }
  if (save.error) return <ErrorText>Not saved: {save.error}</ErrorText>
  return (
    <span className="min-h-16 text-xs text-faint" role="status" aria-live="polite">
      {save.saving ? 'Saving…' : save.saved ? 'Saved' : ''}
    </span>
  )
}

/** What Settings → Agents says before it has the global AGENTS.md: Kothar's snapshot brings it once connected. */
export const ABOUT_YOU_WAITING = 'Waiting for Kothar to connect.'

/**
 * Settings → Agents → About you: the global AGENTS.md, the one place it's edited, saved as it's typed with Keep mine /
 * Use theirs when it changes underneath. Every agent gets it. item: the global AGENTS.md, from Kothar's snapshot.
 */
export function AboutYouEditor({ item, disabled, send }: { item?: ContextItem; disabled: boolean; send: (m: ClientMessage) => void }) {
  if (!item) return <p className="py-8 text-sm text-faint">{ABOUT_YOU_WAITING}</p>
  return <AboutYouText key={item.path} item={item} disabled={disabled} send={send} />
}

function AboutYouText({ item, disabled, send }: { item: ContextItem; disabled: boolean; send: (m: ClientMessage) => void }) {
  const { text, edit, save, theirs, keepMine, useTheirs } = useAgentsAutosave({ item, writable: !disabled, send })
  return (
    <div className="flex flex-col gap-6 py-8">
      <textarea
        className="min-h-128 resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent read-only:text-muted"
        value={text}
        rows={8}
        spellCheck={false}
        readOnly={disabled}
        aria-label={ABOUT_YOU}
        placeholder={AGENTS_EMPTY.global}
        onChange={(e) => edit(e.target.value)}
      />
      <span className="flex items-center gap-8">
        <span className="min-w-0 flex-1">
          <SaveStatus save={save} theirs={theirs} keepMine={keepMine} useTheirs={useTheirs} />
        </span>
        {!!item.tokens && <Tokens tokens={item.tokens} unit />}
      </span>
    </div>
  )
}

/** The global AGENTS.md among a chat's context items, for Settings → Agents → About you. */
export const aboutYouOf = (items: readonly ContextItem[] | undefined) =>
  items?.find((item) => item.section === 'agents' && item.from === GLOBAL_CONTEXT && !item.linked)

/** Each path's card title: its base name, with parent folders added while that still matches another path's. */
export function distinctNames(paths: string[]): Map<string, string> {
  const parts = paths.map((path) => path.split('/').filter(Boolean))
  const tail = (segments: string[], count: number) => segments.slice(-count).join('/')
  return new Map(
    paths.map((path, i) => {
      const own = parts[i]!
      let count = 1
      while (count < own.length && parts.some((other, j) => j !== i && tail(other, count) === tail(own, count))) count++
      return [path, tail(own, count) || path]
    }),
  )
}

/** Removes a folder or file of the chat's own, with an Undo that puts it back with its place and mode. */
function removeItem(send: (m: ClientMessage) => void, chatId: string, item: ContextItem, index: number) {
  const section = item.section === 'folders' ? 'folders' : 'files'
  send({ type: 'context.remove', chatId, section, path: item.path })
  const restore = { index, ...(item.mode && !item.gitMode && { mode: item.mode }) }
  showToast({
    message: `Removed ${folderName(item.path)}`,
    action: { label: 'Undo', run: () => send({ type: 'context.add', chatId, section, path: item.path, restore }) },
  })
}

/** The instruction files at a folder's root that agents read with every message: those with text, each read once. */
export const readFiles = (item: ContextItem) => (item.instructions ?? []).filter((file) => !file.sameAs && file.text.trim())

/**
 * A folder's quiet line naming the instruction files agents read from it (its AGENTS.md, CLAUDE.md, GEMINI.md): read
 * silently with every message, as they're the project's own. Each name opens the file in the editor.
 */
function ReadFiles({ item, chatId, connected, send }: { item: ContextItem; chatId: string; connected: boolean; send: (m: ClientMessage) => void }) {
  const files = readFiles(item)
  if (!files.length) return null
  return (
    <p className="pl-16 text-xs leading-[1.45] text-muted" data-read-files>
      Agents also read{' '}
      {files.map((file, i) => (
        <Fragment key={file.name}>
          {i > 0 && ', '}
          <button
            type="button"
            className="relative font-mono text-muted underline-offset-2 hover:text-text hover:underline disabled:hover:text-muted disabled:hover:no-underline"
            aria-label={`Open ${file.name} from ${folderName(item.path)}`}
            disabled={!connected}
            onClick={() => send({ type: 'file.open', chatId, path: file.path, in: 'editor' })}
          >
            {file.name}
          </button>
        </Fragment>
      ))}
    </p>
  )
}

/**
 * A folder or file in the Context tab: one row with its name, a chip or two (its instruction files, where it's from),
 * its ≈tokens and its switch. A click anywhere on the row opens what it holds: a folder's instruction files, where
 * agents edit it, its checkout and Open in Terminal; a file's contents. Only the switch turns it on or off. Warnings
 * (not found, editing in place) stay on the row.
 */
export function PathRow({
  item,
  chatId,
  source,
  ownLabel,
  readOnly,
  send,
  worktree,
  terminalErrors,
  connected,
  place,
  name = folderName(item.path),
}: ItemProps & { worktree?: Worktree; terminalErrors?: TerminalErrors; connected: boolean; place: number; name?: string }) {
  const folder = item.section === 'folders'
  const own = item.from === chatId
  const { open, toggle } = useOpen(item.path)
  const paths = usePathsShown()
  const dim = item.enabled ? '' : 'opacity-55'
  // A space's own items need no source; a subagent's and inherited ones say where they're from.
  const from = !(own && ownLabel === OWN_SOURCE.space) ? sourceWords(item, chatId, source, ownLabel) : undefined
  return (
    <div className="relative flex flex-col rounded-md px-8 py-6 hover:bg-raised/50" data-path-row={item.section}>
      <div className="flex min-h-20 min-w-0 items-center gap-8">
        {/* The name and its chips share one wrapping line: the name takes the room first and wraps only between words,
            and the chips move under it when they don't fit beside it, so nothing ever draws over the name. */}
        {/* The chevron hangs in the line's 16 px indent, so chips that wrap start under the name, not the chevron. */}
        <div className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-4 pl-16 ${dim}`}>
          <button
            type="button"
            className="group -ml-16 flex max-w-[calc(100%+16px)] min-w-0 items-center gap-6 text-left text-ui after:absolute after:inset-0 after:rounded-md"
            aria-expanded={open}
            aria-label={`${open ? 'Close' : 'Open'} ${name}`}
            data-open={open || undefined}
            onClick={toggle}
          >
            <Chevron />
            <span className="min-w-0 wrap-break-word" data-row-name>
              {name}
            </span>
          </button>
          {(from || item.missing) && (
            <span className="flex max-w-full min-w-0 items-center gap-6" data-row-chips>
              {from && (
                <Hint text={from} whenCut>
                  <span className={`${PILL} relative min-w-0 truncate`} data-source-pill>
                    {from}
                  </span>
                </Hint>
              )}
              {item.missing && <span className={`${NOT_FOUND} ml-0`}>Not found</span>}
            </span>
          )}
        </div>
        {item.tokens !== undefined && item.tokens > 0 && !item.missing && (
          <Tokens
            tokens={item.tokens}
            tone="muted"
            className={`relative ${dim}`}
            hint={folder ? `Its instruction files. ${ESTIMATE_HINT}` : ESTIMATE_HINT}
          />
        )}
      </div>
      {/* What stays on the row, open or not: the instruction files agents read from it, its path when Settings shows
          paths, and its warnings. */}
      {folder && !item.missing && <ReadFiles item={item} chatId={chatId} connected={connected} send={send} />}
      {paths.context && <span className={`pl-16 font-mono text-xs leading-[1.45] break-all text-faint ${dim}`}>{item.path}</span>}
      {folder && !item.missing && item.blocked && (
        <p className={`pt-4 pl-16 text-xs text-muted ${dim}`} data-blocked>
          {blockedText(item.blocked)}
        </p>
      )}
      {folder && !item.blocked && item.mode === 'edit' && !item.gitMode && (
        <p className={`pt-4 pl-16 text-xs text-amber ${dim}`}>{EDIT_IN_PLACE_WARNING}</p>
      )}
      {folder && <TerminalError chatId={chatId} path={item.path} errors={terminalErrors} />}
      <CardBody collapsed={!open} className="relative gap-8 pt-8 pl-16">
        {folder && item.gitMode && !item.blocked && (
          <GitModeRow item={item} mode={item.gitMode} chatId={chatId} disabled={readOnly} send={send} />
        )}
        {folder && item.mode && !item.blocked && !item.gitMode && (
          <FolderModeRow item={item} mode={item.mode} chatId={chatId} disabled={readOnly} send={send} warn={false} />
        )}
        {folder && item.unborn && (
          <span className={`text-xs text-muted ${dim}`}>Git repo with no commits yet: checked out from the first message after its first commit</span>
        )}
        {folder && item.mode === 'copy' && !item.blocked && (
          <CopyRow chatId={chatId} path={item.path} copy={item.copy} disabled={readOnly} send={send} />
        )}
        {worktree && (
          <div className="flex items-center gap-4">
            <span className="min-w-0 text-xs leading-[1.45] wrap-break-word text-muted">
              Checked out at <span className="font-mono break-all">{worktree.path}</span> on{' '}
              <span className="font-mono break-all">{worktree.branch}</span>
            </span>
            <TerminalButton chatId={chatId} path={worktree.path} what={`the checkout ${worktree.path}`} disabled={!connected} send={send} />
          </div>
        )}
        {worktree && <TerminalError chatId={chatId} path={worktree.path} errors={terminalErrors} />}
        {!folder && !item.missing && (
          <div className="flex flex-wrap items-start gap-x-6 gap-y-4 text-xs text-faint" data-pill-row>
            <span className={PILL}>{item.binary ? 'By path' : 'Pasted in full'}</span>
            {item.binary ? null : item.text.trim() ? (
              <details className="group min-w-0 flex-1">
                <summary className="flex w-fit list-none items-center gap-4 py-2 hover:text-text">
                  <Chevron />
                  Contents
                </summary>
                <pre className={PREVIEW}>{item.text}</pre>
              </details>
            ) : (
              <span className="py-2">Empty</span>
            )}
          </div>
        )}
        {(folder && !item.missing) || own ? (
          <div className="flex items-center justify-end gap-4">
            {folder && !item.missing && <TerminalButton chatId={chatId} path={item.path} what={item.path} disabled={!connected} send={send} />}
            {own && (
              <Button size="small" variant="ghost" aria-label={`Remove ${item.path}`} disabled={readOnly} onClick={() => removeItem(send, chatId, item, place)}>
                Remove
              </Button>
            )}
          </div>
        ) : null}
      </CardBody>
    </div>
  )
}

/** How agents may write in a folder that isn't a git repo: its mode, or why Kothar keeps it read only. */
export function FolderModeRow({ item, mode, chatId, disabled, send, warn = true }: {
  item: ContextItem
  mode: FolderMode
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
  // Whether it says editing in place can't be undone; the Context tab's row says it already.
  warn?: boolean
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-8 gap-y-4 text-sm ${item.enabled ? '' : 'opacity-55'}`}>
      {/* The label never shrinks, so a long reason wraps beside it instead of drawing over it. */}
      <span className={`shrink-0 text-muted ${item.blocked ? '' : 'flex-1'}`}>Mode</span>
      {item.blocked ? (
        <span className="min-w-0 flex-1 text-right text-xs text-muted">{blockedText(item.blocked)}</span>
      ) : (
        <Select
          variant="chip"
          label={`Mode of ${item.path}`}
          value={mode}
          disabled={disabled}
          hint={`${FOLDER_MODE_UI[mode].about} ${FOLDER_MODE_HINT}`}
          options={FOLDER_MODES.map((value) => ({ value, label: FOLDER_MODE_UI[value].label }))}
          onChange={(value) => send({ type: 'context.folderMode', chatId, path: item.path, mode: value as FolderMode })}
        />
      )}
      {warn && !item.blocked && mode === 'edit' && <p className="basis-full text-xs text-amber">{EDIT_IN_PLACE_WARNING}</p>}
    </div>
  )
}

/**
 * Where agents edit a git folder, for this chat and its subagents: in the folder itself, or on a branch of their own
 * in the work folder. The choice the folder inherits (Settings → General, or a chat above) is marked.
 */
export function GitModeRow({ item, mode, chatId, disabled, send }: {
  item: ContextItem
  mode: GitMode
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-8 gap-y-4 text-sm ${item.enabled ? '' : 'opacity-55'}`}>
      <span className="flex-1 shrink-0 text-muted">Agents edit</span>
      <Select
        variant="chip"
        label={`Where agents edit ${item.path}`}
        value={mode}
        disabled={disabled}
        hint={`${GIT_MODE_UI[mode].about} ${GIT_MODE_HINT}`}
        options={GIT_MODES.map((value) => ({ value, label: GIT_MODE_UI[value].label }))}
        onChange={(value) => send({ type: 'context.gitMode', chatId, path: item.path, mode: value as GitMode })}
      />
    </div>
  )
}

/** What the desktop app adds: the system's own folder and file pickers, and real paths for dropped files. */
export type Pickers = {
  pickFolder(title?: string): Promise<string | null>
  pickFiles(title?: string): Promise<string[]>
  pathForFile(file: File): string
}

const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

/** Paths dropped from the file manager, sorted into folders and files. An item that can't tell is a file. */
export function droppedPaths(data: DataTransfer, pathForFile: Pickers['pathForFile']) {
  const found: Record<'folders' | 'files', string[]> = { folders: [], files: [] }
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    const path = file && pathForFile(file)
    if (!path) continue
    found[item.webkitGetAsEntry?.()?.isDirectory ? 'folders' : 'files'].push(path)
  }
  return found
}

/** What a typed path is taken for when Enter adds it: a file when its last part has an extension, else a folder. */
export const guessSection = (path: string): 'folders' | 'files' => (/\.[^/.]+$/.test(path.replace(/\/+$/, '')) && !path.endsWith('/') ? 'files' : 'folders')

/**
 * The Context tab's one Add row, under its folders and files. In the desktop app the system pickers come first (Add
 * folder…, Add files…) and Type a path opens a box for a copied path; a browser tab can only type, so its box shows.
 */
export function AddRow({ chatId, disabled, send, pickers }: {
  chatId: string
  disabled: boolean
  send: (m: ClientMessage) => void
  pickers?: Pickers
}) {
  const [path, setPath] = useState('')
  const [typing, setTyping] = useState(!pickers)
  const [error, setError] = useState<string>()
  const [adding, setAdding] = useState<string>()
  const errorId = useId()
  const add = (section: 'folders' | 'files', path: string, done?: () => void) => {
    setError(undefined)
    ask(send, { type: 'context.add', chatId, section, path }, (problem) => {
      setAdding((current) => (current === path ? undefined : current))
      if (problem) setError(problem)
      else done?.()
    })
  }
  const closeTyping = () => {
    setPath('')
    setError(undefined)
    if (pickers) setTyping(false)
  }
  const submit = (section?: 'folders' | 'files') => {
    const typed = path.trim()
    if (disabled || !typed || adding) return
    setAdding(typed)
    add(section ?? guessSection(typed), typed, () => {
      setPath((current) => (current.trim() === typed ? '' : current))
      if (pickers) setTyping(false)
    })
  }
  const pick = async (section: 'folders' | 'files') => {
    if (!pickers) return
    if (section === 'files') {
      for (const picked of await pickers.pickFiles('Add files')) add('files', picked)
      return
    }
    const picked = await pickers.pickFolder('Add a folder')
    if (picked) add('folders', picked)
  }
  const form = typing && (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <input
        className="min-w-0 font-mono text-sm"
        aria-label="Add a folder or file by path"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        placeholder="/path/to/folder or file.md"
        value={path}
        spellCheck={false}
        disabled={disabled}
        autoFocus={!!pickers}
        onChange={(e) => {
          setPath(e.target.value)
          setError(undefined)
        }}
        onKeyDown={(e) => e.key === 'Escape' && pickers && (e.preventDefault(), closeTyping())}
      />
      <span className="flex flex-wrap justify-end gap-6">
        <Button type="button" size="small" disabled={disabled || !path.trim() || !!adding} onClick={() => submit('folders')}>
          Add folder
        </Button>
        <Button type="button" size="small" disabled={disabled || !path.trim() || !!adding} onClick={() => submit('files')}>
          Add file
        </Button>
      </span>
      {error && (
        <div id={errorId}>
          <ErrorText>{error}</ErrorText>
        </div>
      )}
    </form>
  )
  return (
    <div className="flex flex-col gap-8 px-8 pt-4" data-add-row>
      {pickers && (
        <div className="flex flex-wrap items-center gap-x-12 gap-y-6">
          <Button type="button" size="small" disabled={disabled} onClick={() => void pick('folders')}>
            Add folder…
          </Button>
          <Button type="button" size="small" disabled={disabled} onClick={() => void pick('files')}>
            Add files…
          </Button>
          {/* Quiet text, no box: wrapped onto its own line, it starts at the same edge as the buttons and rows. */}
          <button
            type="button"
            className="min-h-24 text-sm text-muted hover:text-text disabled:text-faint"
            aria-expanded={typing}
            disabled={disabled}
            onClick={() => (typing ? closeTyping() : setTyping(true))}
          >
            Type a path
          </button>
        </div>
      )}
      {form}
      {!typing && error && <ErrorText>{error}</ErrorText>}
    </div>
  )
}

/** In the desktop app, folders and files dropped on the folders panel or its button are added to the space. */
export function useDropPaths(add: ((dropped: ReturnType<typeof droppedPaths>) => void) | undefined, pickers?: Pickers) {
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  if (!add || !pickers) return { over: false, handlers: {} }
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      depth.current++
      setOver(true)
    },
    onDragLeave: (e: DragEvent) => {
      if (!carriesFiles(e) || --depth.current > 0) return
      setOver(false)
    },
    onDragOver: (e: DragEvent) => carriesFiles(e) && e.preventDefault(),
    onDrop: (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      depth.current = 0
      setOver(false)
      add(droppedPaths(e.dataTransfer, pickers.pathForFile))
    },
  }
  return { over, handlers }
}

/** What agents in a chat may do, in one line, from what its switches and enabled folders resolve to. */
export function accessSummary(layers: PermissionSwitches[], workFolder: WorkFolder, items: ContextItem[] = []) {
  const on = (name: PermissionSwitch) => switchedOn(name, ...layers, workFolder)
  if (allowsAll(...layers, workFolder)) return { parts: ['Allow all', 'no sandbox', 'nothing asks'], warn: true }
  const inPlace = items.filter((i) => i.section === 'folders' && i.enabled && i.mode === 'edit' && !i.git && !i.blocked && !i.missing).length
  const writes = `writes in work folder${inPlace ? ` + ${inPlace} folder${inPlace === 1 ? '' : 's'}` : ''}`
  const reads = on('autoRead') ? [] : [on('autoReadInSpace') ? 'reads outside the space ask' : 'reads outside ask']
  const asks = [...reads, ...(on('autoFetch') ? [] : ['web pages ask'])]
  if (editsAnywhere(...layers, workFolder)) return { parts: ['Not sandboxed', `${writes}, elsewhere asks`, 'commands ask', ...asks], warn: true }
  if (!workFolder.canSandbox) return { parts: ['Not sandboxed', 'runs only with edits outside allowed'], warn: true }
  const commands = !on('autoRunCommands') ? 'commands ask' : on('autoNetworkCommands') ? 'commands run' : 'network asks'
  return { parts: ['Sandboxed', writes, commands, ...asks], warn: false }
}

export function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
      <path d="M1.75 4.25c0-.83.67-1.5 1.5-1.5h3l1.5 1.75h5c.83 0 1.5.67 1.5 1.5v5.75c0 .83-.67 1.5-1.5 1.5h-9.5c-.83 0-1.5-.67-1.5-1.5Z" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Where this space's agents work: a quiet row at the end of Folders, with Show in Finder and Open in Terminal. Its path
 * is Kothar's own (a folder named by the space's id), so it shows only when Settings shows paths in the Context panel.
 */
export function WorkFolderRow({ chatId, path, disabled, send, errors }: {
  chatId: string
  path: string
  disabled: boolean
  send: (m: ClientMessage) => void
  errors?: TerminalErrors
}) {
  const paths = usePathsShown()
  return (
    <section className="flex flex-col px-8" aria-label="Work folder" data-quiet-row>
      <div className="flex min-h-24 min-w-0 items-center gap-4 text-sm text-muted">
        <span className="min-w-0 flex-1">Work folder</span>
        <Hint text="Show in Finder">
          <Button
            variant="ghost"
            size="icon"
            className="grid shrink-0 place-items-center"
            aria-label="Show the work folder in Finder"
            disabled={disabled}
            onClick={() => send({ type: 'reveal', path })}
          >
            <FolderIcon />
          </Button>
        </Hint>
        <TerminalButton chatId={chatId} path={path} what="the work folder" disabled={disabled} send={send} />
      </div>
      {paths.context && <span className="font-mono text-xs leading-[1.45] break-all text-faint">{path}</span>}
      <TerminalError chatId={chatId} path={path} errors={errors} />
    </section>
  )
}

export const SETUP_SCRIPT_ABOUT = "Runs in each new subagent's copy of a git folder before its first message, such as npm ci."

// A space's install command for its subagents' own copies (worktrees): a quiet row showing it (or None) that opens its
// box on a click. Saved when the box loses focus.
export function SetupScriptRow({ chatId, script, disabled, send }: {
  chatId: string
  script: string
  disabled: boolean
  send: (m: ClientMessage) => void
}) {
  const [draft, setDraft] = useState(script)
  const [saved, setSaved] = useState(script)
  const { open, toggle } = useOpen(`install:${chatId}`)
  if (saved !== script) {
    setSaved(script)
    setDraft(script)
  }
  const shown = script.trim().split('\n')[0] ?? ''
  return (
    <section className="relative flex flex-col gap-6 rounded-md px-8" aria-label="Install command" data-quiet-row>
      <button
        type="button"
        className="group flex min-h-24 min-w-0 items-center gap-8 text-left text-sm text-muted"
        aria-expanded={open}
        data-open={open || undefined}
        onClick={toggle}
      >
        <span className="shrink-0">Install command</span>
        <span className={`min-w-0 flex-1 basis-0 truncate ${shown ? 'font-mono text-xs text-faint' : 'text-faint'}`}>{shown || 'None'}</span>
        <Chevron />
      </button>
      {open && <span className="text-xs text-faint">{SETUP_SCRIPT_ABOUT}</span>}
      {open && (
        <textarea
          className="block w-full resize-y px-8 py-6 font-mono text-xs leading-[1.5] focus:border-accent disabled:text-muted"
          aria-label="Install command"
          placeholder="npm ci"
          rows={Math.min(8, Math.max(2, draft.split('\n').length))}
          spellCheck={false}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (draft !== script) send({ type: 'chat.setSetupScript', chatId, ...(draft.trim() && { script: draft }) })
          }}
        />
      )}
    </section>
  )
}

/** Why a folder stays read only, and what would let agents write, as its Mode row says it. */
export const blockedText = (why: string) =>
  `Read only: ${why}. ${why.startsWith('holds ') ? 'Attach a project folder inside it instead' : 'Move the project out'} to let agents write.`

export type DropFailure = { path: string; error: string }
export const dropFailureText = ({ path, error }: DropFailure) => `Couldn't add ${folderName(path)}. ${error}`

// Brings an element into view as it mounts. One function for every element, so React calls it only on mount.
const scrollIntoViewOnMount = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' })

/** A dropped folder or file the chat couldn't take, kept in view until dismissed or the next drop. */
export function DropFailed({ failure, dismiss }: { failure: DropFailure; dismiss: () => void }) {
  return (
    <div ref={scrollIntoViewOnMount} role="alert" className="flex items-start gap-6 pr-12">
      <div className="min-w-0 flex-1 wrap-break-word">
        <ErrorText>{dropFailureText(failure)}</ErrorText>
      </div>
      <Button variant="ghost" size="icon" aria-label={`Dismiss the error about ${folderName(failure.path)}`} onClick={dismiss}>
        ×
      </Button>
    </div>
  )
}
