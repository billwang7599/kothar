// What first run knows and shows, shared by the setup screen (setup-screen.tsx), the one first-run surface, and
// Settings: whether setup is done, and an engine as a card on Pick your AI. Engine status comes from the adapters' own
// detection (EngineInfo), never from engine names.
import { Fragment } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { FIRST_SPACE_ID, type ChatInfo, type ClientMessage, type DetectedSetup, type EngineAccounts, type EngineInfo, type FirstRunState } from '@kothar/core/shared'
import { Button, CARD, MOTION, SPRING } from './controls.tsx'
import { ENGINE_STATUS, EngineStatus, InstallCommand, readiness } from './engine-state.tsx'
import { engineName } from './state.ts'
import { onPairedDevice } from './paired-device.ts'
import { MUTED_WRAP, STACK_FILL } from './shared-classes.ts'
import { SIGN_IN_ON_COMPUTER, SignInAgain, signsInElsewhere, signsInHere } from './sign-in-again.tsx'
import { Steady } from './steady.tsx'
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
  /** The only one that can run, so it's ticked already and Continue turns it on. */
  picked?: boolean
  /** Not installed: how to install it shows. toggle: Set up, or Close. */
  open?: boolean
  toggle?: () => void
  send: (m: ClientMessage) => void
  /** Opens its accounts in Settings, for an engine that takes only a key, or asks which provider first. */
  openAccounts: () => void
  /** Opens the engine's row in Settings → Engines: where an ACP agent's command is fixed when it isn't found. */
  openEngine?: () => void
}

/** Installed and signed in, only not on yet: nothing is left to do but pick it (Settings says "Installed · off"). */
export const READY_TO_USE = 'Ready to use'

/** What a Not installed card with no install command says to do, so it's never a dead end. */
export const INSTALL_WORDS = {
  agent: 'Fix its command in Settings, then Check again.',
  other: 'Install it, then Check again.',
} as const

/**
 * One engine as a card across the step: its name, where it stands, a line on whose AI it is, and at its end the one thing
 * to do next. A ready one, or the one picked for the user, has a green edge and a tick. Set up opens the card on how to
 * install it. Sign in… runs the sign-in on the card, as the chat's banner does, and turns the engine on, so once it's
 * through the card reads Ready.
 */
export function EngineCard({ engine, accounts, connected, primary, picked = false, open = false, toggle, send, openAccounts, openEngine }: EngineCardProps) {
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
  const fixAgent = missing && !install && !!engine.acp && !!openEngine
  const lines = [
    engine.about,
    ((missing && !install) || (signedOut && (!accounts || accounts.keysOnly))) && engine.detail,
    missing && !install && (fixAgent ? INSTALL_WORDS.agent : INSTALL_WORDS.other),
    elsewhere && SIGN_IN_ON_COMPUTER,
  ].filter(Boolean)
  const ready = state === 'ready' || picked
  const howId = `set-up-${engine.id}`
  return (
    <li
      className={`flex min-w-0 flex-col p-12 transition-colors ${CARD} ${ready ? 'border-green' : ''}`}
      aria-label={name}
      data-ready={ready || undefined}
      data-hairline="outline"
    >
      {/* At least as tall as its button, which gives way to ✓ where it stood: no card moves under the click. */}
      <div className="flex min-h-[var(--touch-small,24px)] flex-wrap items-center gap-8">
        <div className={STACK_FILL}>
          <TextRow>
            <Text kind="name" className="font-semibold">
              {name}
            </Text>
            {/* Not installed is where everyone starts, so nothing is amber until an AI they have needs them. */}
            {missing || state === 'off' ? (
              <span className="text-sm text-muted">{missing ? ENGINE_STATUS.missing.text : READY_TO_USE}</span>
            ) : (
              <EngineStatus state={state} />
            )}
          </TextRow>
          {lines.map((line) => (
            <span key={line as string} className={MUTED_WRAP}>
              {line}
            </span>
          ))}
        </div>
        {install && (
          <Button size="small" aria-expanded={open} aria-controls={open ? howId : undefined} onClick={toggle}>
            <Steady room={['Set up', 'Close']}>{open ? 'Close' : 'Set up'}</Steady>
          </Button>
        )}
        {fixAgent && (
          <Button size="small" disabled={!connected} onClick={openEngine}>
            Edit agent…
          </Button>
        )}
        {state === 'off' && !picked && (
          <Button size="small" variant={variant} disabled={!connected} onClick={turnOn}>
            Turn on
          </Button>
        )}
        {ready && (
          <span aria-hidden="true" className="grid size-20 shrink-0 place-items-center rounded-full bg-green text-xs text-on-accent">
            ✓
          </span>
        )}
        {signedOut &&
          accounts &&
          !elsewhere &&
          (signsInHere(accounts, active) ? (
            // The button at the card's end; the sign-in's steps, once it runs, on a line of their own.
            <div className={accounts.login ? 'min-w-0 basis-full' : ''}>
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
      </div>
      <AnimatePresence initial={false}>
        {install && open && (
          <m.div id={howId} {...MOTION.collapse} transition={SPRING.base}>
            <InstallSteps engine={engine} keys={!!accounts?.apiKeys} />
          </m.div>
        )}
      </AnimatePresence>
    </li>
  )
}

/** How to install an engine, for someone who may never have opened a terminal. keys: it takes an API key too. */
function InstallSteps({ engine, keys }: { engine: EngineInfo; keys: boolean }) {
  const { needs } = engine
  const steps = [
    needs && (
      <span key="needs">
        Install{' '}
        <a className="text-accent underline" href={needs.url} target="_blank" rel="noreferrer">
          {needs.name}
        </a>
        , if you don’t have it.
      </span>
    ),
    onPairedDevice() ? 'On your computer, open the Terminal app.' : 'Open the Terminal app.',
    <Fragment key="command">
      <span>Paste this and press Return.</span>
      <InstallCommand engine={engine} />
    </Fragment>,
    'Come back here. Kothar checks by itself.',
  ].filter(Boolean)
  return (
    <div className="flex flex-col gap-8 pt-12 text-sm" data-install-how>
      <ol className="flex flex-col gap-8">
        {steps.map((step, i) => (
          <li key={i} className="flex min-w-0 gap-8">
            <span aria-hidden="true" className="text-faint tabular-nums">
              {i + 1}.
            </span>
            <div className={STACK_FILL}>{step}</div>
          </li>
        ))}
      </ol>
      {keys && <p className={MUTED_WRAP}>Have an API key instead? Once it’s installed, add it in Settings → Engines.</p>}
    </div>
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
