// Whether the setup screen opens as the window does, and on which step. The intro plays once per launch (per window
// session, setup-session.ts introPlayed), and setup opens whenever the main folder isn't set up for the workspace
// (opensWorkspace), whatever this window has played: a reload in the middle of setup comes back to setup, not Home. A
// returning user whose engine is signed out opens into the workspace, where the engine's banner signs it in.
import { useState } from 'react'
import type { ChatInfo, EngineAccounts, EngineInfo, FirstRunState } from '@kothar/core/shared'
import { opensWorkspace } from './setup-parts.tsx'
import { introPlayed, savedSetupStep } from './setup-session.ts'

/** What the main folder says, from the core's first snapshot on. loaded: that snapshot has come. */
export type SetupKnown = {
  loaded: boolean
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  chats: ChatInfo[]
  setup: FirstRunState | undefined
}

/**
 * The setup screen's open state. A window whose intro is due opens on the intro from its first frame, and the intro
 * decides between setup and the app (SetupScreen). A window that has played it already (a reload) opens on Pick your
 * AI (or the step it was on, savedSetupStep) once the core has said setup isn't done; it asks only once, so closing setup keeps it closed until the next
 * launch or reload. start is where a freshly mounted screen begins.
 */
export function useSetupGate(known: SetupKnown) {
  const [introDue] = useState(() => !introPlayed())
  // A reload partway through setup comes back to the step it was on (Where to start, say), not Pick your AI.
  const [resume] = useState(() => (introDue ? undefined : savedSetupStep()))
  const [open, setOpen] = useState(introDue)
  // Whether this window has had the main folder's answer yet: decided at once when the intro does the deciding.
  const [checked, setChecked] = useState(introDue)
  // The same moment the intro decides at: the core has answered and listed its engines.
  if (!checked && known.loaded && known.engines.length > 0) {
    setChecked(true)
    if (!opensWorkspace(known.engines, known.chats, known.setup)) setOpen(true)
  }
  return { open, setOpen, start: introDue ? ('intro' as const) : (resume ?? ('ai' as const)) }
}
