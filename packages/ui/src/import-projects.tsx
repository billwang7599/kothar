// Import from your setup: what the user's other agent apps already have, found by the engines' adapters and by
// extensions that know an app that isn't an engine, such as Cursor (the core's projects.suggested): project folders (each made a space of its own, named after its folder; git repos start
// picked), MCP servers, skills folders and global instruction files, in one dialog of checkbox groups with one Import
// selected button (the core's setup.import applies it all at once). Add folder… adds other projects: the desktop app's
// picker (several at once), or a typed path in a browser. Folders in places macOS guards are only listed, never looked
// in, until imported. The core's answers are kept here, outside the app's state, as only this dialog and Get started
// read them.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { CarryOver, ChatInfo, ClientMessage, CoreMessage, DetectedSetup, EngineInfo, SetupAttention, SetupImported, SetupServer, SuggestedFolder } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { CARRYOVER_HINT, CarryOverSection, resetCarryover, useCarryOver } from './carryover.tsx'
import { ROW_HOVER } from './row-states.ts'
import { ago } from './search.tsx'
import { nameTaken } from './sidebar.tsx'
import { engineName, folderName } from './state.ts'

let suggested: SuggestedFolder[] | undefined
let detected: DetectedSetup | undefined
let imported: SetupImported | undefined
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps the core's latest suggestions. */
export function receiveSuggestions(message: Extract<CoreMessage, { type: 'projects.suggested' }>) {
  suggested = message.folders
  detected = message.setup
  listeners.forEach((listener) => listener())
}

/** Keeps what the core's last import did, for the dialog's summary. */
export function receiveImported(message: Extract<CoreMessage, { type: 'setup.imported' }>) {
  imported = { spaces: message.spaces, done: message.done, skipped: message.skipped }
  listeners.forEach((listener) => listener())
}

/** For tests: forget the suggestions, as a new window would. */
export function resetSuggestions() {
  suggested = undefined
  detected = undefined
  imported = undefined
  listeners.forEach((listener) => listener())
}

/** The suggestions, asked for again each time `ask` turns true (undefined until the core answers once). */
export function useSuggestions(ask: boolean, connected: boolean, send: (m: ClientMessage) => void) {
  const folders = useSyncExternalStore(subscribe, () => suggested)
  useEffect(() => {
    if (ask && connected) send({ type: 'projects.suggest' })
  }, [ask, connected, send])
  return folders
}

/** The MCP servers, skills and instructions found, from the same answer as the suggestions. */
export const useDetectedSetup = () => useSyncExternalStore(subscribe, () => detected)

/** How much the setup offers beyond projects, for Get started's count. */
export const setupCount = (setup: DetectedSetup | undefined) =>
  setup ? setup.servers.length + setup.skills.length + setup.instructions.length + setup.commands.length : 0

/** What starts picked: git repos, and folders Kothar didn't look in (macOS guards them), which engines worked in. */
export const pickedAtFirst = (folder: SuggestedFolder) => folder.git !== false

const GUARDED_HINT = 'In a folder macOS protects, so Kothar looks inside only once you import it'
const TAKEN_HINT = `Another ${CHAT_NOUN.one} has this name. Importing makes this one too; rename either later.`
const ADDED_HINT = 'Added by you'

/** A project in the list: a suggestion, or a folder the user added (from: the old agent that named it). */
export type ProjectRow = SuggestedFolder & { added?: true; from?: string }

/**
 * Which projects are listed and picked: the user's added folders first, then the suggestions; git repos and guarded
 * folders start picked (pickedAtFirst), added ones too. Shared by the Import projects dialog and any other step that
 * lists projects to bring over.
 */
export function useProjectPicks(folders: SuggestedFolder[] | undefined) {
  const [added, setAdded] = useState<ProjectRow[]>([])
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const rows: ProjectRow[] = [...added, ...(folders ?? []).filter((f) => !added.some((a) => a.path === f.path))]
  const chosen = picked ?? new Set([...added.map((a) => a.path), ...(folders ?? []).filter(pickedAtFirst).map((f) => f.path)])
  const toggle = (path: string) => {
    const next = new Set(chosen)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    setPicked(next)
  }
  const add = (paths: string[], from?: string) => {
    const fresh = paths.map((p) => p.trim()).filter((p) => p && !rows.some((r) => r.path === p))
    if (!fresh.length) return
    const now = new Date().toISOString()
    setAdded((list) => [...fresh.map((path) => ({ path, name: folderName(path), engines: [], at: now, added: true as const, ...(from && { from }) })), ...list])
    setPicked(new Set([...chosen, ...fresh]))
  }
  const reset = () => {
    setAdded([])
    setPicked(null)
  }
  const count = rows.filter((r) => chosen.has(r.path)).length
  return { rows, chosen, toggle, add, count, reset, added }
}

