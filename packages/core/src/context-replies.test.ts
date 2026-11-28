import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { AgentsChanged, openContext } from './context.ts'
import { openProtocol, type ProtocolDeps } from './protocol.ts'
import type { ClientMessage, CoreMessage } from './shared.ts'

function open(fail?: string) {
  const deps = {
    broadcast: vi.fn(),
    chatFor: (id: string) => ({ info: { id } }),
    addContext: vi.fn(() => {
      if (fail) throw new Error(fail)
    }),
    writeContext: vi.fn((_chat: unknown, _text: string, base?: string) => {
      if (fail) throw new Error(fail)
      if (base === 'STALE') throw new AgentsChanged('NOW')
    }),
    writeInstructions: vi.fn(),
    marketplace: {},
    accounts: {},
  }
  const handle = openProtocol(deps as unknown as ProtocolDeps)
  const replies: CoreMessage[] = []
  const send = (message: ClientMessage) => handle(message, (reply) => replies.push(reply))
  return { deps, send, replies }
}

describe('context.reply', () => {
  it('answers a write and an add that carry a requestId once done', () => {
    const t = open()
    t.send({ type: 'context.write', chatId: 'c1', text: 'RULES', requestId: 'w1' })
    t.send({ type: 'instructions.write', text: 'GLOBAL', requestId: 'w2' })
    t.send({ type: 'context.add', chatId: 'c1', section: 'folders', path: '/repo', requestId: 'a1' })
    expect(t.deps.writeContext).toHaveBeenCalledWith({ info: { id: 'c1' } }, 'RULES', undefined)
    expect(t.deps.writeInstructions).toHaveBeenCalledWith('GLOBAL', undefined)
    expect(t.deps.addContext).toHaveBeenCalledWith({ info: { id: 'c1' } }, 'folders', '/repo', undefined)
    expect(t.replies).toEqual([
      { type: 'context.reply', requestId: 'w1' },
      { type: 'context.reply', requestId: 'w2' },
      { type: 'context.reply', requestId: 'a1' },
    ])
  })

  it('answers a refusal with its reason instead of throwing it as a global error', () => {
    const t = open('/nope does not exist')
    expect(() => t.send({ type: 'context.add', chatId: 'c1', section: 'files', path: '/nope', requestId: 'a2' })).not.toThrow()
    t.send({ type: 'context.write', chatId: 'c1', text: 'X', requestId: 'w3' })
    expect(t.replies).toEqual([
      { type: 'context.reply', requestId: 'a2', error: '/nope does not exist' },
      { type: 'context.reply', requestId: 'w3', error: '/nope does not exist' },
    ])
  })

  it('without a requestId, behaves as before: no reply, and an error is thrown for the global error', () => {
    const t = open('refused')
    expect(() => t.send({ type: 'context.add', chatId: 'c1', section: 'files', path: '/x' })).toThrow('refused')
    expect(() => open().send({ type: 'context.write', chatId: 'c1', text: 'X' })).not.toThrow()
    expect(t.replies).toEqual([])
  })

  it("answers a write over a file that changed since with what it says now", () => {
    const t = open()
    t.send({ type: 'context.write', chatId: 'c1', text: 'MINE', base: 'STALE', requestId: 'w4' })
    expect(t.replies).toEqual([{ type: 'context.reply', requestId: 'w4', error: 'Changed outside Kothar', current: 'NOW' }])
  })
})

describe('writing an AGENTS.md over a base', () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-context-replies-'))
  afterAll(() => rmSync(garage, { recursive: true, force: true }))
  const context = openContext({ garage, home: garage, settings: {}, broadcast: vi.fn() } as unknown as Parameters<typeof openContext>[0])
  const file = join(garage, 'AGENTS.md')

  it('writes when the file still says the base, and refuses with what it says now when it changed', () => {
    context.writeInstructions('FIRST', '')
    expect(readFileSync(file, 'utf8')).toBe('FIRST')
    writeFileSync(file, 'EDITED ELSEWHERE')
    expect(() => context.writeInstructions('MINE', 'FIRST')).toThrow(AgentsChanged)
    try {
      context.writeInstructions('MINE', 'FIRST')
    } catch (error) {
      expect((error as AgentsChanged).current).toBe('EDITED ELSEWHERE')
    }
    expect(readFileSync(file, 'utf8')).toBe('EDITED ELSEWHERE')
    context.writeInstructions('MINE', 'EDITED ELSEWHERE')
    expect(readFileSync(file, 'utf8')).toBe('MINE')
  })
})
