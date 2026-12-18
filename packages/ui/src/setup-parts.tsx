// What first run knows and shows, shared by the setup screen (setup-screen.tsx), the one first-run surface, and
// Settings: whether setup is done, and an engine as a card on Pick your AI. Engine status comes from the adapters' own
// detection (EngineInfo), never from engine names.
import type { ChatInfo, DetectedSetup, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { Button } from './controls.tsx'
import { EngineStatus, InstallCommand, readiness, type EngineReadiness } from './engine-state.tsx'
import { engineName } from './state.ts'

// Setup was gone through to the end (it makes no space), remembered in localStorage like the window's other
// preferences. Before 0.5.1 the old Get started checklist kept two keys instead: closing it, and its Just chat in Home.
// Either means the same now, so it's carried over once and the old keys go.
const DONE_KEY = 'kothar.setup.done'
const OLD_KEYS = ['kothar.getStarted.dismissed', 'kothar.getStarted.home']

function retireOldKeys() {
  if (OLD_KEYS.some((key) => localStorage.getItem(key) === 'true')) localStorage.setItem(DONE_KEY, 'true')
  for (const key of OLD_KEYS) localStorage.removeItem(key)
}

/** Setup was gone through to the end before, on this Mac. */
export const setupFinished = () => {
  retireOldKeys()
  return localStorage.getItem(DONE_KEY) === 'true'
}
export const finishSetup = () => localStorage.setItem(DONE_KEY, 'true')

// What the user did with community extensions in setup: turned them on ('on'), or installed a suggestion ('installed',
// which stays). Either means Home's first welcome doesn't suggest them again; turning them off again in setup, with
// nothing installed, forgets it, so Home still does. Kept in localStorage like setup's own done.
const EXTENSIONS_KEY = 'kothar.setup.extensions'

/** Community extensions were dealt with in setup: Home's first welcome leaves its suggestions out. */
export const extensionsSetUp = () => {
  const value = localStorage.getItem(EXTENSIONS_KEY)
  return value === 'on' || value === 'installed'
}
export function noteSetupExtensions(what: 'on' | 'off' | 'installed') {
  const was = localStorage.getItem(EXTENSIONS_KEY)
  if (what === 'installed') localStorage.setItem(EXTENSIONS_KEY, 'installed')
  else if (what === 'on' && was !== 'installed') localStorage.setItem(EXTENSIONS_KEY, 'on')
  else if (what === 'off' && was === 'on') localStorage.removeItem(EXTENSIONS_KEY)
}

/** A top-level chat the user made: not Home or another extension's chat, and not a subagent. */
export const hasSpace = (chats: Pick<ChatInfo, 'parentId' | 'extension'>[]) =>
  chats.some((c) => !c.parentId && !c.extension)

/** Some engine is installed, signed in and on. */
export const engineReady = (engines: EngineInfo[], accounts: EngineAccounts[]) =>
  engines.some((e) => readiness(e, accounts.find((a) => a.engine === e.id)) === 'ready')

/** Set up: an engine is ready, and there's a space of the user's own or setup was gone through to the end before. */
export const setUpDone = (engines: EngineInfo[], accounts: EngineAccounts[], chats: ChatInfo[]) =>
  engineReady(engines, accounts) && (hasSpace(chats) || setupFinished())

export type EngineCardProps = {
  engine: EngineInfo
  state: EngineReadiness
  canSignIn: boolean
  connected: boolean
  /** Its action is the next thing to do. */
  primary: boolean
  signIn: () => void
  turnOn: () => void
}

/** One engine as a card: its name, where it stands, and the one thing to do next. A ready one has a green edge. */
export function EngineCard({ engine, state, canSignIn, connected, primary, signIn, turnOn }: EngineCardProps) {
  const name = engineName(engine)
  // Without an install command (an ACP agent), what detection said, such as "x not found".
  const install = state === 'missing' && !!engine.install
  const note = state === 'missing' && !install ? engine.detail : state === 'signedOut' && !canSignIn ? engine.detail : undefined
  const ready = state === 'ready'
  return (
    <li
      className={`flex min-w-0 flex-col gap-8 rounded-lg border bg-bg p-12 transition-colors ${ready ? 'border-green' : ''}`}
      aria-label={name}
      data-ready={ready || undefined}
      data-hairline="outline"
    >
      <div className="flex min-w-0 items-start gap-8">
        <span className="min-w-0 flex-1 font-semibold wrap-break-word">{name}</span>
        {ready && (
          <span aria-hidden="true" className="grid size-20 shrink-0 place-items-center rounded-full bg-green text-xs text-on-accent">
            ✓
          </span>
        )}
      </div>
      <EngineStatus state={state} />
      {state === 'signedOut' && canSignIn && (
        <Button size="small" className="w-fit" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={signIn}>
          Sign in…
        </Button>
      )}
      {state === 'off' && (
        <Button size="small" className="w-fit" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={turnOn}>
          Turn on
        </Button>
      )}
      {install && <InstallCommand engine={engine} />}
      {note && <span className="text-sm text-muted wrap-break-word">{note}</span>}
    </li>
  )
}

/** What setup says it found: "Found 3 projects, 2 MCP servers and your CLAUDE.md." */
export function foundText(projects: number, setup: DetectedSetup | undefined) {
  const count = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : [])
  const files = (setup?.instructions ?? []).map((f) => f.path.split('/').at(-1)!)
  const parts = [
    ...count(projects, 'project', 'projects'),
    ...count(setup?.servers.length ?? 0, 'MCP server', 'MCP servers'),
    ...count(setup?.skills.reduce((n, s) => n + s.count, 0) ?? 0, 'skill', 'skills'),
    ...(files.length === 1 ? [`your ${files[0]}`] : count(files.length, 'instruction file', 'instruction files')),
  ]
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '')
  return `Found ${list} from your other agent apps.`
}