type ProjectListProps = {
  rows: ProjectRow[]
  chosen: ReadonlySet<string>
  toggle: (path: string) => void
  chats: Pick<ChatInfo, 'id' | 'name' | 'parentId' | 'extension'>[]
  engines: Pick<EngineInfo, 'id' | 'name'>[]
}

/** The projects as checkbox rows: name, git, a name another space has, path, and which engines worked there when. */
export function ProjectList({ rows, chosen, toggle, chats, engines }: ProjectListProps) {
  const engineLabel = (ids: string[]) => ids.map((id) => engineName(engines.find((e) => e.id === id) ?? { id })).join(', ')
  return (
    <ul
      className="-ml-4 flex flex-col gap-1 py-2 pl-4"
      aria-label="Projects"
    >
      {rows.map((row) => (
        <li key={row.path}>
          <label className={`flex items-center gap-10 rounded px-4 py-4 text-sm ${ROW_HOVER}`}>
            <input
              type="checkbox"
              checked={chosen.has(row.path)}
              onChange={() => toggle(row.path)}
              aria-label={row.name}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-baseline gap-8">
                <span className="truncate font-medium">{row.name}</span>
                {row.git && <span className="shrink-0 text-xs text-faint">git</span>}
                {nameTaken(chats, row.name) && (
                  <Hint text={TAKEN_HINT}>
                    <span className="shrink-0 text-xs text-amber">Name taken</span>
                  </Hint>
                )}
              </span>
              <span className="truncate font-mono text-xs text-muted" title={row.path}>
                {row.path}
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-end text-xs text-faint">
              {row.added ? (
                <Hint text={row.from ? `Named by ${row.from} in its answer` : ADDED_HINT}>
                  <span>{row.from ?? 'Added'}</span>
                </Hint>
              ) : (
                <>
                  <span>{engineLabel(row.engines)}</span>
                  {row.git === undefined ? (
                    <Hint text={GUARDED_HINT}>
                      <span>{ago(row.at)}</span>
                    </Hint>
                  ) : (
                    <span>{ago(row.at)}</span>
                  )}
                </>
              )}
            </span>
          </label>
        </li>
      ))}
    </ul>
  )
}

// Why each kind of server warning shows, and what to do about it.
const ATTENTION_HINT: Record<SetupAttention['kind'], string> = {
  token: 'Its key or token came from your shell or was left blank, so it isn’t copied. It imports, and asks for the key in Settings → MCP servers',
  signIn: 'A remote server with no key set usually asks you to sign in the first time it’s used. It imports; sign in from Settings → MCP servers',
  program: 'Kothar couldn’t find what it runs. It imports, but won’t start until that program is installed',
}
const SKILLS_HINT = 'Linked, not copied: agents on every engine see these skills, and changes made there reach the next message. Kothar never changes the folder'
const INSTRUCTIONS_HINT =
  'Linked, not copied: every space gets this file after your global AGENTS.md, read fresh each message. Kothar never changes it; switch it off per space in Context'
const SERVERS_HINT = 'Copied into Kothar and turned on. Keys go in Kothar’s secrets file, readable only by you. Kothar never changes the other app’s files'
const COMMANDS_HINT =
  'Copied into your Kothar skills, since a command is one file rather than a skill folder: later edits in Claude Code don’t follow. Agents on every engine can use them, and they show in the message box’s / menu. Where a command says $ARGUMENTS, the agent uses the details you give with your request'
