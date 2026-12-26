// The one way Memory calls a model (host.complete): the reply, or why there is none. A call the computer slept through or
// one made offline didn't fail, and every job has to say what it does about each.
import type { CompletionErrorKind, CompletionRequest } from '@kothar/extension-api'
import type { JobOutcome } from './queue.ts'

export const COMPLETE_TIMEOUT_MS = 180_000

// timedOut: it ran its whole time with the computer awake.
export type ModelCall =
  | { kind: 'reply'; text: string }
  | { kind: 'slept' }
  | { kind: 'offline' }
  | { kind: 'failed'; reason: string; timedOut: boolean }

export async function callModel(
  complete: (request: CompletionRequest) => Promise<string>,
  request: Omit<CompletionRequest, 'timeoutMs'>,
): Promise<ModelCall> {
  try {
    return { kind: 'reply', text: await complete({ ...request, timeoutMs: COMPLETE_TIMEOUT_MS }) }
  } catch (error) {
    const kind = (error !== null && typeof error === 'object' ? (error as { kind?: unknown }).kind : undefined) as CompletionErrorKind | undefined
    if (kind === 'slept' || kind === 'offline') return { kind }
    return { kind: 'failed', reason: error instanceof Error ? error.message : String(error), timedOut: kind === 'timeout' }
  }
}

/** A queued job's outcome for a call that didn't fail but has no reply: run it again at once, or once back online. */
export const waitOf = (called: ModelCall): Extract<JobOutcome, 'again' | 'offline'> | undefined =>
  called.kind === 'slept' ? 'again' : called.kind === 'offline' ? 'offline' : undefined
