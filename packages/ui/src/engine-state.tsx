import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClientMessage, EngineAccounts, EngineInfo } from '@kothar/core/shared'
import { Button, CopyButton, useEdgeFade } from './controls.tsx'
import { engineName } from './state.ts'

// How long Check again waits for the core before it lets the user press it again.
const CHECK_TIMEOUT_MS = 15_000

export type EngineReadiness = 'missing' | 'signedOut' | 'off' | 'ready'

/** Where an engine stands: installed, signed in (as its active account) and turned on. */
export function readiness(engine: EngineInfo, accounts?: EngineAccounts): EngineReadiness {
  if (!engine.installed) return 'missing'
  const active = accounts?.accounts.find((a) => a.id === accounts.active)
  if (!(active?.signedIn ?? engine.signedIn)) return 'signedOut'
  return engine.enabled ? 'ready' : 'off'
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

/**
 * The adapter's install command, to copy into a terminal. Always shown whole: in a narrow card it wraps between its
 * words (each word kept in one piece, so "opencode-ai" never splits at its hyphen); only a word wider than the whole
 * line breaks inside. Copy copies the command as one line.
 */
export function InstallCommand({ engine }: { engine: EngineInfo }) {
  const [fade, overflows] = useEdgeFade<HTMLElement>()
  if (!engine.install) return null
  // One line, as a terminal takes it: never broken inside a word (a URL split over three lines reads as three things).
  // Wider than the card, it scrolls sideways and fades at the edge where there's more; Copy always copies it whole.
  return (
    <div className="flex min-w-0 items-start gap-6 rounded border bg-panel py-2 pr-2 pl-8" data-install-command>
      <code
        ref={fade}
        className="edge-fade min-w-0 flex-1 overflow-x-auto py-2 font-mono text-sm leading-[20px] whitespace-pre [scrollbar-width:none]"
        tabIndex={overflows ? 0 : undefined}
        aria-label={overflows ? `The command that installs ${engineName(engine)}: ${engine.install}` : undefined}
      >
        {engine.install}
      </code>
      <CopyButton text={engine.install} label={`Copy the command that installs ${engineName(engine)}`} className="opacity-100!" />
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
      {check.checking ? 'Checking…' : 'Check again'}
    </Button>
  )
}
