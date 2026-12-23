// Import from your setup: what the user's other agent apps already have, found by the engines' adapters and by
// extensions that know an app that isn't an engine, such as Cursor (the core's projects.suggested): project folders (each made a space of its own, named after its folder; git repos start
// picked), MCP servers, skills folders and global instruction files, in one dialog of checkbox groups with one Import
// selected button (the core's setup.import applies it all at once). Add folder… adds other projects: the desktop app's
// picker (several at once), or a typed path in a browser. Folders in places macOS guards are only listed, never looked
// in, until imported. The core's answers are kept here, outside the app's state, as only this dialog and the setup
// screen read them.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import { agoWords } from '@kothar/core/shared'
import type { CarryOver, ChatInfo, ClientMessage, DetectedSetup, EngineInfo, SetupAttention, SetupImported, SetupLeft, SetupServer, SuggestedFolder } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { CARRYOVER_HINT, CarryOverSection, resetCarryover, useCarryOver } from './carryover.tsx'
import { ROW_HOVER } from './row-states.ts'
import { nameTaken } from './sidebar.tsx'
import { engineName, folderName } from './state.ts'
import { forgetImported, useDetectedSetup, useImported, useSuggested } from './setup-store.ts'

// The core's answers live in setup-store.ts, read at launch and by the setup screen without this dialog's code.
export { receiveImported, receiveSuggestions, resetSuggestions } from './setup-store.ts'

/** The suggestions, asked for again each time `ask` turns true (undefined until the core answers once). */
function useSuggestions(ask: boolean, connected: boolean, send: (m: ClientMessage) => void) {
  const folders = useSuggested()
  useEffect(() => {
    if (ask && connected) send({ type: 'projects.suggest' })
  }, [ask, connected, send])
  return folders
}

/** What starts picked: git repos, and folders Kothar didn't look in (macOS guards them), which engines worked in. */
const pickedAtFirst = (folder: SuggestedFolder) => folder.git !== false

const GUARDED_HINT = 'macOS protects it; Kothar looks once imported'
const TAKEN_HINT = 'Rename either one later'
const ADDED_HINT = 'Added by you'

/** A project in the list: a suggestion, or a folder the user added (from: the old agent that named it). */
type ProjectRow = SuggestedFolder & { added?: true; from?: string }

/**
 * Which projects are listed and picked: the user's added folders first, then the suggestions; git repos and guarded
 * folders start picked (pickedAtFirst), added ones too. Shared by the Import projects dialog and any other step that
 * lists projects to bring over.
 */
