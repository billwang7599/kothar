// Whether this window has played the intro, and the setup step it was on: read at launch by setup-gate.ts, before the
// setup screen's own code (setup-screen.tsx, which loads late) is in.
import type { SetupStep } from './setup-screen.tsx'

// The intro plays once each time the app opens. Remembered for the window's session, so a reload or a hot reload in
// the same window doesn't play it again; a new window (or the app opening again) does.
const PLAYED_KEY = 'kothar.intro.played'
export const introPlayed = () => sessionStorage.getItem(PLAYED_KEY) === 'true'
export const markIntroPlayed = () => sessionStorage.setItem(PLAYED_KEY, 'true')
// The step setup was on, remembered for the window's session like the intro, so a reload partway through setup comes
// back to that step (setup-gate.ts), not the one before it. Cleared once setup closes, done or skipped.
const STEP_KEY = 'kothar.setup.step'
export const savedSetupStep = (): SetupStep | undefined => {
  const saved = sessionStorage.getItem(STEP_KEY)
  return saved === 'ai' || saved === 'start' ? saved : undefined
}
export const saveSetupStep = (step: SetupStep | undefined) =>
  step && step !== 'intro' ? sessionStorage.setItem(STEP_KEY, step) : sessionStorage.removeItem(STEP_KEY)
