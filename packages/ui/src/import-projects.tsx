// Import from your setup: what the user's other agent apps already have, found by the engines' adapters and by
// extensions that know an app that isn't an engine, such as Cursor (the core's projects.suggested): project folders (each made a space of its own, named after its folder; git repos start
// picked), MCP servers, skills folders and global instruction files, in one dialog with a line per kind, ticked, that unfolds to
// its rows, and one Import
// selected button (the core's setup.import applies it all at once). Add folder… adds other projects: the desktop app's
// picker (several at once), or a typed path in a browser. Folders in places macOS guards are only listed, never looked
// in, until imported. The core's answers are kept here, outside the app's state, as only this dialog and the setup
// screen read them.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import { agoWords } from '@kothar/core/shared'
import type { CarryOver, ChatInfo, ClientMessage, DetectedSetup, EngineInfo, SetupAttention, SetupImported, SetupLeft, SetupServer, SuggestedFolder } from '@kothar/core/shared'
import { Button, CHAT_NOUN, Chevron, Hint, MOTION, useReturnFocus } from './controls.tsx'
import { CARRYOVER_HINT, CarryOverSection, resetCarryover, useCarryOver } from './carryover.tsx'
import { ROW_HOVER } from './row-states.ts'
import { nameTaken } from './name-dialog.tsx'
import { engineName, folderName } from './state.ts'
import { forgetImported, useDetectedSetup, useImported, useSuggested } from './setup-store.ts'
import { onPairedDevice } from './paired-device.ts'
import { Text } from './text-row.tsx'

// The core's answers live in setup-store.ts, read at launch and by the setup screen without this dialog's code.
export { receiveImported, receiveSuggestions, resetSuggestions } from './setup-store.ts'
// New space's dialog loads with this file: they share nameTaken, and Import is one of its buttons.
export { NameDialog } from './name-dialog.tsx'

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
  const all = (on: boolean) => setPicked(new Set(on ? rows.map((r) => r.path) : []))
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
  return { rows, chosen, toggle, all, add, count, reset, added }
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
const CARRYOVER_LABEL = 'Bring what your old agent knows'
// Each group's one short line, over its rows.
const SKILLS_ABOUT = 'Linked, not copied. Kothar never changes the folder.'
const INSTRUCTIONS_ABOUT = 'Linked, not copied. Every space reads them fresh.'
const SERVERS_ABOUT = 'Copied and turned on. Keys stay readable only by you.'
const COMMANDS_ABOUT = 'Copied in as skills. Later edits to the originals don’t follow.'
// What Import leaves in each app (DetectedSetup.left), counted on one line, and why on hover.
const LEFT_WORDS: Record<SetupLeft['kind'], [string, string]> = {
  permissions: ['permission rule', 'permission rules'],
  hooks: ['hook', 'hooks'],
  agents: ['subagent definition', 'subagent definitions'],
}
export const LEFT_HINT = 'Kothar uses its own permissions, never runs another app’s hooks, and gives subagents their task from the chat.'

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

const kindOf = (server: SetupServer) =>
  server.transport === 'stdio' ? `runs ${(server.command ?? '').split('/').at(-1)}` : server.transport === 'sse' ? 'remote (SSE)' : 'remote'

/** Every row of a kind at once: whether all, some or none are ticked, and ticking or unticking them all. */
type All = { on: number; of: number; set: (on: boolean) => void }

type GroupProps = {
  label: string
  /** The kind on its one line: "2 MCP servers". */
  line: string
  /** What importing it does, over its rows. */
  about: string
  /** What the user should know before importing, said while the rows are folded away (on the rows themselves otherwise). */
  notes?: string[]
  all?: All
  open: boolean
  toggle: () => void
  children: ReactNode
}

