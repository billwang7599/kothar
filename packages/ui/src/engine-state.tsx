import { createContext, useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMessage, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { Button, CopyButton, useEdgeFade } from './controls.tsx'
import { SIGN_IN_ON_COMPUTER, signsInElsewhere } from './sign-in-again.tsx'
import { engineName } from './state.ts'
import { Steady } from './steady.tsx'

// How long Check again waits for the core before it lets the user press it again.
const CHECK_TIMEOUT_MS = 15_000

export type EngineReadiness = 'missing' | 'signedOut' | 'off' | 'ready'

/** Where an engine stands: installed, signed in (as its active account) and turned on. */
export function readiness(engine: EngineInfo, accounts?: EngineAccounts): EngineReadiness {
  if (!engine.installed) return 'missing'
  const active = accounts?.accounts.find((a) => a.id === accounts.active)
  // With a local model server it can run without a sign-in.
  if (!(accounts?.local?.saved || (active?.signedIn ?? engine.signedIn))) return 'signedOut'
  return engine.enabled ? 'ready' : 'off'
}

/**
 * An engine that can't run a message: not installed, its active account isn't signed in, or it's off (in the chat itself
 * EngineNote takes the box's place then). elsewhere: it signs in only on the computer, and this is a paired device.
 */
type EngineBlock = { name: string; state: Exclude<EngineReadiness, 'ready'>; elsewhere?: true }

/** The engine with this id can't take a message now, and why; undefined when it can. */
export function engineBlockOf(engines: EngineInfo[], accounts: EngineAccounts[], id: string | undefined): EngineBlock | undefined {
  const engine = engines.find((e) => e.id === id)
  if (!engine) return undefined
  if (!engine.enabled) return { name: engineName(engine), state: engine.installed ? 'off' : 'missing' }
  const own = accounts.find((a) => a.engine === engine.id)
  const state = readiness(engine, own)
  if (state === 'ready') return undefined
  const elsewhere = state === 'signedOut' && signsInElsewhere(own, own?.accounts.find((a) => a.id === own.active))
  return { name: engineName(engine), state, ...(elsewhere && { elsewhere }) }
}

/** With no AI on: said wherever a message would be written, always beside a button that opens setup. */
export const CONNECT_AI = 'Connect an AI to start.'
/** That button. */
export const SET_UP = 'Set up'

/**
 * What to say while no engine can take a message, whichever space it's for; undefined while one can, or while the core
 * hasn't said which there are. One that's on but isn't installed or signed in is named: its user has started already.
 */
export function needsAi(engines: EngineInfo[], accounts: EngineAccounts[]): string | undefined {
  const stateOf = (engine: EngineInfo) => readiness(engine, accounts.find((a) => a.engine === engine.id))
  if (!engines.length || engines.some((e) => stateOf(e) === 'ready')) return undefined
  const on = engines.find((e) => e.enabled)
  return on ? `${engineName(on)} isn’t ${stateOf(on) === 'missing' ? 'installed' : 'signed in'}.` : CONNECT_AI
}

/** needsAi's words, and what opens Pick your AI, for Home and a chat's note without passing them down. */
export const NeedsAiContext = createContext<{ words?: string; setUp: () => void }>({ setUp: () => {} })

// The app's engines, for the message box to ask about its chat's engine without the chat passing them down.
export const EngineBlockContext = createContext<(engine: string | undefined) => EngineBlock | undefined>(() => undefined)

/**
 * What the message box's model picker says beyond its models: the installed engines that are off, by name, and whether a
 * reply is running (it can't switch then). From the app too, as above.
 */
export const ModelPickerContext = createContext<{ off: string[]; replying: boolean }>({ off: [], replying: false })

/** What the message box says while its engine can't run: the placeholder, Send's hint, and the toast on Enter. */
export function blockedWords({ name, state, elsewhere }: EngineBlock) {
  const signIn = elsewhere ? SIGN_IN_ON_COMPUTER : 'Sign in above'
  return state === 'missing'
    ? { placeholder: `Install ${name} to send`, hint: `${name} isn't installed · Install it from the banner above`, toast: `${name} isn't installed. Install it above; your message is kept.` }
    : { placeholder: `Sign in to ${name} to send`, hint: `${name} isn't signed in · ${signIn}`, toast: `${name} isn't signed in. ${signIn}; your message is kept.` }
}

/** The words and colour for each state, the same in Settings → Engines and on the setup screen. */
export const ENGINE_STATUS: Record<EngineReadiness, { text: string; tone: string }> = {
  missing: { text: 'Not installed', tone: 'text-amber' },
  signedOut: { text: 'Not signed in', tone: 'text-amber' },
  off: { text: 'Installed · off', tone: 'text-muted' },
  ready: { text: 'Ready', tone: 'text-green' },
}

export function EngineStatus({ state, detail }: { state: EngineReadiness; detail?: string }) {
  const { text, tone } = ENGINE_STATUS[state]
  return (
    <span className={`text-sm ${tone}`}>
      {text}
      {detail && <span className="text-muted"> · {detail}</span>}
    </span>
  )
}

/** The adapter's install command, to copy into a terminal. */
export const InstallCommand = ({ engine }: { engine: EngineInfo }) =>
  engine.install ? <CommandLine command={engine.install} does={`installs ${engineName(engine)}`} /> : null

/**
 * A command to copy into a terminal; does: what it does, for a screen reader ("installs Codex"). One line, as a terminal
 * takes it: never broken inside a word (a URL split over three lines reads as three things). Wider than its box, it
 * scrolls sideways and fades at the edge where there's more; Copy always copies it whole.
 */
export function CommandLine({ command, does }: { command: string; does: string }) {
  const [fade, overflows] = useEdgeFade<HTMLElement>()
  return (
    <div className="flex min-w-0 items-start gap-6 rounded border bg-panel py-2 pr-2 pl-8" data-install-command>
      <code
        ref={fade}
        className="edge-fade min-w-0 flex-1 overflow-x-auto py-2 font-mono text-sm leading-[20px] whitespace-pre [scrollbar-width:none]"
        tabIndex={overflows ? 0 : undefined}
        aria-label={overflows ? `The command that ${does}: ${command}` : undefined}
      >
        {command}
      </code>
      <CopyButton text={command} label={`Copy the command that ${does}`} className="opacity-100!" />
    </div>
  )
}

/** Asks the core to detect every engine again; busy until the engines come back, or a while passes. */
export function useCheckAgain(engines: EngineInfo[], send: (m: ClientMessage) => void) {
  const [checking, setChecking] = useState(false)
  const [checkedEngines, setCheckedEngines] = useState(engines)
  if (engines !== checkedEngines) {
    setCheckedEngines(engines)
    setChecking(false)
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const checkAgain = useCallback(() => {
    setChecking(true)
    send({ type: 'engines.detect' })
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setChecking(false), CHECK_TIMEOUT_MS)
  }, [send])
  return { checking, checkAgain }
}

type CheckAgainProps = { check: ReturnType<typeof useCheckAgain>; connected: boolean; primary?: boolean; quiet?: boolean }

export function CheckAgainButton({ check, connected, primary = false, quiet = false }: CheckAgainProps) {
  return (
    <Button size="small" variant={primary ? 'primary' : quiet ? 'ghost' : 'default'} disabled={!connected || check.checking} onClick={check.checkAgain}>
      <Steady room={['Checking…', 'Check again']}>{check.checking ? 'Checking…' : 'Check again'}</Steady>
    </Button>
  )
}
