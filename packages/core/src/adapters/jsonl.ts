import type { EngineProcess } from '../shared.ts'
import { MAX_OUTPUT_CHARS, TOO_LONG_LINE } from '../output-limit.ts'
import { reportStreamError } from '../stream-errors.ts'

/** The turn's error when the line an engine ends its turn with couldn't be handled: the turn stops there. */
export const unreadableEnd = (engine: string) => `${engine} sent something Kothar couldn't read, so the turn stopped`

// Engines write one JSON message a line on stdout. Lines split on \n only, never with readline: JSON strings can hold
// U+2028 and U+2029, which readline takes as line ends. A \r before the \n is dropped, blank lines are skipped, and a
// line that isn't a JSON object or array goes to onOther (an engine's own logs, a bare null); handle gets each message
// and its line. Call the returned flush when the process exits, so a last line without its \n is still read.
// A throw while handling one line never leaves here: it's reported (stream-errors.ts, without the line) and the next
// lines are read as before. onFailed then gets that message, for the adapter to end its turn if the lost line was the
// one that ends it, or to answer a request the engine would otherwise wait on for ever.
// A line that passes MAX_OUTPUT_CHARS without ending stops the engine, saying so, and nothing after it is read.
export function onJsonLines(
  proc: EngineProcess,
  handle: (msg: any, line: string) => void,
  onOther?: (line: string) => void,
  onFailed?: (msg: any) => void,
) {
  const contained = (what: string, run: () => void) => {
    try {
      run()
    } catch (error) {
      reportStreamError(what, error)
      return false
    }
    return true
  }
  const read = (raw: string) => {
    const line = raw.replace(/\r$/, '')
    if (!line.trim()) return
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {}
    if (msg === null || typeof msg !== 'object') {
      if (onOther) contained("Reading an engine's log line", () => onOther(line))
      return
    }
    if (contained('Reading a line from an engine', () => handle(msg, line))) return
    if (onFailed) contained('Recovering from a line an engine sent', () => onFailed(msg))
  }
  // A partial line is kept as its pieces, and only each new chunk is searched for \n: re-joining and re-scanning the
  // whole partial line on every chunk made one long line (a big tool result) cost time and copies growing with its square.
  let parts: string[] = []
  let kept = 0
  let stopped = false
  const keep = (part: string) => {
    parts.push(part)
    kept += part.length
    if (kept <= MAX_OUTPUT_CHARS) return
    parts = []
    stopped = true
    proc.kill(TOO_LONG_LINE)
  }
  // Chunks that arrive while a line is being handled (a handler that makes the engine answer at once) wait their turn,
  // so lines are always read in the order they came.
  let reading = false
  const waiting: string[] = []
  const take = (chunk: string) => {
    if (stopped) return
    let newline = chunk.indexOf('\n')
    if (newline < 0) {
      if (chunk) keep(chunk)
      return
    }
    parts.push(chunk.slice(0, newline))
    const first = parts.length === 1 ? parts[0]! : parts.join('')
    parts = []
    kept = 0
    read(first)
    let start = newline + 1
    while ((newline = chunk.indexOf('\n', start)) >= 0) {
      read(chunk.slice(start, newline))
      start = newline + 1
    }
    if (start < chunk.length) keep(chunk.slice(start))
  }
  proc.onStdout((chunk) => {
    if (reading) return void waiting.push(chunk)
    reading = true
    try {
      take(chunk)
      while (waiting.length) take(waiting.shift()!)
    } finally {
      reading = false
    }
  })
  return {
    flush() {
      const rest = parts.join('')
      parts = []
      kept = 0
      read(rest)
    },
  }
}
