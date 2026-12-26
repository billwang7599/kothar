// Debug mode (Settings → General → Advanced, settings.json debugMode): background errors that retry on their own, such
// as Memory's summaries pausing over a reply that wasn't JSON, show only while it's on. With it off they're written
// to the core's log and the work retries quietly. An error that needs the user (a sign-in, a usage limit, an engine
// that's off, no work folder) always shows, retrying or not, since waiting won't fix it.
import { errorKindOf } from './adapters/error-kind.ts'

// Kothar's own errors that only the user can fix (one-shot-calls.ts, engine-status.ts checkEnabled), and the Settings page that fixes
// each, as a kothar:settings link: the summaries model (Engines › Models › Summaries), the engines, the work folder.
const FIXED_IN: [RegExp, string][] = [
  [/no engine that(?: is|'s) on/i, 'kothar:settings/models#setting-models-summaries'],
  [/is off\. turn it on/i, 'kothar:settings/engines'],
  [/choose a work folder/i, 'kothar:settings/general'],
]

/** The Settings page where the user fixes what the error says, as a kothar:settings link, if it's one only they can. */
export const settingsFor = (text: string) => FIXED_IN.find(([said]) => said.test(text))?.[1]

/** Whether the error reads as one only the user can fix: a sign-in, a usage limit, an engine or work folder to set. */
export const needsUser = (text: string) => {
  const kind = errorKindOf(text)
  return kind === 'auth' || kind === 'rate_limit' || settingsFor(text) !== undefined
}

export type DebugNoticeDeps = {
  /** Settings → Debug mode, read at each error so a change applies to the next one. */
  debug: () => boolean
  /** Shows the error to the user, whole (an error toast), with the Settings page that fixes it, if there's one. */
  show: (message: string, settings?: string) => void
  /** Where a hidden one goes instead. */
  log?: (message: string) => void
}

/**
 * The one place a background error that retries on its own is let through or not. retrying false (or absent): an
 * ordinary error, always shown. retrying true: shown in Debug mode or when the user must act; otherwise only logged.
 * Returns whether it was shown.
 */
export function openDebugNotices({ debug, show, log = (message) => console.warn(`Kothar (retrying quietly): ${message}`) }: DebugNoticeDeps) {
  return (message: string, options?: { retrying?: boolean }) => {
    if (options?.retrying !== true || debug() || needsUser(message)) {
      const settings = settingsFor(message)
      show(message, settings)
      return true
    }
    log(message)
    return false
  }
}
