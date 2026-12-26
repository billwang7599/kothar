// What the app says once an error nothing caught has stopped it (core unexpected-errors.ts). Electron's own answer is a
// box titled "A JavaScript error occurred in the main process" with a stack, after which Kothar carried on, engines and
// all, with whatever the error left half done.
import { errorForLog } from '@kothar/core/unexpected-errors'

const MAX_REASON_CHARS = 200
/** How long Kothar must have run to open again by itself. An error at every start comes sooner, so it can't loop. */
export const REOPENS_AFTER_MS = 10 * 60_000
/** How long the user has to answer first. */
export const REOPENS_IN_MS = 60_000

/**
 * Whether Kothar opens again by itself when nobody answers, so an overnight run goes on. Not during a quit, nor with an
 * update that installs as Kothar ends (updateReady): the old version would start while it's being replaced.
 */
export function reopensByItself({ upMs, quitting, updateReady }: { upMs: number; quitting: boolean; updateReady: boolean }): boolean {
  return upMs >= REOPENS_AFTER_MS && !quitting && !updateReady
}

/**
 * Asks, and says whether to open again: the user's answer, or yes when none came in time. A quit meanwhile is a no.
 *
 * The time limit doesn't go by the box's own answer: Electron gives a box closed for us the same one as Quit.
 */
export async function answerInTime({ ask, quit, limitMs = REOPENS_IN_MS }: {
  /** Shows the box, closed by `signal`; true for Open Again. */
  ask: (signal: AbortSignal) => Promise<boolean>
  quit: AbortSignal
  limitMs?: number
}): Promise<boolean> {
  const box = new AbortController()
  let limit: ReturnType<typeof setTimeout> | undefined
  const unanswered = new Promise<boolean>((resolve) => {
    limit = setTimeout(resolve, limitMs, true)
    quit.addEventListener('abort', () => resolve(false), { once: true })
  })
  // A box that can't be shown is one nobody answers.
  const answered = ask(box.signal).catch(() => unanswered)
  const again = await Promise.race([answered, unanswered])
  clearTimeout(limit)
  box.abort()
  return again && !quit.aborted
}

export function stoppedByError(error: unknown, { secrets = [], byItself = false }: { secrets?: string[]; byItself?: boolean } = {}) {
  const reason = errorForLog(error, secrets).split('\n')[0]!
  return {
    type: 'error' as const,
    message: 'Kothar ran into a problem and stopped',
    detail: `Your chats are saved. Anything still running was stopped.${byItself ? ' Kothar opens again by itself in a minute.' : ''}\n\n${reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS)}…` : reason}`,
    buttons: ['Open Again', 'Quit'],
    defaultId: 0,
    cancelId: 1,
  }
}
