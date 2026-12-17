// Open files with (open-with.ts): file types as typed, apps by path, the order a file's opener is picked in, and the
// lists of apps each row can pick. LaunchServices is never asked: every osascript call goes to a fake run.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isCodeFile } from './editors.ts'
import { APPS_TTL_MS, DEFAULT_APP, appName, appPath, appsOf, fileType, openAppLists, openWithFor } from './open-with.ts'
import type { OpenWith } from './shared.ts'
import { until } from './test-wait.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

// Code and text by name only: an extensionless file reads as binary, so only Makefile-style names count.
const isCode = (file: string) => isCodeFile(file, () => new Uint8Array([0]))

type Reply = { code: number | null; stdout: string }

// An app-list maker on a fake Mac: run records each call and answers with reply(args).
function fakeMac(reply: (types: string[]) => Reply | Promise<Reply> = () => ({ code: 0, stdout: '{}' })) {
  const calls: { command: string; args: string[]; timeoutMs: number }[] = []
  const state = { clock: 0, changed: 0 }
  const lists = openAppLists({
    platform: 'darwin',
    now: () => state.clock,
    changed: () => void state.changed++,
    run: async (command, args, timeoutMs) => {
      calls.push({ command, args, timeoutMs })
      return reply(args.slice(4))
    },
  })
  return { lists, calls, state, types: () => calls.map((call) => call.args.slice(4)) }
}

describe('fileType', () => {
  it('takes a file type as typed, as one plain extension', () => {
    expect(['md', '.MD', ' *.md ', '.c++', 'tar_gz', 'x'.repeat(16)].map(fileType)).toEqual([
      '.md',
      '.md',
      '.md',
      '.c++',
      '.tar_gz',
      `.${'x'.repeat(16)}`,
    ])
  })

  it('refuses anything else, saying what to type', () => {
    expect(() => fileType('')).toThrow('Type a file type, like .md')
    expect(() => fileType(undefined)).toThrow('Type a file type')
    expect(() => fileType(null)).toThrow('Type a file type')
    expect(() => fileType('  ')).toThrow('Type a file type')
    expect(() => fileType('.')).toThrow('Type a file type')
    for (const bad of ['a b', '../x', 'tar.gz', 'x'.repeat(17), '-md', 'md/', '**.md', '.é']) {
      expect(() => fileType(bad), bad).toThrow("isn't a file type")
    }
  })
})

describe('appPath and appName', () => {
  it('takes an absolute path to an .app bundle, without a trailing slash', () => {
    expect(appPath('/Applications/Obsidian.app')).toBe('/Applications/Obsidian.app')
    expect(appPath('  /Applications/Skim.app/ ')).toBe('/Applications/Skim.app')
    expect(appPath('/Applications/Utilities/Some App.APP//')).toBe('/Applications/Utilities/Some App.APP')
  })

  it('refuses relative paths, non-apps and NUL bytes', () => {
    for (const bad of ['Obsidian.app', '~/Applications/Obsidian.app', '/usr/bin/open', '/Applications/Obsidian', '', undefined, '/A\0.app']) {
      expect(() => appPath(bad), String(bad)).toThrow('Not an app')
    }
  })

  it('names an app by its bundle, without .app', () => {
    expect(appName('/Applications/Pixelmator Pro.app')).toBe('Pixelmator Pro')
    expect(appName('/Applications/Skim.app/')).toBe('Skim')
    expect(appName('/Applications/Odd.APP')).toBe('Odd')
  })
})

