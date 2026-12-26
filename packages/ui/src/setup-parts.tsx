// What first run knows and shows, shared by the setup screen (setup-screen.tsx), the one first-run surface, and
// Settings: whether setup is done, and an engine as a card on Pick your AI. Engine status comes from the adapters' own
// detection (EngineInfo), never from engine names.
import type { ChatInfo, DetectedSetup, EngineAccounts, EngineInfo, FirstRunState } from '@kothar/core/shared'
import { Button, CARD } from './controls.tsx'
import { EngineStatus, InstallCommand, readiness, type EngineReadiness } from './engine-state.tsx'
import { engineName } from './state.ts'
import { MUTED_WRAP } from './shared-classes.ts'
import { SIGN_IN_ON_COMPUTER } from './sign-in-again.tsx'

// Setup's own state lives in the main folder's settings.json (WorkFolder.setup, changed with setup.note), never in the
// window's storage: an empty main folder is never set up, whichever browser opens it. Keys this window kept before
// 0.6.0 (setup done, and the old Get started checklist's) are dropped, not carried over, since they can't tell which
// main folder they were for; a user with a space of their own stays set up by that.
const RETIRED_KEYS = ['kothar.setup.done', 'kothar.setup.extensions', 'kothar.getStarted.dismissed', 'kothar.getStarted.home']

/** Drops the setup keys an earlier version kept in this window's storage. */
export function retireSetupKeys() {
  try {
    for (const key of RETIRED_KEYS) localStorage.removeItem(key)
  } catch {
    // Nothing kept here.
  }
}

/** Setup was gone through to the end in this main folder. */
export const setupFinished = (setup: FirstRunState | undefined) => setup?.done === true

/** Community extensions were dealt with in setup (turned on, or one installed): Home's first welcome leaves its suggestions out. */
export const extensionsSetUp = (setup: FirstRunState | undefined) => !!setup?.extensions

/** A top-level chat the user made: not Home or another extension's chat, and not a subagent. */
const hasSpace = (chats: Pick<ChatInfo, 'parentId' | 'extension'>[]) =>
  chats.some((c) => !c.parentId && !c.extension)

/** Some engine is installed, signed in and on. */
export const engineReady = (engines: EngineInfo[], accounts: EngineAccounts[]) =>
  engines.some((e) => readiness(e, accounts.find((a) => a.engine === e.id)) === 'ready')

/** Set up: an engine is ready, and there's a space of the user's own or setup was gone through to the end before. */
export const setUpDone = (engines: EngineInfo[], accounts: EngineAccounts[], chats: ChatInfo[], setup: FirstRunState | undefined) =>
  engineReady(engines, accounts) && returning(chats, setup)

/** Been here before: there's a space of the user's own, or setup was gone through to the end. */
export const returning = (chats: Pick<ChatInfo, 'parentId' | 'extension'>[], setup: FirstRunState | undefined) =>
  hasSpace(chats) || setupFinished(setup)

/**
 * The window opens into the workspace, not setup: someone who's been here before, with an engine turned on, even one
 * that's signed out or not installed. The banner over the chat signs it in or shows its install command (TopBanners),
 * so their spaces aren't hidden behind setup. A new user, or one with every engine off, still gets setup.
 */
export const opensWorkspace = (engines: EngineInfo[], chats: ChatInfo[], setup: FirstRunState | undefined) =>
  returning(chats, setup) && engines.some((e) => e.enabled)

type EngineCardProps = {
  engine: EngineInfo
  state: EngineReadiness
  canSignIn: boolean
  /** It signs in only on the computer, and this is a paired device: words in place of the button. */
  signInElsewhere?: boolean
  connected: boolean
  /** Its action is the next thing to do. */
  primary: boolean
  signIn: () => void
  turnOn: () => void
  /** Opens the engine's row in Settings → Engines: where an ACP agent's command is fixed when it isn't found. */
  openEngine?: () => void
}

/** What a Not installed card says to do, so it's never a dead end. */
export const INSTALL_WORDS = {
  command: 'Run this in a terminal, then Check again.',
  agent: 'Fix its command in Settings, then Check again.',
  other: 'Install it, then Check again.',
} as const

/** One engine as a card: its name, where it stands, and the one thing to do next. A ready one has a green edge. */
export function EngineCard({ engine, state, canSignIn, signInElsewhere = false, connected, primary, signIn, turnOn, openEngine }: EngineCardProps) {
  const name = engineName(engine)
  const missing = state === 'missing'
  const install = missing && !!engine.install
  // Without an install command (an ACP agent), what detection said, such as "x not found", and the way to fix it.
  const note = missing && !install ? engine.detail : state === 'signedOut' && !canSignIn ? engine.detail : undefined
  const fixAgent = missing && !install && !!engine.acp && !!openEngine
  const ready = state === 'ready'
  return (
    <li
      className={`flex min-w-0 flex-col gap-8 p-12 transition-colors ${CARD} ${ready ? 'border-green' : ''}`}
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
      {state === 'signedOut' && signInElsewhere && <span className={MUTED_WRAP}>{SIGN_IN_ON_COMPUTER}</span>}
      {state === 'signedOut' && canSignIn && !signInElsewhere && (
        <Button size="small" className="w-fit" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={signIn}>
          Sign in…
        </Button>
      )}
      {state === 'off' && (
        <Button size="small" className="w-fit" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={turnOn}>
          Turn on
        </Button>
      )}
      {note && <span className={MUTED_WRAP}>{note}</span>}
      {missing && (
        <span className="text-sm text-muted text-pretty" data-install-how>
          {install ? INSTALL_WORDS.command : fixAgent ? INSTALL_WORDS.agent : INSTALL_WORDS.other}
        </span>
      )}
      {install && <InstallCommand engine={engine} />}
      {fixAgent && (
        <Button size="small" className="w-fit" disabled={!connected} onClick={openEngine}>
          Edit agent…
        </Button>
      )}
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
