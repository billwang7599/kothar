// What the app says once an error nothing caught has stopped it (core unexpected-errors.ts). Electron's own answer is a
// box titled "A JavaScript error occurred in the main process" with a stack, after which Kothar carried on, engines and
// all, with whatever the error left half done.
import { errorForLog } from '@kothar/core/unexpected-errors'

const MAX_REASON_CHARS = 200

export function stoppedByError(error: unknown, secrets: string[] = []) {
  const reason = errorForLog(error, secrets).split('\n')[0]!
  return {
    type: 'error' as const,
    message: 'Kothar ran into a problem and stopped',
    detail: `Your chats are saved. Anything still running was stopped.\n\n${reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS)}…` : reason}`,
    buttons: ['Open Again', 'Quit'],
    defaultId: 0,
    cancelId: 1,
  }
}
