// A throw while handling an engine's output (adapters/jsonl.ts, machine.ts) is caught where it happens and told here, so
// it never escapes as an uncaught exception that would end the core. Only what threw and where is told, never the line
// itself: it can hold the user's messages or keys. A running core shows it as a background error (Debug mode); with no
// core listening (a test, a script), it goes to the console.
const listeners = new Set<(message: string) => void>()

/** Hears each one from now on, until the returned function is called. */
export function onStreamError(listener: (message: string) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Tells what threw, as `<what>: TypeError (claude-code.ts:671)`. */
export function reportStreamError(what: string, error: unknown) {
  const message = `${what}: ${whatThrew(error)}`
  if (!listeners.size) return console.warn(`Kothar: ${message}`)
  for (const listener of listeners) {
    try {
      listener(message)
    } catch (failed) {
      console.warn(`Kothar: ${message} (and telling it failed: ${whatThrew(failed)})`)
    }
  }
}

// The error's kind and the file and line it was thrown at: an error's message can quote what it was reading.
function whatThrew(error: unknown) {
  if (!(error instanceof Error)) return 'a thrown value that is not an Error'
  // The first frame in a file: a built-in's (RegExp.test, JSON.parse) names none.
  const frames = error.stack?.split('\n').filter((line) => line.trimStart().startsWith('at ')) ?? []
  const place = frames.map((frame) => /([^/\\()\s]+?):(\d+):\d+\)?\s*$/.exec(frame)).find(Boolean)
  return place ? `${error.name} (${place[1]}:${place[2]})` : error.name
}
