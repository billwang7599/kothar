// A message the core refuses comes back to its sender (chat.refused), text and files, so the composer keeps the draft.
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { Extension } from '@kothar/extension-api'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { NO_BWRAP_HINT } from './bwrap.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { localMachine } from './machine.ts'
import type { ClientMessage, CoreMessage, Machine, Upload } from './shared.ts'
import { COMMAND_SANDBOX_REFUSAL, SANDBOX_REFUSAL } from './turn.ts'
import { until } from './test-wait.ts'

const MAIN: Extension = {
  id: 'main-extension',
  name: 'Main extension',
  description: '',
  enabledByDefault: true,
  chats: [{ id: 'main', name: 'Main', instructions: 'MAIN ROLE', seesAll: true }],
}
const script: FakeStep[] = [{ type: 'text.completed', text: 'Hello' }]
const inline: Upload = { name: 'note.txt', mimeType: 'text/plain', base64: Buffer.from('hi').toString('base64') }

let dirs: string[] = []
let cores: Core[] = []
afterEach(() => {
  for (const core of cores) core.close()
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  cores = []
  dirs = []
})

function open(machine: Machine = sandboxingMachine, engineOn = true) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-draft-')))
  dirs.push(garage)
  const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine, stopGraceMs: 30, extensions: [MAIN] })
  cores.push(core)
  if (engineOn) core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  const refused = () => replies.filter((r) => r.type === 'chat.refused')
  const entries = (id = 'main') => core.chats().find((c) => c.id === id)?.entries ?? []
  return { core, garage, handle, replies, refused, entries }
}

const streamed = async (core: Core, text = 'big file') => {
  const { id, size } = await core.receiveUpload(Readable.from([Buffer.from(text)]))
  return { name: 'big.log', mimeType: 'text/plain', uploadId: id, size } satisfies Upload
}

describe('a refused draft comes back', () => {
  it('on a machine that cannot sandbox: the text, inline and streamed files, and a message naming the profile', async () => {
    // No reason known (whyNoSandbox): the refusal comes as it always has, with no detail.
    const t = open({ ...localMachine, canSandbox: false, whyNoSandbox: undefined })
    const big = await streamed(t.core)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hello there', attachments: [inline, big], draft: true })
    expect(t.refused()).toEqual([
      { type: 'chat.refused', chatId: 'main', text: 'hello there', attachments: [inline, big], error: SANDBOX_REFUSAL },
    ])
    expect(SANDBOX_REFUSAL).toMatch(/Pick Allow all from the shield/)
    expect(SANDBOX_REFUSAL).not.toMatch(/editAnywhere/)
    expect(t.entries()).toEqual([])
    // The streamed file is staged again under its id, so sending it again works; nothing is left in attachments.
    expect(readdirSync(join(t.garage, 'uploads'))).toEqual([big.uploadId])
    expect(readdirSync(join(t.garage, 'chats', 'main', 'attachments'))).toEqual([])
  })

  it('on a machine that says why it cannot sandbox: the reason comes beside the same refusal, for each cause', () => {
    for (const why of Object.values(NO_BWRAP_HINT)) {
      const t = open({ ...localMachine, canSandbox: false, whyNoSandbox: why })
      t.handle({ type: 'chat.send', chatId: 'main', text: 'hi', attachments: [], draft: true })
      expect(t.refused()).toEqual([{ type: 'chat.refused', chatId: 'main', text: 'hi', attachments: [], error: SANDBOX_REFUSAL, detail: why }])
    }
  })

  it('with the engine off', () => {
    const t = open(sandboxingMachine, false)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hello', attachments: [inline], draft: true })
    const [refusal] = t.refused()
    expect(refusal).toMatchObject({ chatId: 'main', text: 'hello', attachments: [inline] })
    expect(refusal?.type === 'chat.refused' && refusal.error).toBeTruthy()
    expect(t.entries()).toEqual([])
  })

  it('in an archived chat', () => {
    const t = open()
    t.handle({ type: 'chat.create', name: 'Space' })
    const id = t.core.chats().find((c) => c.name === 'Space')!.id
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.archive', chatId: id, archived: true })
    t.handle({ type: 'chat.send', chatId: id, text: 'still here', draft: true })
    expect(t.refused()).toEqual([
      { type: 'chat.refused', chatId: id, text: 'still here', attachments: [], error: 'This chat is archived. Unarchive it first.' },
    ])
  })

  it('in a chat that no longer exists', () => {
    const t = open()
    t.handle({ type: 'chat.send', chatId: 'gone', text: 'hello', draft: true })
    expect(t.refused()).toMatchObject([{ chatId: 'gone', text: 'hello', attachments: [] }])
  })

  it('with a file too big for Settings, keeping the files that can go again', async () => {
    const t = open()
    t.handle({ type: 'attachmentLimit.set', bytes: 1 } as ClientMessage)
    const big = await streamed(t.core).catch(() => undefined)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'with files', attachments: [inline, ...(big ? [big] : [])], draft: true })
    const [refusal] = t.refused()
    expect(refusal).toMatchObject({ chatId: 'main', text: 'with files' })
    expect(refusal?.type === 'chat.refused' && refusal.attachments).toContainEqual(inline)
    expect(t.entries()).toEqual([])
  })

  it('leaves out a streamed file that is no longer staged', () => {
    const t = open({ ...localMachine, canSandbox: false })
    const lost = { name: 'lost.bin', mimeType: 'application/octet-stream', uploadId: 'f'.repeat(32), size: 3 } satisfies Upload
    t.handle({ type: 'chat.send', chatId: 'main', text: 'x', attachments: [inline, lost], draft: true })
    expect(t.refused()).toMatchObject([{ text: 'x', attachments: [inline] }])
  })

  it('an empty message is refused too, and nothing is lost', () => {
    const t = open()
    t.handle({ type: 'chat.send', chatId: 'main', text: '   ', draft: true })
    expect(t.refused()).toMatchObject([{ chatId: 'main', text: '   ', attachments: [], error: 'Message is empty' }])
  })
})

describe('a send that is accepted', () => {
  it('hears no refusal, and the message runs', async () => {
    const t = open()
    t.handle({ type: 'chat.send', chatId: 'main', text: 'hello', attachments: [inline], draft: true })
    expect(t.refused()).toEqual([])
    await until(() => t.core.chats().find((c) => c.id === 'main')?.status === 'idle' && t.entries().length > 1)
    expect(t.entries()[0]).toMatchObject({ type: 'user.message', text: 'hello' })
  })
})

describe('a send without draft', () => {
  it('still throws, as other senders expect', () => {
    const t = open({ ...localMachine, canSandbox: false })
    expect(() => t.handle({ type: 'chat.send', chatId: 'main', text: 'hi' })).toThrow(SANDBOX_REFUSAL)
    expect(t.refused()).toEqual([])
  })
})

describe('the refusal wording', () => {
  it('names a profile, not a switch', () => {
    for (const text of [SANDBOX_REFUSAL, COMMAND_SANDBOX_REFUSAL]) {
      expect(text).toMatch(/^Kothar can't sandbox (engines|commands) on this system yet\. /)
      expect(text).toContain('Pick Allow all from the shield')
      // Two lines of a toast at most, not four.
      expect(text.length).toBeLessThan(110)
    }
  })
})