/** One kind of thing to import: a line with a tick for all of it, that unfolds to its rows. */
function Group({ label, line, about, notes = [], all, open, toggle, children }: GroupProps) {
  const id = useId()
  return (
    <section className="flex flex-col gap-4" aria-label={label}>
      <div className={`flex items-center gap-10 ${all ? '' : 'pl-24'}`}>
        {all && (
          <input
            type="checkbox"
            checked={all.on > 0}
            ref={(box) => {
              if (box) box.indeterminate = all.on > 0 && all.on < all.of
            }}
            onChange={() => all.set(all.on < all.of)}
            aria-label={`All ${label}`}
          />
        )}
        <button
          type="button"
          className={`group flex min-h-28 min-w-0 flex-1 items-center gap-8 rounded px-4 text-left ${ROW_HOVER}`}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          data-open={open || undefined}
          onClick={toggle}
        >
          <Text kind="name" className="flex-1 font-semibold">
            {line}
          </Text>
          <Chevron />
        </button>
      </div>
      {!open && notes.length > 0 && (
        <ul className="flex flex-col gap-2 pl-28 text-xs text-amber" data-group-notes>
          {notes.map((note) => (
            <li key={note} className="wrap-break-word">
              {note}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div id={id} className="flex flex-col gap-4 pl-28">
          <p className="text-xs text-muted" data-group-about>
            {about}
          </p>
          {children}
        </div>
      )}
    </section>
  )
}

/** "2 MCP servers", or "1 of 2 MCP servers" once some are unticked. */
const counted = ({ on, of }: Pick<All, 'on' | 'of'>, one: string, many: string) => `${on > 0 && on < of ? `${on} of ` : ''}${of} ${of === 1 ? one : many}`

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
  const setAll = (keys: string[], on: boolean) => setUnpicked((was) => new Set(on ? [...was].filter((k) => !keys.includes(k)) : [...was, ...keys]))
  // The user's own commands start picked too, as in other apps' imports: each comes over as a skill whose note explains
  // its placeholders, so it works on every engine. The projects' own start unpicked, like their servers: they'd become
  // skills in every space from whatever repo is in the list, so the user opts in.
  const [commandsOff, setCommandsOff] = useState<Set<string>>(new Set())
  const [projectCommands, setProjectCommands] = useState(false)
  // A project's own servers too (DetectedSetup.projectServers): read on Import, so the user opts in.
  const [projectServers, setProjectServers] = useState(false)
  const toggleCommand = (name: string) =>
    setCommandsOff((was) => {
      const next = new Set(was)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  const setAllCommands = (on: boolean) => setCommandsOff(new Set(on ? [] : (setup?.commands ?? []).map((c) => c.name)))
  const commandOn = (name: string) => !commandsOff.has(name)
  const commands = (setup?.commands ?? []).filter((c) => commandOn(c.name))
  const servers = (setup?.servers ?? []).filter((s) => picked(serverKey(s)))
  const skills = (setup?.skills ?? []).filter((s) => picked(s.path))
  const instructions = (setup?.instructions ?? []).filter((s) => picked(s.path))
  const reset = () => {
    setUnpicked(new Set())
    setCommandsOff(new Set())
    setProjectCommands(false)
    setProjectServers(false)
  }
  return {
    toggle,
    picked,
    setAll,
    setAllCommands,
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
  /** The desktop app's picker, several folders at once; a browser types a path instead, and a paired device has neither. */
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
  // The kinds the user unfolded or folded; the rest start on one line.
  const [folds, setFolds] = useState<Record<string, boolean>>({})
  // A folder just added shows in its list, so the user sees it's there.
  const addFolders = (paths: string[], from?: string) => {
    projects.add(paths, from)
    if (paths.length) setFolds((was) => ({ ...was, Projects: true }))
  }
  // The folders an old agent named, once per answer read, join Projects, picked and labelled with the app.
  const carried = useRef<CarryOver | undefined>(undefined)
  useEffect(() => {
    const read = carry.result
    if (!read || read === carried.current) return
    carried.current = read
    if (read.projects.length) addFolders(read.projects, read.from ?? 'Your old agent')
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
      setFolds({})
    }
  }
  if (waiting === 'sent' && result) setWaiting(result)
  const summary = waiting && waiting !== 'sent' ? waiting : undefined
  const addTyped = (e: FormEvent) => {
    e.preventDefault()
    addFolders([typed])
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
      servers: picks.servers.map(({ engines: from, attention: _, shown: _shown, ...server }) => ({ ...server, app: server.app ?? engineLabel(from.slice(0, 1)) })),
      skills: picks.skills.map((s) => s.path),
      instructions: picks.instructions.map((s) => s.path),
      commands: picks.commands.map(({ engines: _, ...command }) => command),
      // Only when its box showed: a project's commands are read on a tick the user could see.
      projectCommands: picks.projectCommands && projects.count > 0 && commandsShown,
      projectServers: picks.projectServers && projects.count > 0,
      ...(carry.picked && { carryover: carry.picked }),
    })
  }
  // Into the top picked project: the core makes spaces in the list's order (folders added with Add folder… first, then
  // suggestions newest first) and lists only those it made, so an unticked or failed one is passed over.
  const finish = () => {
    const newest = summary?.spaces[0]
    close()
    if (newest) openChat?.(newest)
  }
  const looking = folders === undefined && !projects.rows.length
  const projectServers = projects.rows.length > 0 ? (setup?.projectServers ?? []) : []
  /** A group's fold, by its label. start: open until the user says otherwise. */
  const fold = (label: string, start = false) => {
    const open = folds[label] ?? start
    return { label, open, toggle: () => setFolds((was) => ({ ...was, [label]: !open })) }
  }
  const projectsAll = { on: projects.count, of: projects.rows.length, set: projects.all }
  const taken = projects.rows.filter((r) => projects.chosen.has(r.path) && nameTaken(chats, r.name))
  const serversAll = { on: picks.servers.length, of: setup?.servers.length ?? 0, set: (on: boolean) => picks.setAll((setup?.servers ?? []).map(serverKey), on) }
  const skillsIn = (folders: DetectedSetup['skills']) => folders.reduce((n, f) => n + f.count, 0)
  const skillsAll = { on: skillsIn(picks.skills), of: skillsIn(setup?.skills ?? []), set: (on: boolean) => picks.setAll((setup?.skills ?? []).map((f) => f.path), on) }
  const filesAll = { on: picks.instructions.length, of: setup?.instructions.length ?? 0, set: (on: boolean) => picks.setAll((setup?.instructions ?? []).map((f) => f.path), on) }
  const commandsAll = { on: picks.commands.length, of: setup?.commands.length ?? 0, set: picks.setAllCommands }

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
                {...MOTION.popup}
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
                  <div className="-mr-14 flex min-h-0 flex-col gap-8 scroll-inset scroll-inset-tight overflow-y-auto pr-14">
                    <Group
                      {...fold('Projects', !projects.rows.length)}
                      line={projects.rows.length ? `${counted(projectsAll, 'project', 'projects')}, each a ${CHAT_NOUN.one} of its own` : 'Projects'}
                      about={`Each folder becomes a ${CHAT_NOUN.one}. Suggested from recent work.`}
                      notes={taken.map((r) => `${r.name}: Name taken`)}
                      all={projects.rows.length ? projectsAll : undefined}
                    >
                      {looking ? (
                        <p className="text-sm text-muted">Looking at your setup…</p>
                      ) : !projects.rows.length ? (
                        <p className="text-sm text-muted">No recent projects found.{!onPairedDevice() && ' Add a folder instead.'}</p>
                      ) : (
                        <ProjectList rows={projects.rows} chosen={projects.chosen} toggle={projects.toggle} chats={chats} engines={engines} />
                      )}
                      {!pickFolders && !onPairedDevice() && (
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
                      <Group
                        {...fold('MCP servers')}
                        line={serversAll.of ? counted(serversAll, 'MCP server', 'MCP servers') : 'MCP servers in your projects'}
                        about={SERVERS_ABOUT}
                        notes={picks.servers.flatMap((server) => server.attention?.map((a) => `${server.name}: ${a.text}`) ?? [])}
                        all={serversAll.of ? serversAll : undefined}
                      >
                        <ul className="-ml-4 flex flex-col gap-1 pl-4" aria-label="MCP servers">
                          {setup?.servers.map((server) => (
                            <CheckRow
                              key={serverKey(server)}
                              label={server.name}
                              checked={picks.picked(serverKey(server))}
                              toggle={() => picks.toggle(serverKey(server))}
                              detail={server.shown}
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
                      <Group {...fold('Skills')} line={counted(skillsAll, 'skill', 'skills')} about={SKILLS_ABOUT} all={skillsAll}>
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
                      <Group
                        {...fold('Instructions')}
                        line={filesAll.of === 1 ? `Your ${setup.instructions[0]!.path.split('/').at(-1)}` : counted(filesAll, 'instruction file', 'instruction files')}
                        about={INSTRUCTIONS_ABOUT}
                        all={filesAll}
                      >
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
                      <Group
                        {...fold('Commands')}
                        line={commandsAll.of ? `${counted(commandsAll, 'command', 'commands')}, as skills` : 'Commands in your projects'}
                        about={COMMANDS_ABOUT}
                        all={commandsAll.of ? commandsAll : undefined}
                      >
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
                        <Group {...fold(CARRYOVER_LABEL, !!carry.result)} line={CARRYOVER_LABEL} about={CARRYOVER_HINT}>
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
                          onClick={() => void pickFolders('Add project folders').then((paths) => addFolders(paths))}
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