describe('openWithFor', () => {
  const openWith: OpenWith = {
    pdf: '/Applications/Skim.app',
    image: '/Applications/Pixelmator Pro.app',
    types: { '.md': '/Applications/Obsidian.app', '.csv': DEFAULT_APP, '.png': '/Applications/Acorn.app' },
  }
  const route = (file: string, settings: OpenWith | undefined = openWith) => openWithFor(file, { openWith: settings, isCode })

  it('opens with a row added for the type first, then code and text, then the PDF, Pictures or Everything else row', () => {
    expect(route('/a/notes.MD')).toEqual({ app: '/Applications/Obsidian.app' })
    // An added type on the default app beats code and text too.
    expect(route('/a/data.csv')).toEqual({})
    expect(route('/a/b.ts')).toEqual({ code: true })
    expect(route('/a/Makefile')).toEqual({ code: true })
    expect(route('/a/spec.pdf')).toEqual({ app: '/Applications/Skim.app' })
    expect(route('/a/SPEC.PDF')).toEqual({ app: '/Applications/Skim.app' })
    expect(route('/a/shot.jpeg')).toEqual({ app: '/Applications/Pixelmator Pro.app' })
    // An added type beats its kind's row.
    expect(route('/a/shot.png')).toEqual({ app: '/Applications/Acorn.app' })
    expect(route('/a/clip.mov')).toEqual({})
    expect(route('/a/clip.mov', { ...openWith, other: '/Applications/IINA.app' })).toEqual({ app: '/Applications/IINA.app' })
  })

  it('treats SVG as a picture even though it is text, unless a row is added for it', () => {
    expect(route('/a/logo.svg')).toEqual({ app: '/Applications/Pixelmator Pro.app' })
    expect(route('/a/logo.svg', { ...openWith, types: { '.svg': '/Applications/Sketch.app' } })).toEqual({ app: '/Applications/Sketch.app' })
  })

  it("asks isCode only when no added row matches, and never matches an added row on a file with no extension", () => {
    const asked: string[] = []
    const spy = (file: string) => (asked.push(file), isCode(file))
    expect(openWithFor('/a/notes.md', { openWith, isCode: spy })).toEqual({ app: '/Applications/Obsidian.app' })
    expect(asked).toEqual([])
    // '.md' as a whole name is a dotfile with no extension, so the .md row doesn't catch it.
    expect(openWithFor('/a/.md', { openWith, isCode: () => false })).toEqual({})
  })

  it('opens every row in the default app when nothing is set, or a row is set to the default app', () => {
    for (const settings of [undefined, {}, { pdf: DEFAULT_APP, image: DEFAULT_APP, other: DEFAULT_APP, types: {} }]) {
      const routed = (file: string) => openWithFor(file, { openWith: settings, isCode })
      for (const file of ['/a/spec.pdf', '/a/shot.png', '/a/clip.mov']) expect(routed(file), file).toEqual({})
      expect(routed('/a/notes.md')).toEqual({ code: true })
    }
  })
})

describe('appsOf', () => {
  it('lists one app per name (the first found, any case), by name, and drops what isn\'t an app', () => {
    expect(
      appsOf(['/System/Applications/Preview.app', '/Applications/Skim.app/', '/Volumes/old/preview.app', '/usr/bin/x', 'Acorn.app']),
    ).toEqual([
      { path: 'Acorn.app', name: 'Acorn' },
      { path: '/System/Applications/Preview.app', name: 'Preview' },
      { path: '/Applications/Skim.app', name: 'Skim' },
    ])
    expect(appsOf([42 as unknown as string, null as unknown as string])).toEqual([])
  })

  it('lists at most 40 apps', () => {
    const paths = Array.from({ length: 50 }, (_, i) => `/Applications/App ${String(i).padStart(2, '0')}.app`)
    const apps = appsOf(paths)
    expect(apps).toHaveLength(40)
    expect(apps[0]?.name).toBe('App 00')
    expect(apps.at(-1)?.name).toBe('App 39')
  })
})

