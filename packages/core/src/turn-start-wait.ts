// The wait between a turn's start and its agent's: extensions look at the files as they are (onTurnStarted) before the
// agent changes any.

/**
 * The longest a turn waits for them. Git's look at a folder (a diff and a list of new files) took 20 ms on a Mac, 40 at
 * worst, and about 350 in a repo of 50,000 files on a busy server. Half a second covers those with room for several
 * folders, and is still short beside the seconds an engine takes to answer.
 */
export const TURN_START_WAIT_MS = 500

/** Resolves once every promise has settled, or after ms, or when stop is aborted, whichever is first. Never rejects. */
export function settledWithin(promises: Promise<unknown>[], ms: number, stop: AbortSignal): Promise<void> {
  if (!promises.length || stop.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      stop.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    stop.addEventListener('abort', done)
    void Promise.allSettled(promises).then(done)
  })
}
