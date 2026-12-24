import type { EngineProcess } from '../shared.ts'

// Engines write one JSON message a line on stdout. Lines split on \n only, never with readline: JSON strings can hold
// U+2028 and U+2029, which readline takes as line ends. A \r before the \n is dropped, blank lines are skipped, and a
// line that isn't JSON goes to onOther (an engine's own logs); handle gets each message and its line. Call the returned
// flush when the process exits, so a last line without its \n is still read.
export function onJsonLines(
  proc: EngineProcess,
  handle: (msg: any, line: string) => void,
  onOther?: (line: string) => void,
) {
  const read = (raw: string) => {
    const line = raw.replace(/\r$/, '')
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      onOther?.(line)
      return
    }
    handle(msg, line)
  }
  // A partial line is kept as its pieces, and only each new chunk is searched for \n: re-joining and re-scanning the
  // whole partial line on every chunk made one long line (a big tool result) cost time and copies growing with its square.
  let parts: string[] = []
  // Chunks that arrive while a line is being handled (a handler that makes the engine answer at once) wait their turn,
  // so lines are always read in the order they came.
  let reading = false
  const waiting: string[] = []
  const take = (chunk: string) => {
    let newline = chunk.indexOf('\n')
    if (newline < 0) {
      if (chunk) parts.push(chunk)
      return
    }
    parts.push(chunk.slice(0, newline))
    const first = parts.length === 1 ? parts[0]! : parts.join('')
    parts = []
    read(first)
    let start = newline + 1
    while ((newline = chunk.indexOf('\n', start)) >= 0) {
      read(chunk.slice(start, newline))
      start = newline + 1
    }
    if (start < chunk.length) parts.push(chunk.slice(start))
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
      read(rest)
    },
  }
}