describe('openAppLists', () => {
  const answer: Record<string, string[]> = {
    'com.adobe.pdf': ['/System/Applications/Preview.app', '/Applications/Skim.app'],
    'public.png': ['/System/Applications/Preview.app'],
    'public.jpeg': ['/Applications/Acorn.app'],
    '.md': ['/Applications/Obsidian.app'],
  }

  it('asks LaunchServices once for every row without a fresh list, keeps the answer, and asks again when it is old', async () => {
    const mac = fakeMac(() => ({ code: 0, stdout: JSON.stringify(answer) }))
    expect(mac.lists.get(['pdf', 'image', '.md'])).toEqual({})
    // Asked while the first call is out: no second call.
    expect(mac.lists.get(['pdf'])).toEqual({})
    await until(() => mac.state.changed === 1)
    expect(mac.calls[0]?.command).toBe('osascript')
    expect(mac.calls[0]?.args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e'])
    expect(mac.types()).toEqual([['com.adobe.pdf', 'public.png', 'public.jpeg', 'public.heic', '.md']])
    expect(mac.lists.get(['pdf', 'image', '.md'])).toEqual({
      pdf: [
        { path: '/System/Applications/Preview.app', name: 'Preview' },
        { path: '/Applications/Skim.app', name: 'Skim' },
      ],
      image: [
        { path: '/Applications/Acorn.app', name: 'Acorn' },
        { path: '/System/Applications/Preview.app', name: 'Preview' },
      ],
      '.md': [{ path: '/Applications/Obsidian.app', name: 'Obsidian' }],
    })
    expect(mac.calls).toHaveLength(1)
    // Still fresh just before the time is up.
    mac.state.clock = APPS_TTL_MS - 1
    mac.lists.get(['pdf'])
    expect(mac.calls).toHaveLength(1)
    mac.state.clock = APPS_TTL_MS
    // The old list is still given while the new one is asked for.
    expect(mac.lists.get(['pdf']).pdf).toHaveLength(2)
    await until(() => mac.state.changed === 2)
    expect(mac.types()[1]).toEqual(['com.adobe.pdf'])
  })

  it('asks for the same type once when two rows need it', async () => {
    const mac = fakeMac(() => ({ code: 0, stdout: '{}' }))
    mac.lists.get(['other', '.bin', '.bin'])
    await until(() => mac.state.changed === 1)
    expect(mac.types()).toEqual([['public.data', '.bin']])
  })

  it('keeps an empty list, quietly, when osascript fails or says nothing useful', async () => {
    const replies: (() => Reply | Promise<Reply>)[] = [
      () => ({ code: 1, stdout: '' }),
      () => ({ code: 0, stdout: 'not json' }),
      () => ({ code: 0, stdout: JSON.stringify({ 'com.adobe.pdf': 'Preview.app' }) }),
      () => Promise.reject(new Error('timed out')),
    ]
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const [i, reply] of replies.entries()) {
      const mac = fakeMac(reply)
      mac.lists.get(['pdf'])
      await until(() => mac.state.changed === 1, { what: `reply ${i}` })
      expect(mac.lists.get(['pdf']), `reply ${i}`).toEqual({ pdf: [] })
      // A failed answer is kept like any other: no asking again until it's old.
      expect(mac.calls).toHaveLength(1)
    }
    // Bad JSON and a thrown run are logged; an exit code or a wrong shape just gives no apps.
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls.every(([message]) => message === '[open with] listing apps:')).toBe(true)
  })

  it('never asks off macOS', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: '{}' }))
    const linux = openAppLists({ platform: 'linux', now: () => 0, changed: () => {}, run })
    expect(linux.get(['pdf', 'image', 'other'])).toEqual({})
    await expect(linux.choose('x')).rejects.toThrow('macOS only')
    expect(run).not.toHaveBeenCalled()
  })
})

describe("macOS's app chooser", () => {
  it('takes the app it gives, titled for the row, and nothing when the user cancels', async () => {
    let reply: Reply = { code: 0, stdout: '/Applications/Obsidian.app/\n' }
    const mac = fakeMac(() => reply)
    await expect(mac.lists.choose('Choose an app for .md')).resolves.toBe('/Applications/Obsidian.app')
    expect(mac.calls[0]?.command).toBe('osascript')
    expect(mac.calls[0]?.args.at(-1)).toBe('Choose an app for .md')
    reply = { code: 1, stdout: '' }
    await expect(mac.lists.choose('Choose an app')).resolves.toBeNull()
    reply = { code: 0, stdout: '  \n' }
    await expect(mac.lists.choose('Choose an app')).resolves.toBeNull()
  })

  it("refuses an answer that isn't an app", async () => {
    const mac = fakeMac(() => ({ code: 0, stdout: '/Users/me/Documents/\n' }))
    await expect(mac.lists.choose('Choose an app')).rejects.toThrow('Not an app')
  })
})