function useProjectPicks(folders: SuggestedFolder[] | undefined) {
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
function ProjectList({ rows, chosen, toggle, chats, engines }: ProjectListProps) {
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
              <CutDetail text={row.path} />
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
                      <span>{agoWords(row.at)}</span>
                    </Hint>
                  ) : (
                    <span>{agoWords(row.at)}</span>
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
  token: 'Add its key in Settings → MCP servers',
  signIn: 'Sign in from Settings → MCP servers',
  program: 'Won’t start until that’s installed',
}
// Each group's one short line, under its heading.
const SKILLS_ABOUT = 'Linked, not copied. Kothar never changes the folder.'
const INSTRUCTIONS_ABOUT = 'Linked, not copied. Every space reads them fresh.'
const SERVERS_ABOUT = 'Copied and turned on. Keys stay readable only by you.'
const COMMANDS_ABOUT = 'Copied in as skills. Later edits in Claude Code don’t follow.'
// What Import leaves in each app (DetectedSetup.left), counted on one line, and why on hover.
const LEFT_WORDS: Record<SetupLeft['kind'], [string, string]> = {
  permissions: ['permission rule', 'permission rules'],
  hooks: ['hook', 'hooks'],
  agents: ['subagent definition', 'subagent definitions'],
}
export const LEFT_HINT = 'Kothar starts on Always ask, never runs another app’s hooks, and gives subagents their task from the chat.'

/** "Left in Claude Code: 7 permission rules, 2 hooks", one line per app. */
export function leftLines(left: DetectedSetup['left'], label: (ids: string[]) => string): string[] {
  const apps = new Map<string, string[]>()
  for (const one of left ?? []) {
    const app = label(one.engines)
    apps.set(app, [...(apps.get(app) ?? []), `${one.count} ${LEFT_WORDS[one.kind][one.count === 1 ? 0 : 1]}`])
  }
  return [...apps].map(([app, parts]) => `Left in ${app}: ${parts.join(', ')}`)
}

/** A row's key for a server: where it's set up, and its name. */
export const serverKey = (server: Pick<SetupServer, 'file' | 'name'>) => `${server.file}\u0000${server.name}`

/** A path with the home folder as ~, when the path says where home is (/Users/x or /home/x). */
const shortPath = (path: string) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~')

const SECRET_WORD = 'key|token|secret|password|passwd|pwd|auth|credential'
const SECRETS: [RegExp, string][] = [
  // A URL's password: postgres://user:pw@host
  [/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1•••@'],
  // name=value where the name says secret: ?api_key=…, --token=…, TOKEN=…
  [new RegExp(`((?:^|[?&;\\s])[\\w.-]*(?:${SECRET_WORD})[\\w.-]*=)[^&\\s]+`, 'gi'), '$1•••'],
  // A flag that says secret, then its value: --api-key abc
  [new RegExp(`((?:^|\\s)--?[\\w-]*(?:${SECRET_WORD})[\\w-]*\\s+)(?!-)\\S+`, 'gi'), '$1•••'],
  // Well-known token shapes, wherever they are.
  [/\b(?:gh[pousr]_|github_pat_|sk-|sk_live_|xox[abpr]-|glpat-|AKIA|AIza)[\w-]{6,}/g, '•••'],
]

/** A server's command line or address as shown: any password, key or token in it masked. Its secrets never show. */
export const masked = (text: string) => SECRETS.reduce((shown, [find, put]) => shown.replace(find, put), text)

const kindOf = (server: SetupServer) =>
  server.transport === 'stdio' ? `runs ${(server.command ?? '').split('/').at(-1)}` : server.transport === 'sse' ? 'remote (SSE)' : 'remote'

/** A checkbox group of the dialog: a heading with its count, one short line on what importing it does, then its rows. */
function Group({ label, about, count, children, id }: { label: string; about: string; count?: number; children: ReactNode; id?: string }) {
  return (
    <section className="flex flex-col gap-4" aria-label={label} id={id}>
      <h3 className="flex items-baseline gap-6 font-semibold">
        <span>{label}</span>
        {count !== undefined && <span className="text-sm font-normal text-faint">{count}</span>}
      </h3>
      <p className="text-xs text-muted" data-group-about>
        {about}
      </p>
      {children}
    </section>
  )
}

/** A row's path or detail on one line; only while it's cut does hovering show it whole. */
function CutDetail({ text }: { text: ReactNode }) {
  const line = <span className="truncate font-mono text-xs text-muted">{text}</span>
  return typeof text === 'string' ? (
    <Hint text={text} whenCut align="start">
      {line}
    </Hint>
  ) : (
    line
  )
}

/** One checkbox row: a name with badges, a path or detail under it, and something small at its end. */
function CheckRow(props: { label: string; checked: boolean; toggle: () => void; detail: ReactNode; end?: ReactNode; badges?: ReactNode }) {
  return (
    <li>
      <label className={`flex items-center gap-10 rounded px-4 py-4 text-sm ${ROW_HOVER}`}>
        <input type="checkbox" checked={props.checked} onChange={props.toggle} aria-label={props.label} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-8">
            <span className="truncate font-medium">{props.label}</span>
            {props.badges}
          </span>
          <CutDetail text={props.detail} />
        </span>
        {props.end && <span className="flex shrink-0 flex-col items-end text-xs text-faint">{props.end}</span>}
      </label>
    </li>
  )
}

/** Which servers, skills folders and instruction files are picked: all of them at first. */
function useSetupPicks(setup: DetectedSetup | undefined) {
  const [unpicked, setUnpicked] = useState<Set<string>>(new Set())
  const toggle = (key: string) =>
    setUnpicked((was) => {
      const next = new Set(was)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const picked = (key: string) => !unpicked.has(key)
  // Commands start picked too, as in other apps' imports: each comes over as a skill whose note explains its
  // placeholders, so it works on every engine. The projects' own are read only once those are imported.
  const [commandsOff, setCommandsOff] = useState<Set<string>>(new Set())
  const [projectCommands, setProjectCommands] = useState(true)
  // A project's own servers too (DetectedSetup.projectServers): read on Import, so the user opts in.
  const [projectServers, setProjectServers] = useState(false)
  const toggleCommand = (name: string) =>
    setCommandsOff((was) => {
      const next = new Set(was)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  const commandOn = (name: string) => !commandsOff.has(name)
  const commands = (setup?.commands ?? []).filter((c) => commandOn(c.name))
  const servers = (setup?.servers ?? []).filter((s) => picked(serverKey(s)))
  const skills = (setup?.skills ?? []).filter((s) => picked(s.path))
  const instructions = (setup?.instructions ?? []).filter((s) => picked(s.path))
  const reset = () => {
    setUnpicked(new Set())
    setCommandsOff(new Set())
    setProjectCommands(true)
    setProjectServers(false)
  }
  return {
    toggle,
    picked,
    servers,
    skills,
    instructions,
    commands,
    commandOn,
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
  /** Settings → Permissions, from the old agent's permissions. */
  openPermissions?: () => void
}

export function ImportSetupDialog({ open, close, chats, engines, connected, send, pickFolders, openChat, openPermissions }: Props) {
  const focus = useReturnFocus()
  const folders = useSuggestions(open, connected, send)
  const setup = useDetectedSetup()
  const result = useImported()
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
  const claudeCode = !!setup && [...setup.servers, ...setup.skills, ...setup.instructions, ...setup.commands].some((s) => s.engines.includes('claude-code'))
  const commandsShown = !!setup?.commands.length || (claudeCode && projects.rows.length > 0)
  const total = projects.count + picks.servers.length + picks.skills.length + picks.instructions.length + picks.commands.length + carry.count
  const importPicked = () => {
    forgetImported()
    setWaiting('sent')
    send({
      type: 'setup.import',
      folders: projects.rows.filter((r) => projects.chosen.has(r.path)).map((r) => r.path),
      // The app it came from, so its row in Settings → MCP servers says so.
      servers: picks.servers.map(({ engines: from, attention: _, ...server }) => ({ ...server, app: server.app ?? engineLabel(from.slice(0, 1)) })),
      skills: picks.skills.map((s) => s.path),
      instructions: picks.instructions.map((s) => s.path),
      commands: picks.commands.map(({ engines: _, ...command }) => command),
      // Only when its box showed: a project's commands are read on a tick the user could see.
      projectCommands: picks.projectCommands && projects.count > 0 && commandsShown,
      projectServers: picks.projectServers && projects.count > 0,
      ...(carry.picked && { carryover: carry.picked }),
    })
  }
  // Into the newest project (spaces are made in the list's order, newest first): what they were just working on.
  const finish = () => {
    const newest = summary?.spaces[0]
    close()
    if (newest) openChat?.(newest)
  }
  const looking = folders === undefined && !projects.rows.length
  const projectServers = projects.rows.length > 0 ? (setup?.projectServers ?? []) : []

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
                className="fixed inset-0 z-30 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(600px,calc(100vw-32px))] flex-col gap-12 overflow-hidden rounded-xl border bg-elevated p-16 pt-14 text-text shadow-overlay"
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
                    <Group label="Projects" about={`Each folder becomes a ${CHAT_NOUN.one}. Suggested from recent work.`} count={projects.rows.length}>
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
                      <Group label="MCP servers" about={SERVERS_ABOUT} count={setup?.servers.length ?? 0}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="MCP servers">
                          {setup?.servers.map((server) => (
                            <CheckRow
                              key={serverKey(server)}
                              label={server.name}
                              checked={picks.picked(serverKey(server))}
                              toggle={() => picks.toggle(serverKey(server))}
                              detail={masked(server.transport === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : (server.url ?? ''))}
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
                                <span>
                                  Also the servers in the projects you import{' '}
                                  {projectServers.map((one, i) => (
                                    <span key={one.file}>
                                      {i > 0 && ', '}
                                      <span className="font-mono text-xs text-muted">{one.file}</span>
                                    </span>
                                  ))}
                                </span>
                                <span className="ml-auto shrink-0 text-xs text-faint">{[...new Set(projectServers.map((one) => one.source))].join(', ')}</span>
                              </label>
                            </li>
                          )}
                        </ul>
                      </Group>
                    )}
                    {!!setup?.skills.length && (
                      <Group label="Skills" about={SKILLS_ABOUT} count={setup.skills.length}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="Skills">
                          {setup.skills.map((folder) => (
                            <CheckRow
                              key={folder.path}
                              label={folder.count === 1 ? '1 skill' : `${folder.count} skills`}
                              checked={picks.picked(folder.path)}
                              toggle={() => picks.toggle(folder.path)}
                              detail={shortPath(folder.path)}
                              end={<span>{engineLabel(folder.engines)}</span>}
                            />
                          ))}
                        </ul>
                      </Group>
                    )}
                    {!!setup?.instructions.length && (
                      <Group label="Instructions" about={INSTRUCTIONS_ABOUT} count={setup.instructions.length}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="Instructions">
                          {setup.instructions.map((file) => (
                            <CheckRow
                              key={file.path}
                              label={file.path.split('/').at(-1)!}
                              checked={picks.picked(file.path)}
                              toggle={() => picks.toggle(file.path)}
                              detail={shortPath(file.path)}
                              badges={<span className="shrink-0 text-xs text-faint">linked, read-only</span>}
                              end={<span>{engineLabel(file.engines)}</span>}
                            />
                          ))}
                        </ul>
                      </Group>
                    )}
                    {commandsShown && (
                      <Group label="Commands" about={COMMANDS_ABOUT} count={setup?.commands.length ?? 0}>
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="Commands">
                          {setup?.commands.map((command) => (
                            <CheckRow
                              key={command.name}
                              label={`/${command.name}`}
                              checked={picks.commandOn(command.name)}
                              toggle={() => picks.toggleCommand(command.name)}
                              detail={command.description}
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
                                <span>
                                  Also the commands in the projects you import <span className="font-mono text-xs text-muted">.claude/commands</span>
                                </span>
                              </label>
                            </li>
                          )}
                        </ul>
                      </Group>
                    )}
                    <CarryOverSection
                      carry={carry}
                      connected={connected}
                      send={send}
                      openPermissions={openPermissions}
                      group={(children) => (
                        <Group label="Bring what your old agent knows" about={CARRYOVER_HINT} count={carry.result ? carry.count : undefined}>
                          {children}
                        </Group>
                      )}
                    />
                    {leftLines(setup?.left, engineLabel).map((line) => (
                      <Hint key={line} text={LEFT_HINT} align="start">
                        <p className="self-start text-xs text-muted" data-left>
                          {line}
                        </p>
                      </Hint>
                    ))}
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
