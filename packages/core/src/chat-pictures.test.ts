// Pictures a reply links, kept in its space's folder in the garage when the reply arrives (chat-pictures.ts), on the
// fake engine.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { keepPictures, MAX_KEPT_PICTURE_BYTES, PICTURES_DIR } from './chat-pictures.ts'
import { openCore } from './core.ts'
import type { Extension, ExtensionHost } from '@kothar/extension-api'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-chat-pictures-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const write = (path: string, data: string | Buffer = PNG) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
}

async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('keepPictures', () => {
  function setup() {
    const root = tempDir()
    const into = join(root, 'garage', 'chats', 'space', PICTURES_DIR)
    const base = join(root, 'work')
    const keep = (text: string) =>
      keepPictures(text, {
        home: root,
        into,
        locate: (path) => {
          const full = path.startsWith('/') ? path : join(base, path)
          return existsSync(full) ? full : undefined
        },
      })
    return { root, into, base, keep }
  }
  const kept = (into: string) => (existsSync(into) ? readdirSync(into) : [])

  it('copies a linked picture into the space and links the copy, by absolute, ~, file:// and relative path', () => {
    const t = setup()
    write(join(t.root, 'Movies', 'cover.png'))
    write(join(t.base, 'chart.png'))
    const out = t.keep(
      `A ![cover](${join(t.root, 'Movies', 'cover.png')}) B ![again](~/Movies/cover.png "Cover") ` +
        `C ![url](${pathToFileURL(join(t.root, 'Movies', 'cover.png')).href}) D ![rel](chart.png)`,
    )
    // One copy for the three links to the same picture.
    expect(kept(t.into).sort()).toEqual([expect.stringMatching(/^chart-[0-9a-f]{16}\.png$/), expect.stringMatching(/^cover-[0-9a-f]{16}\.png$/)])
    const cover = join(t.into, kept(t.into).find((n) => n.startsWith('cover'))!)
    const chart = join(t.into, kept(t.into).find((n) => n.startsWith('chart'))!)
    expect(out).toBe(`A ![cover](${cover}) B ![again](${cover} "Cover") C ![url](${cover}) D ![rel](${chart})`)
    expect(readFileSync(cover)).toEqual(PNG)
  })

  it('keeps each picture as it was: a changed one is stored again, the same one only once', () => {
    const t = setup()
    const shot = join(t.root, 'shot.png')
    write(shot)
    const first = t.keep(`![](${shot})`)
    expect(t.keep(`![](${shot})`)).toBe(first)
    write(shot, Buffer.concat([PNG, Buffer.from('changed')]))
    const second = t.keep(`![](${shot})`)
    expect(second).not.toBe(first)
    expect(kept(t.into)).toHaveLength(2)
  })

  it('puts a path with spaces in angle brackets, and leaves a link already in the space as it is', () => {
    const t = setup()
    const into = join(t.root, 'Application Support', 'chats', 'space', PICTURES_DIR)
    write(join(t.root, 'a.png'))
    const out = keepPictures(`![](${join(t.root, 'a.png')})`, { home: t.root, into, locate: (p) => (existsSync(p) ? p : undefined) })
    expect(out).toMatch(/^!\[\]\(<.*Application Support.*\.png>\)$/)
    expect(keepPictures(out, { home: t.root, into, locate: (p) => (existsSync(p.slice(1, -1)) ? p.slice(1, -1) : undefined) })).toBe(out)
  })

  it('leaves a missing file, the web, other kinds and code as written', () => {
    const t = setup()
    write(join(t.root, 'x.png'))
    const text = [
      `![gone](${join(t.root, 'gone.png')})`,
      '![web](https://example.test/a.png)',
      `![doc](${join(t.root, 'x.pdf')})`,
      `\`![inline](${join(t.root, 'x.png')})\``,
      '```md',
      `![fenced](${join(t.root, 'x.png')})`,
      '```',
    ].join('\n')
    expect(t.keep(text)).toBe(text)
    expect(kept(t.into)).toEqual([])
  })

  it('says why instead of showing a picture over the size cap or one that only looks like a picture by name', () => {
    const t = setup()
    write(join(t.root, 'huge.png'))
    truncateSync(join(t.root, 'huge.png'), MAX_KEPT_PICTURE_BYTES + 1)
    write(join(t.root, 'fake.png'), 'not a picture')
    write(join(t.root, 'logo.svg'), '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>')
    write(join(t.root, 'page.svg'), '<html></html>')
    expect(t.keep(`![](${join(t.root, 'huge.png')})`)).toBe(`*Picture not shown, it's over 20 MB:* \`${join(t.root, 'huge.png')}\``)
    expect(t.keep(`![](${join(t.root, 'fake.png')})`)).toBe(`*Not shown, it isn't a picture:* \`${join(t.root, 'fake.png')}\``)
    expect(t.keep(`![](${join(t.root, 'page.svg')})`)).toMatch(/^\*Not shown/)
    expect(t.keep(`![](${join(t.root, 'logo.svg')})`)).toContain(t.into)
    expect(kept(t.into)).toHaveLength(1)
  })
})

