// One polling wait for tests, in the core and in extensions (`@kothar/core/test-wait`). Prefer an awaited event or a
// fake clock where a test has one; this is for the rest, where the only signal is state that changes later.
//
// The budget is time by the clock, not a number of checks: a busy machine runs fewer checks in the same time, so a
// count shrinks exactly when real work (git, a child process, a whole turn) is slowest. A passing wait still returns
// at the first check that holds, so a long budget costs nothing until something is really wrong.

export type WaitOptions = {
  // Give up after this long by the clock (default 20 s).
  timeoutMs?: number
  // Give up after this many checks instead of by the clock. Only for a short check that something does NOT happen
  // soon; never for waiting on real work, which a busy machine makes slower.
  tries?: number
  // How long to sleep between checks (default 5 ms).
  everyMs?: number
  // What the test is waiting for, put in the timeout message.
  what?: string
}

export const WAIT_MS = 20_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Resolves once `check` returns true, checking again `everyMs` apart; throws once `timeoutMs` has passed (or after
// the last of `tries` checks, when only `tries` is given). `check` may be async.
export async function until(
  check: () => boolean | Promise<boolean>,
  { tries, everyMs = 5, timeoutMs, what }: WaitOptions = {},
): Promise<void> {
  const count = timeoutMs === undefined ? tries : undefined
  const limitMs = timeoutMs ?? WAIT_MS
  const start = performance.now()
  const more = (tried: number) => (count !== undefined ? tried < count : performance.now() - start <= limitMs)
  for (let tried = 0; more(tried); tried++) {
    if (await check()) return
    await sleep(everyMs)
  }
  if (await check()) return
  const limit = count !== undefined ? `${tries} checks ${everyMs} ms apart` : `${limitMs} ms`
  throw new Error(`Timed out after ${limit}${what ? ` waiting for ${what}` : ''}`)
}