const PROJECT_SERVERS_HINT = 'Read from each imported project when you import, not before, so Kothar doesn’t look inside the folders now'
const PROJECT_COMMANDS_HINT = 'Read from each imported project’s .claude/commands when you import, not before, so Kothar doesn’t look inside the folders now'
export const PERMISSIONS_NOTE = 'Claude Code’s permission rules aren’t imported: Kothar starts on Always ask.'
const PERMISSIONS_HINT =
  'Its rules match Claude Code’s own tool names and patterns, which don’t map one to one onto Kothar’s. Copying them could quietly allow more than you meant, so you choose in Settings → Permissions'

/** A row's key for a server: where it's set up, and its name. */
export const serverKey = (server: Pick<SetupServer, 'file' | 'name'>) => `${server.file}\u0000${server.name}`

/** A path with the home folder as ~, when the path says where home is (/Users/x or /home/x). */
const shortPath = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')

const kindOf = (server: SetupServer) =>
  server.transport === 'stdio' ? `runs ${(server.command ?? '').split('/').at(-1)}` : server.transport === 'sse' ? 'remote (SSE)' : 'remote'

/** A checkbox group of the dialog: a heading with its count and a hint, then its rows. Hidden when empty. */
function Group({ label, hint, count, children, id }: { label: string; hint: string; count?: number; children: ReactNode; id?: string }) {
  return (
    <section className="flex flex-col gap-4" aria-label={label} id={id}>
      <h3 className="flex items-baseline gap-6 font-semibold">
        <Hint text={hint} align="start">
          <span>{label}</span>
        </Hint>
        {count !== undefined && <span className="text-sm font-normal text-faint">{count}</span>}
      </h3>
      {children}
    </section>
  )
}

/** One checkbox row: a name with badges, a path or detail under it, and something small at its end. */
function CheckRow(props: { label: string; checked: boolean; toggle: () => void; detail: ReactNode; title?: string; end?: ReactNode; badges?: ReactNode }) {
  return (
    <li>
      <label className={`flex items-center gap-10 rounded px-4 py-4 text-sm ${ROW_HOVER}`}>
        <input type="checkbox" checked={props.checked} onChange={props.toggle} aria-label={props.label} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-8">
            <span className="truncate font-medium">{props.label}</span>
            {props.badges}
          </span>
          <span className="truncate font-mono text-xs text-muted" title={props.title}>
            {props.detail}
          </span>
        </span>
        {props.end && <span className="flex shrink-0 flex-col items-end text-xs text-faint">{props.end}</span>}
      </label>
    </li>
  )
}

