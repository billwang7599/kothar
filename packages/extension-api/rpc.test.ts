// One end of a protocol connection: requests and answers both ways, synchronous answers over the in-memory pipe, the
// same over a pipe that answers later, progress, cancelling, unreadable lines and a closed connection.
import { describe, expect, it } from 'vitest'
import { RPC_ERRORS } from './protocol.ts'
import { memoryPipe, RemoteError, rpcPeer } from './rpc.ts'

const pair = (sync = true, handlers: Parameters<typeof rpcPeer>[1] = { onRequest: () => null }) => {
  const [a, b] = memoryPipe({ sync })
  const lines: string[] = []
  a.onLine((line) => lines.push(`b→a ${line}`))
  b.onLine((line) => lines.push(`a→b ${line}`))
  const left = rpcPeer(a, { onRequest: () => null }, { prefix: 'c' })
  const right = rpcPeer(b, handlers)
  return { left, right, lines, a, b }
}

describe('a protocol connection', () => {
  it('answers a request at once over the in-memory pipe, so a synchronous call can be bridged', () => {
    const { left } = pair(true, { onRequest: (method, params) => `${method} ${String(params.name)}` })
    expect(left.requestSync('host.chat', { name: 'a' })).toEqual({ answered: true, result: 'host.chat a' })
    expect(left.busy).toBe(0)
  })

  it('throws a synchronous error answer with its code and kind', () => {
    const { left } = pair(true, {
      onRequest: () => {
        throw Object.assign(new Error('Offline'), { kind: 'offline' })
      },
    })
    let thrown: unknown
    try {
      left.requestSync('host.complete', {})
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(RemoteError)
    expect(thrown).toMatchObject({ code: RPC_ERRORS.Failed, message: 'Offline', kind: 'offline' })
  })

  it('says a request was not answered yet over a pipe that answers later, then resolves it', async () => {
    const { left } = pair(false, { onRequest: async () => 'later' })
    const answer = left.requestSync('host.complete', {})
    expect(answer.answered).toBe(false)
    expect(left.busy).toBe(1)
    await expect(answer.answered ? null : answer.promise).resolves.toBe('later')
    expect(left.busy).toBe(0)
  })

  it('reads null as nothing, and sends nothing as null', async () => {
    const { left, lines } = pair(false, { onRequest: () => undefined })
    await expect(left.request('host.note', {})).resolves.toBeUndefined()
    expect(lines.at(-1)).toBe('b→a {"jsonrpc":"2.0","id":"c1","result":null}')
  })

  it('delivers progress before the answer, and drops progress after it', async () => {
    const { left } = pair(false, {
      onRequest: (_method, _params, request) => {
        request.progress('one')
        request.progress('two')
        return 'done'
      },
    })
    const seen: unknown[] = []
    await expect(left.request('host.run', {}, { onProgress: (value) => seen.push(value) })).resolves.toBe('done')
    expect(seen).toEqual(['one', 'two'])
  })

  it('cancels a request both ways: the caller rejects, the handler is told and its late answer is dropped', async () => {
    let finish!: (value: string) => void
    let request!: { readonly cancelled: boolean }
    const { left, lines } = pair(false, {
      onRequest: (_method, _params, given) => {
        request = given
        return new Promise<string>((resolve) => (finish = resolve))
      },
    })
    const started = left.start('host.complete', {})
    await until(() => request !== undefined)
    left.cancel(started.id)
    await expect(started.promise).rejects.toMatchObject({ code: RPC_ERRORS.Cancelled })
    await until(() => request.cancelled)
    finish('too late')
    await Promise.resolve()
    expect(lines.filter((line) => line.includes('too late'))).toEqual([])
    expect(left.busy).toBe(0)
  })

  it('answers a line it cannot read with a ParseError and carries on', async () => {
    const bad: string[] = []
    const { a, lines, left } = pair(true, { onRequest: () => 'ok', onBadLine: (error) => bad.push(error.message) })
    a.send('not json\n')
    expect(bad).toHaveLength(1)
    expect(JSON.parse(lines.at(-1)!.slice(4))).toMatchObject({ id: null, error: { code: RPC_ERRORS.ParseError } })
    expect(left.requestSync('x', {})).toEqual({ answered: true, result: 'ok' })
  })

  it('fails requests in flight when the connection closes, and refuses new ones', async () => {
    const { left } = pair(false, { onRequest: () => new Promise(() => {}) })
    const waiting = left.request('host.complete', {})
    left.close()
    await expect(waiting).rejects.toMatchObject({ code: RPC_ERRORS.InternalError })
    await expect(left.request('host.complete', {})).rejects.toMatchObject({ code: RPC_ERRORS.InternalError })
    expect(left.closed).toBe(true)
  })

  it('says when nothing is left in flight', async () => {
    let quiet = 0
    const [a, b] = memoryPipe({ sync: false })
    const left = rpcPeer(a, { onRequest: () => null, onQuiet: () => quiet++ })
    rpcPeer(b, { onRequest: async () => 'x' })
    await Promise.all([left.request('one'), left.request('two')])
    expect(quiet).toBe(1)
  })
})

// Waits for a condition over microtasks, never a fixed time.
async function until(condition: () => boolean) {
  for (let i = 0; i < 1000 && !condition(); i++) await Promise.resolve()
  expect(condition()).toBe(true)
}