describe("a reply's pictures in a space", () => {
  function start(reply: () => string) {
    const garage = tempDir()
    const script = (): FakeStep[] => [{ type: 'text.completed', text: reply() }]
    let host: ExtensionHost | undefined
    const extension: Extension = {
      id: 'test',
      name: 'Test',
      description: '',
      enabledByDefault: true,
      onChatCreated: (_chat, context) => void (host = context.host),
    }
    const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
    cleanups.push(() => core.close(true))
    const handle = (m: Parameters<typeof core.handle>[0]) => core.handle(m, () => {})
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
    handle({ type: 'chat.create', name: 'App', folders: [] })
    const spaceId = core.chats().find((c) => c.name === 'App')!.id
    const chat = (id: string) => core.chats().find((c) => c.id === id)
    const replies = (id: string) => chat(id)!.entries.flatMap((e) => (e.type === 'text.completed' ? [e.text] : []))
    return { core, garage, handle, spaceId, chat, replies, host: () => host! }
  }

  it("keeps the lead's and its subagents' pictures in the space's folder, still shown once the originals go", async () => {
    const elsewhere = tempDir()
    write(join(elsewhere, 'lead.png'))
    write(join(elsewhere, 'sub.png'))
    // The lead's first turn, then the subagent's, then the lead's on its report.
    let turns = 0
    const t = start(() => (++turns === 2 ? `Here: ![sub](${join(elsewhere, 'sub.png')})` : `Here: ![lead](${join(elsewhere, 'lead.png')})`))
    const pictures = join(t.garage, 'chats', t.spaceId, PICTURES_DIR)

    t.handle({ type: 'chat.send', chatId: t.spaceId, text: 'Show me' })
    await until(() => t.replies(t.spaceId).length > 0)
    const [lead] = t.replies(t.spaceId)
    expect(lead).toMatch(/^Here: !\[lead\]\(<?[^)]+\/lead-[0-9a-f]{16}\.png>?\)$/)
    expect(lead).toContain(pictures)

    const { id } = t.host().createChat({ parentId: t.spaceId, task: 'Draw it' })
    await until(() => t.chat(t.spaceId)!.entries.some((e) => e.type === 'worker.report' && e.chatId === id))
    const report = t.chat(t.spaceId)!.entries.find((e) => e.type === 'worker.report' && e.chatId === id)
    expect(report).toMatchObject({ text: expect.stringContaining(`${pictures}/sub-`) })

    rmSync(elsewhere, { recursive: true })
    for (const name of readdirSync(pictures)) expect(t.core.chatImage(t.spaceId, join(pictures, name))).toMatchObject({ mimeType: 'image/png' })
    expect(readdirSync(pictures)).toHaveLength(2)

    // Deleting the space deletes its pictures with its folder.
    await until(() => t.chat(t.spaceId)!.status === 'idle' && t.replies(t.spaceId).length > 1)
    t.handle({ type: 'chat.delete', chatId: t.spaceId })
    expect(existsSync(pictures)).toBe(false)
  })
})