/** Which servers, skills folders and instruction files are picked: all of them at first. */
export function useSetupPicks(setup: DetectedSetup | undefined) {
  const [unpicked, setUnpicked] = useState<Set<string>>(new Set())
  const toggle = (key: string) =>
    setUnpicked((was) => {
      const next = new Set(was)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const picked = (key: string) => !unpicked.has(key)
  // Commands start unpicked: their wording assumes Claude Code's tools, so the user opts in.
  const [commandKeys, setCommandKeys] = useState<Set<string>>(new Set())
  const [projectCommands, setProjectCommands] = useState(false)
  // A project's own servers too (DetectedSetup.projectServers): read on Import, so the user opts in.
  const [projectServers, setProjectServers] = useState(false)
  const toggleCommand = (name: string) =>
    setCommandKeys((was) => {
      const next = new Set(was)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  const commands = (setup?.commands ?? []).filter((c) => commandKeys.has(c.name))
  const servers = (setup?.servers ?? []).filter((s) => picked(serverKey(s)))
  const skills = (setup?.skills ?? []).filter((s) => picked(s.path))
  const instructions = (setup?.instructions ?? []).filter((s) => picked(s.path))
  const reset = () => {
    setUnpicked(new Set())
    setCommandKeys(new Set())
    setProjectCommands(false)
    setProjectServers(false)
  }
  return {
    toggle,
    picked,
    servers,
    skills,
    instructions,
    commands,
    commandKeys,
    toggleCommand,
    projectCommands,
    setProjectCommands,
    projectServers,
    setProjectServers,
    reset,
  }
}

type Props = {
  open: boolean
  close: () => void
  chats: Pick<ChatInfo, 'id' | 'name' | 'parentId' | 'extension'>[]
  engines: Pick<EngineInfo, 'id' | 'name'>[]
  connected: boolean
  send: (m: ClientMessage) => void
  /** The desktop app's picker, several folders at once; a browser types a path instead. */
  pickFolders?: (title?: string) => Promise<string[]>
  /** Opens a space Import made. */
  openChat?: (chatId: string) => void
  /** Opened from Get started's "Bring what your old agent knows": that section is scrolled into view. */
  start?: 'carryover'
  /** Settings → Permissions, from the old agent's permissions. */
  openPermissions?: () => void
}

export function ImportSetupDialog({ open, close, chats, engines, connected, send, pickFolders, openChat, start, openPermissions }: Props) {
  const focus = useReturnFocus()
  const folders = useSuggestions(open, connected, send)
  const setup = useDetectedSetup()
  const result = useSyncExternalStore(subscribe, () => imported)
  const projects = useProjectPicks(folders)
  const picks = useSetupPicks(setup)
  const carry = useCarryOver(open)
  // The folders an old agent named, once per answer read, join Projects, picked and labelled with the app.
  const carried = useRef<CarryOver | undefined>(undefined)
  useEffect(() => {
    const read = carry.result
    if (!read || read === carried.current) return
    carried.current = read
    if (read.projects.length) projects.add(read.projects, read.from ?? 'Your old agent')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carry.result])
  const carryRef = useRef<HTMLDivElement>(null)
  const [typed, setTyped] = useState('')
  const [shown, setShown] = useState(false)
  // The import sent and not yet answered; then its answer shows in place of the groups.
  const [waiting, setWaiting] = useState<SetupImported | undefined | 'sent'>(undefined)
  const pathId = useId()
  // Each opening starts over: what the core found, everything picked but folders that aren't git repos.
  if (open !== shown) {
    setShown(open)
    if (open) {
      projects.reset()
      picks.reset()
      resetCarryover()
      setTyped('')
      setWaiting(undefined)
    }
  }
  if (waiting === 'sent' && result) setWaiting(result)
  const summary = waiting && waiting !== 'sent' ? waiting : undefined
  const addTyped = (e: FormEvent) => {
    e.preventDefault()
    projects.add([typed])
    setTyped('')
  }
  const engineLabel = (ids: string[]) => ids.map((id) => engineName(engines.find((e) => e.id === id) ?? { id })).join(', ')
  const total = projects.count + picks.servers.length + picks.skills.length + picks.instructions.length + picks.commands.length + carry.count
  // From Get started's "Bring what your old agent knows": that section in view, at its Copy prompt.
  useEffect(() => {
    if (!open || start !== 'carryover') return
    const frame = requestAnimationFrame(() => {
      carryRef.current?.scrollIntoView?.({ block: 'start' })
      carryRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open, start])
  const importPicked = () => {
    imported = undefined
    setWaiting('sent')
    send({
      type: 'setup.import',
      folders: projects.rows.filter((r) => projects.chosen.has(r.path)).map((r) => r.path),
      // The app it came from, so its row in Settings → MCP servers says so.
      servers: picks.servers.map(({ engines: from, attention: _, ...server }) => ({ ...server, app: server.app ?? engineLabel(from.slice(0, 1)) })),
      skills: picks.skills.map((s) => s.path),
      instructions: picks.instructions.map((s) => s.path),
      commands: picks.commands.map(({ engines: _, ...command }) => command),
      projectCommands: picks.projectCommands && projects.count > 0,
      projectServers: picks.projectServers && projects.count > 0,
      ...(carry.picked && { carryover: carry.picked }),
    })
  }
  const finish = () => {
    const last = summary?.spaces.at(-1)
    close()
    if (last) openChat?.(last)
  }
  const looking = folders === undefined && !projects.rows.length
  const projectServers = projects.rows.length > 0 ? (setup?.projectServers ?? []) : []
  const claudeCode = !!setup && [...setup.servers, ...setup.skills, ...setup.instructions, ...setup.commands].some((s) => s.engines.includes('claude-code'))

  return (
    <Dialog.Root open={open} onOpenChange={(o) => o || close()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 z-30 bg-backdrop" {...MOTION.fade} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={focus.remember}
              onCloseAutoFocus={focus.restore}
            >
              <m.div
                className="fixed inset-0 z-30 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(600px,calc(100vw-32px))] flex-col gap-12 overflow-hidden rounded-xl border bg-panel p-16 pt-14 text-text shadow-overlay"
                {...MOTION.pop}
              >
                <div className="flex flex-col gap-4">
                  <Dialog.Title className="display text-title leading-[1.2]">Import from your setup</Dialog.Title>
                  <p className="text-sm text-muted">
                    {summary ? 'Done.' : 'What your other agent apps already have. Kothar only reads their files.'}
                  </p>
                </div>
                {summary ? (
                  <ImportSummary summary={summary} />
                ) : waiting === 'sent' ? (
                  <p className="text-sm text-muted">Importing…</p>
                ) : (
                  <div className="-mr-14 flex min-h-0 flex-col gap-16 scroll-inset scroll-inset-tight overflow-y-auto pr-14">
                    <Group label="Projects" hint={`Each folder becomes a ${CHAT_NOUN.one}, named after it. Suggested from where your engines worked lately`} count={projects.rows.length}>
                      {looking ? (
                        <p className="text-sm text-muted">Looking at your setup…</p>
                      ) : !projects.rows.length ? (
                        <p className="text-sm text-muted">No recent projects found. Add a folder instead.</p>
                      ) : (
                        <ProjectList rows={projects.rows} chosen={projects.chosen} toggle={projects.toggle} chats={chats} engines={engines} />
                      )}
                      {!pickFolders && (
                        <form className="flex gap-6" onSubmit={addTyped}>
                          <label htmlFor={pathId} className="sr-only">
                            Folder path
                          </label>
                          <input
                            id={pathId}
                            className="min-w-0 flex-1 font-mono text-sm"
                            value={typed}
                            placeholder="~/code/project"
                            spellCheck={false}
                            onChange={(e) => setTyped(e.target.value)}
                          />
                          <Button type="submit" disabled={!typed.trim()}>
                            Add folder
                          </Button>
                        </form>
                      )}
                    </Group>
                    {(!!setup?.servers.length || !!projectServers.length) && (
                      <Group label="MCP servers" hint={SERVERS_HINT} count={setup?.servers.length ?? 0}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="MCP servers">
                          {setup?.servers.map((server) => (
                            <CheckRow
                              key={serverKey(server)}
                              label={server.name}
                              checked={picks.picked(serverKey(server))}
                              toggle={() => picks.toggle(serverKey(server))}
                              detail={server.transport === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : server.url}
                              title={server.file}
                              badges={
                                <>
                                  <span className="shrink-0 text-xs text-faint">{kindOf(server)}</span>
                                  {server.attention?.map((a) => (
                                    <Hint key={a.kind} text={ATTENTION_HINT[a.kind]}>
                                      <span className="shrink-0 text-xs text-amber">{a.text}</span>
                                    </Hint>
                                  ))}
                                </>
                              }
                              end={<span>{server.app ?? engineLabel(server.engines)}</span>}
                            />
                          ))}
                          {projectServers.length > 0 && (
                            <li>
                              <label className={`flex items-center gap-10 rounded px-4 py-4 text-sm ${ROW_HOVER}`}>
                                <input
                                  type="checkbox"
                                  checked={picks.projectServers}
                                  onChange={() => picks.setProjectServers(!picks.projectServers)}
                                  aria-label="Servers in the projects you import"
                                />
                                <Hint text={PROJECT_SERVERS_HINT} align="start">
                                  <span>
                                    Also the servers in the projects you import{' '}
                                    {projectServers.map((one, i) => (
                                      <span key={one.file}>
                                        {i > 0 && ', '}
                                        <span className="font-mono text-xs text-muted">{one.file}</span>
                                      </span>
                                    ))}
                                  </span>
                                </Hint>
                                <span className="ml-auto shrink-0 text-xs text-faint">{[...new Set(projectServers.map((one) => one.source))].join(', ')}</span>
                              </label>
                            </li>
                          )}
                        </ul>
                      </Group>
                    )}
                    {!!setup?.skills.length && (
                      <Group label="Skills" hint={SKILLS_HINT} count={setup.skills.length}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="Skills">
                          {setup.skills.map((folder) => (
                            <CheckRow
                              key={folder.path}
                              label={folder.count === 1 ? '1 skill' : `${folder.count} skills`}
                              checked={picks.picked(folder.path)}
                              toggle={() => picks.toggle(folder.path)}
                              detail={shortPath(folder.path)}
                              title={folder.path}
                              end={<span>{engineLabel(folder.engines)}</span>}
                            />
                          ))}
                        </ul>
                      </Group>
                    )}
                    {!!setup?.instructions.length && (
                      <Group label="Instructions" hint={INSTRUCTIONS_HINT} count={setup.instructions.length}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="Instructions">
                          {setup.instructions.map((file) => (
                            <CheckRow
                              key={file.path}
                              label={file.path.split('/').at(-1)!}
                              checked={picks.picked(file.path)}
                              toggle={() => picks.toggle(file.path)}
                              detail={shortPath(file.path)}
                              title={file.path}
                              badges={<span className="shrink-0 text-xs text-faint">linked, read-only</span>}
                              end={<span>{engineLabel(file.engines)}</span>}
                            />
                          ))}
                        </ul>
                      </Group>
                    )}
                    {(!!setup?.commands.length || (claudeCode && projects.rows.length > 0)) && (
                      <Group label="Commands" hint={COMMANDS_HINT} count={setup?.commands.length ?? 0}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="Commands">
                          {setup?.commands.map((command) => (
                            <CheckRow
                              key={command.name}
                              label={`/${command.name}`}
                              checked={picks.commandKeys.has(command.name)}
                              toggle={() => picks.toggleCommand(command.name)}
                              detail={command.description}
                              title={command.file}
                              badges={<span className="shrink-0 text-xs text-faint">as a skill</span>}
                              end={<span>{engineLabel(command.engines)}</span>}
                            />
                          ))}
                          {projects.rows.length > 0 && (
                            <li>
                              <label className={`flex items-center gap-10 rounded px-4 py-4 text-sm ${ROW_HOVER}`}>
                                <input
                                  type="checkbox"
                                  checked={picks.projectCommands}
                                  onChange={() => picks.setProjectCommands(!picks.projectCommands)}
                                  aria-label="Commands in the projects you import"
                                />
                                <Hint text={PROJECT_COMMANDS_HINT} align="start">
                                  <span>
                                    Also the commands in the projects you import <span className="font-mono text-xs text-muted">.claude/commands</span>
                                  </span>
                                </Hint>
                              </label>
                            </li>
                          )}
                        </ul>
                      </Group>
                    )}
                    <div ref={carryRef}>
                      <CarryOverSection
                        carry={carry}
                        connected={connected}
                        send={send}
                        openPermissions={openPermissions}
                        group={(children) => (
                          <Group label="Bring what your old agent knows" hint={CARRYOVER_HINT} count={carry.result ? carry.count : undefined}>
                            {children}
                          </Group>
                        )}
                      />
                    </div>
                    {/* The pasted permissions carry their own "Not applied" line, so this one would only repeat it. */}
                    {claudeCode && !carry.result?.permissions.length && (
                      <p className="text-xs text-muted">
                        <Hint text={PERMISSIONS_HINT} align="start">
                          <span>{PERMISSIONS_NOTE}</span>
                        </Hint>
                      </p>
                    )}
                  </div>
                )}
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-8" data-dialog-buttons>
                  {summary ? (
                    <Button variant="primary" onClick={finish}>
                      Done
                    </Button>
                  ) : (
                    <>
                      {pickFolders && (
                        <Button
                          type="button"
                          className="mr-auto"
                          disabled={!connected || !!waiting}
                          onClick={() => void pickFolders('Add project folders').then(projects.add)}
                        >
                          Add folder…
                        </Button>
                      )}
                      <Dialog.Close asChild>
                        <Button type="button">Cancel</Button>
                      </Dialog.Close>
                      <Button variant="primary" disabled={!connected || !total || !!waiting} onClick={importPicked}>
                        Import selected
                      </Button>
                    </>
                  )}
                </div>
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

/** What the import did, and what it left out and why. */
function ImportSummary({ summary }: { summary: SetupImported }) {
  return (
    <div className="flex min-h-0 flex-col gap-8 overflow-y-auto text-sm">
      {summary.done.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Imported">
          {summary.done.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {!summary.done.length && <p className="text-muted">Nothing was imported.</p>}
      {summary.skipped.length > 0 && (
        <ul className="flex flex-col gap-2 text-amber" aria-label="Left out">
          {summary.skipped.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
