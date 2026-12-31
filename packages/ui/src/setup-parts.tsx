// What first run knows and shows, shared by the setup screen (setup-screen.tsx), the one first-run surface, and
// Settings: whether setup is done, and an engine as a card on Pick your AI. Engine status comes from the adapters' own
// detection (EngineInfo), never from engine names.
import { FIRST_SPACE_ID, type ChatInfo, type ClientMessage, type DetectedSetup, type EngineAccounts, type EngineInfo, type FirstRunState } from '@kothar/core/shared'
import { Button, CARD } from './controls.tsx'
import { EngineStatus, InstallCommand, readiness } from './engine-state.tsx'
import { engineName } from './state.ts'
import { MUTED_WRAP } from './shared-classes.ts'
import { SIGN_IN_ON_COMPUTER, SignInAgain, signsInElsewhere, signsInHere } from './sign-in-again.tsx'
import { Text, TextRow } from './text-row.tsx'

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

/** A top-level chat the user made: not the one every install starts with, an extension's chat or a subagent. */
const hasSpace = (chats: Pick<ChatInfo, 'id' | 'parentId' | 'extension'>[]) =>
  chats.some((c) => c.id !== FIRST_SPACE_ID && !c.parentId && !c.extension)

/** Some engine is installed, signed in and on. */
export const engineReady = (engines: EngineInfo[], accounts: EngineAccounts[]) =>
  engines.some((e) => readiness(e, accounts.find((a) => a.engine === e.id)) === 'ready')

/** Set up: an engine is ready, and there's a space of the user's own or setup was gone through to the end before. */
export const setUpDone = (engines: EngineInfo[], accounts: EngineAccounts[], chats: ChatInfo[], setup: FirstRunState | undefined) =>
  engineReady(engines, accounts) && returning(chats, setup)

/** Been here before: there's a space of the user's own, or setup was gone through to the end. */
export const returning = (chats: Pick<ChatInfo, 'id' | 'parentId' | 'extension'>[], setup: FirstRunState | undefined) =>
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
  /** Its accounts, so a signed-out login signs in right on the card. */
  accounts?: EngineAccounts
  connected: boolean
  /** Its action is the next thing to do. */
  primary: boolean
  send: (m: ClientMessage) => void
  /** Opens its accounts in Settings, for an engine that takes only a key, or asks which provider first. */
  openAccounts: () => void
  /** Opens the engine's row in Settings → Engines: where an ACP agent's command is fixed when it isn't found. */
  openEngine?: () => void
}

/** What a Not installed card says to do, so it's never a dead end. */
export const INSTALL_WORDS = {
  command: 'Run this in a terminal, then Check again.',
  agent: 'Fix its command in Settings, then Check again.',
  other: 'Install it, then Check again.',
} as const

/**
 * One engine as a card across the step: its name, where it stands, and the one thing to do next. A ready one has a green
 * edge. Sign in… runs the sign-in on the card, as the chat's banner does, and turns the engine on, so once it's through
 * the card reads Ready.
 */
export function EngineCard({ engine, accounts, connected, primary, send, openAccounts, openEngine }: EngineCardProps) {
  const name = engineName(engine)
  const state = readiness(engine, accounts)
  const missing = state === 'missing'
  const signedOut = state === 'signedOut'
  const active = accounts?.accounts.find((a) => a.id === accounts.active)
  // It signs in only on the computer, and this is a paired device: words in place of the button.
  const elsewhere = signedOut && signsInElsewhere(accounts, active)
  const turnOn = () => send({ type: 'engine.setEnabled', engine: engine.id, enabled: true })
  const variant = primary ? 'primary' : 'default'
  const install = missing && !!engine.install
  // Without an install command (an ACP agent), what detection said, such as "x not found", and the way to fix it.
  const note = (missing && !install) || (signedOut && (!accounts || accounts.keysOnly)) ? engine.detail : undefined
  const fixAgent = missing && !install && !!engine.acp && !!openEngine
  const ready = state === 'ready'
  return (
    <li
      className={`flex min-w-0 flex-col gap-8 p-12 transition-colors ${CARD} ${ready ? 'border-green' : ''}`}
      aria-label={name}
      data-ready={ready || undefined}
      data-hairline="outline"
    >
      <TextRow
        // As tall as Turn on, which gives way to ✓ where it stood: no card or heading moves under the click.
        className="min-h-[var(--touch-small,24px)]"
        after={
          <>
            <EngineStatus state={state} />
            {state === 'off' && (
              <Button size="small" variant={variant} disabled={!connected} onClick={turnOn}>
                Turn on
              </Button>
            )}
            {ready && (
              <span aria-hidden="true" className="grid size-20 shrink-0 place-items-center rounded-full bg-green text-xs text-on-accent">
                ✓
              </span>
            )}
          </>
        }
      >
        <Text kind="name" className="font-semibold">
          {name}
        </Text>
      </TextRow>
      {elsewhere && <span className={MUTED_WRAP}>{SIGN_IN_ON_COMPUTER}</span>}
      {note && <span className={MUTED_WRAP}>{note}</span>}
      {signedOut &&
        accounts &&
        !elsewhere &&
        (signsInHere(accounts, active) ? (
          // As tall as the box for a code, so the card keeps its height as the sign-in starts.
          <div className="flex min-h-28 min-w-0 items-center">
            <SignInAgain
              accounts={accounts}
              account={active}
              connected={connected}
              variant={variant}
              label="Sign in…"
              send={(m) => {
                if (m.type === 'account.signInAgain' && !engine.enabled) turnOn()
                send(m)
              }}
            />
          </div>
        ) : (
          <Button
            size="small"
            className="w-fit"
            variant={variant}
            disabled={!connected}
            onClick={() => {
              // Settings lists the accounts of engines that are on.
              if (!engine.enabled) turnOn()
              openAccounts()
            }}
          >
            {accounts.keysOnly ? 'Add an API key…' : 'Add account…'}
          </Button>
        ))}
      {install && engine.needs && (
        <span className="text-sm text-pretty" data-install-needs>
          {engine.needs}
        </span>
      )}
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
