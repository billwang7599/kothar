// The tool calls one session's engine has running on Kothar's MCP server (kothar-mcp.ts), so each hears when nobody
// waits for its answer any more: the turn stopped or ended, or the engine cancelled the call or hung up on it.
import type { ServerResponse } from 'node:http'

type Running = { id: string | number; stopped: AbortController }

export type SessionCalls = ReturnType<typeof sessionCalls>

export function sessionCalls() {
  const running = new Set<Running>()
  let over = false
  // An AbortError, as fetch and everything else that takes a signal expects.
  const stop = (call: Running, why: string) => call.stopped.abort(new DOMException(why, 'AbortError'))
  const TURN_STOPPED = 'The turn was stopped'
  const DROPPED = 'The engine stopped waiting for this call'

  return {
    /** Runs a call with a signal of its own. Nothing of it stays once it's done. id: the engine's for the request. */
    async run<T>(id: string | number, response: ServerResponse, go: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const call: Running = { id, stopped: new AbortController() }
      const hungUp = () => stop(call, DROPPED)
      running.add(call)
      response.once('close', hungUp)
      if (over) stop(call, TURN_STOPPED)
      else if (response.destroyed) hungUp()
      try {
        return await go(call.stopped.signal)
      } finally {
        running.delete(call)
        response.off('close', hungUp)
      }
    },
    /** The engine cancelled a request. Its ids are per connection: with two calls by one id, neither is guessed at. */
    cancel(id: unknown) {
      const [call, another] = [...running].filter((one) => one.id === id)
      if (call && !another) stop(call, DROPPED)
    },
    /** The turn stopped or ended: every call, and any the engine still makes. */
    stop() {
      over = true
      for (const call of running) stop(call, TURN_STOPPED)
    },
  }
}
