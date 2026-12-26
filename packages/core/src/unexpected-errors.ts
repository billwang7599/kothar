// The last resort for an error nothing caught. What it left half done is unknown, so Kothar doesn't carry on: it logs the
// error, stops the engines, saves, and ends. Left to Node, the process would end at once: engines killed mid-word, the last
// half second of a reply and the turn's end unsaved, and the error printed with every field it carries, keys included.
// Only an error that isn't Kothar's own, a community extension's, leaves it running (extension-errors.ts).
//
// A promise nobody awaited is another matter: one background step failed, and Kothar carries on (keepRunningOnStrayRejections).
import { maskedParts } from './setup-detect.ts'

/** How long the stop may take before the process ends anyway: longer than an engine gets to end by itself (5 s). */
export const ERROR_STOP_MS = 10_000
// Errors that come during the stop are logged too, but a timer that fails every millisecond mustn't fill the log.
const MAX_LOGGED = 5
// Node keeps 10 frames of a stack: too few to still see the extension whose timer called deep into the core.
const STACK_FRAMES = 30

/**
 * An error in words fit for a log: its kind, message and stack. Not its other fields, which can hold a request's headers
 * or a command's arguments; what looks like a key in the message is masked, and so is every string in `secrets`.
 */
export function errorForLog(error: unknown, secrets: string[] = []): string {
  if (!(error instanceof Error)) return 'something that is not an Error was thrown'
  const at = error.stack?.search(/^\s+at /m) ?? -1
  const frames = at < 0 ? '' : `\n${error.stack!.slice(at)}`
  const message = error.message.split('\n').map((line) => maskedParts(line.split(' '))).join('\n')
  let text = `${error.name}: ${message}${frames}`
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, '•••').replaceAll(encodeURIComponent(secret), '•••')
  return text
}

/**
 * Ends this process when an error reaches nobody: logs it, runs `stop` for at most limitMs, then `end` (exit with 1 unless
 * the host has something to show first). An error during the stop is only logged; nothing starts over. Returns its undoing.
 *
 * Writing to a terminal or pipe that's gone isn't such an error: the words are lost and Kothar carries on. Were it one,
 * logging it would fail the same way, and so on.
 */
export function stopOnUnexpectedErrors({
  stop,
  carriesOn = () => false,
  end = () => process.exit(1),
  secrets = () => [],
  limitMs = ERROR_STOP_MS,
  log = (line) => console.error(line),
}: {
  stop: () => Promise<unknown> | void
  /** Whether Kothar can carry on after this error, having reported it (extension-errors.ts). */
  carriesOn?: (error: unknown) => boolean
  end?: (error: unknown) => void
  /** Strings that must never reach the log, such as the window's token. */
  secrets?: () => string[]
  limitMs?: number
  log?: (line: string) => void
}): () => void {
  let more = 0
  let stopping = false
  const report = (what: string, error: unknown) => {
    // A throw in here would end the process on the spot, engines and all.
    try {
      log(`Kothar: ${what} ${errorForLog(error, secrets())}`)
    } catch {}
  }
  const onError = async (error: unknown) => {
    if (stopping) return void (more++ < MAX_LOGGED && report('another error while stopping:', error))
    if (carriesOn(error)) return
    stopping = true
    // Whatever ends the process from here on, a signal's handler included, it ended because of this.
    process.exitCode = 1
    report('an unexpected error, so it stops:', error)
    let limit: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => {
      limit = setTimeout(resolve, limitMs)
    })
    const stopped = (async () => stop())().catch((failed: unknown) => report('stopping failed:', failed))
    await Promise.race([stopped, late])
    clearTimeout(limit)
    end(error)
  }
  Error.stackTraceLimit = Math.max(Error.stackTraceLimit, STACK_FRAMES)
  const ignore = () => {}
  for (const output of [process.stdout, process.stderr]) output.on('error', ignore)
  process.on('uncaughtException', onError)
  return () => {
    process.off('uncaughtException', onError)
    for (const output of [process.stdout, process.stderr]) output.off('error', ignore)
  }
}
