import type { EngineProcess } from '../shared.ts'
import { onJsonLines } from './jsonl.ts'

// One question to an engine that only answers while its stdin is open, so it can't be a Machine.run: start it, ask,
// read its JSON lines until the answer, then close it. The adapter owns the messages (what to send, which line is the
// answer) and what silence means; this owns the process. It settles once, on whichever comes first of the answer, the
// exit and the timeout, and only then closes and kills the process. What the engine says later isn't read.

export type Asking<T> = {
  /** Sends another message, for an answer that takes several (a handshake, pages). */
  send(message: unknown): void
  /** Ends the asking with what `result` returns, or fails it with what `result` throws. */
  finish(result: () => T): void
}

export function askOnce<T>(
  proc: EngineProcess,
  options: {
    timeoutMs: number
    // The first message.
    ask: unknown
    onMessage(msg: any, asking: Asking<T>): void
    // The result when the engine stops, or says nothing in time, before an answer; throw to fail.
    onExit(code: number | null, stderrTail: string): T
    onTimeout(): T
  },
): Promise<T> {
  return new Promise((resolve, reject) => {
    let finished = false
    const finish = (result: () => T) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      proc.closeStdin()
      proc.kill()
      try {
        resolve(result())
      } catch (error) {
        reject(error)
      }
    }
    const send = (message: unknown) => void proc.write(JSON.stringify(message) + '\n')
    const timer = setTimeout(() => finish(options.onTimeout), options.timeoutMs)
    const lines = onJsonLines(proc, (msg) => {
      if (!finished) options.onMessage(msg, { send, finish })
    })
    proc.onExit((code, stderrTail) => {
      // The answer may be a last line without its newline.
      lines.flush()
      finish(() => options.onExit(code, stderrTail))
    })
    send(options.ask)
  })
}
