// What a session's error says when its engine exits by itself with nothing on stderr: plain words, never Node's
// "exited with code null". A null code or 128 + a signal means something outside Kothar ended it (macOS short of
// memory, Activity Monitor, a crash), since an engine Kothar stops itself ends with no error at all.
const KILLED = new Set([128 + 6, 128 + 9, 128 + 15])

export function engineStopped(name: string, code: number | null): string {
  if (code === null || KILLED.has(code)) return `${name} stopped before it finished: something outside Kothar ended it, such as macOS running low on memory.`
  return `${name} stopped unexpectedly (exit code ${code}).`
}

/** What a one-off run of an engine (a summary, a usage check) says when it failed and said nothing itself. */
export const engineEnded = (name: string, code: number | null) => (code === 0 ? engineQuit(name) : engineStopped(name, code))

/** An engine that quit during a turn as if all was well (exit code 0), so nothing says why (turn.ts). */
export const engineQuit = (name: string) => `${name} stopped before it finished.`
