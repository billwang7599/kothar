import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExtensionView } from '@kothar/extension-api'
import { startCore } from '@kothar/core/main'
import type { Adapter, ClientMessage, CoreMessage, SessionOptions } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import home from '../home/index.ts'
import {
  backlinksOf,
  createNotesExtension,
  attachmentsIn,
  freeName,
  frontMatterTags,
  fuzzyMatches,
  fuzzyRanges,
  headingsIn,
  linkMention,
  wordRanges,
  linksIn,
  mentionsOf,
  linkTarget,
  noteText,
  relink,
  resolveLink,
  snippetOf,
  tagsIn,
  titleFrom,
  noteToDelete,
  noteWatcher,
  PASTED_PICTURE,
  parseNote,
  searchNotes,
  slugOf,
  wordCount,
  type Note,
} from './index.ts'
import { until as waitUntil } from '@kothar/core/test-wait'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const until = (check: () => boolean) => waitUntil(check, { tries: 600 })

// The popup's search box.
const search = (view: ExtensionView) => {
  let found: Extract<ExtensionView, { type: 'search' }> | undefined
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    if ((node as { type?: string }).type === 'search') found = node as typeof found
    for (const child of Object.values(node)) walk(child)
  }
  walk(view)
  return found!
}

async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notes-')))
  const sessions: { chatId: string; options: SessionOptions; prompt?: string }[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, options, emit) {
      const session: (typeof sessions)[number] = { chatId: '', options }
      sessions.push(session)
      return {
        prompt(text) {
          session.prompt = text
          emit({ type: 'turn.started' })
        },
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({
    env,
    adapters: [held],
    extensions: [home, createNotesExtension({ pollMs: 50 })],
    machine: sandboxingMachine,
  })
  cleanups.push(async () => {
    await kothar.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  const { core } = kothar
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (message: ClientMessage) => core.handle(message, (m) => messages.push(m))
  const create = (name: string) => {
    handle({ type: 'chat.create', name })
    return core.chats().findLast((c) => c.name === name)!.id
  }
  // Starts a session for the chat and stops it again, returning what it was given.
  const session = (chatId: string, text = 'Hi') => {
    handle({ type: 'chat.send', chatId, text })
    const started = sessions.at(-1)!
    handle({ type: 'chat.interrupt', chatId })
    return started.options
  }
  const rpc = async (token: string, method: string, params: object) => {
    const response = await fetch(`http://127.0.0.1:${kothar.port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    const raw = await response.text()
    if (!raw) throw new Error(`empty ${response.status} for ${method} ${JSON.stringify(params)}`)
    return JSON.parse(raw).result
  }
  const tool = async (chatId: string, name: string, args: object = {}) => {
    handle({ type: 'chat.send', chatId, text: 'Go' })
    const token = sessions.at(-1)!.options.kotharMcp!.token
    const result = await rpc(token, 'tools/call', { name, arguments: args })
    handle({ type: 'chat.interrupt', chatId })
    return { isError: result.isError === true, text: result.content[0].text as string }
  }
  const views = (chatId: string) => messages.filter((m) => m.type === 'extension.panel' && m.chatId === chatId)
  const panel = async (chatId: string, action?: { name: string; value?: unknown }): Promise<ExtensionView> => {
    const seen = views(chatId).length
    const where = { chatId, extension: 'notes', panel: 'notes' }
    handle(
      action
        ? ({ type: 'extension.panel.action', ...where, action } as ClientMessage)
        : { type: 'extension.panel.get', ...where },
    )
    await until(() => views(chatId).length > seen)
    const shown = views(chatId).at(-1)
    if (shown?.type !== 'extension.panel' || !shown.view) throw new Error(shown?.type === 'extension.panel' ? shown.error : 'no view')
    return shown.view
  }
  return { core, garage, sessions, handle, create, session, tool, panel, views, messages }
}

const note = (over: Partial<Note>): Note => ({
  key: 'global:a.md',
  name: 'A',
  description: '',
  scope: 'global',
  spaces: 'all',
  file: 'a.md',
  path: '/g/a.md',
  ...over,
})

it('reads and writes front matter, and names files from the note name', () => {
  expect(slugOf('How to run the tests!')).toBe('how-to-run-the-tests')
  const text = noteText('Tests', 'When: running\nthe suite', '\nRun npm test\n\n')
  expect(text).toBe('---\nname: Tests\ndescription: When: running the suite\n---\n\nRun npm test\n')
  expect(parseNote(text, 'tests.md')).toEqual({ name: 'Tests', description: 'When: running the suite', body: 'Run npm test\n' })
  expect(parseNote('Just text', 'plain.md')).toEqual({ name: 'plain', description: '', body: 'Just text', frontMatter: false })
  // What the editor sends comes back byte for byte, blank lines and all.
  for (const body of ['', '\n\nlead', 'trail\n\n\n', '  spaced  ']) {
    expect(parseNote(noteText('N', '', body, true), 'n.md').body).toBe(body)
  }
})

it('names a new note Untitled, then Untitled 2, within its scope', () => {
  expect(freeName([], 'space')).toBe('Untitled')
  const taken = [note({ key: 's:untitled.md', file: 'untitled.md', scope: 'space' }), note({ key: 'global:untitled-2.md', file: 'untitled-2.md' })]
  expect(freeName(taken, 'space')).toBe('Untitled 2')
  expect(freeName(taken, 'global')).toBe('Untitled')
})

it('searches names and descriptions first, then text, for every word', () => {
  const notes = [note({ key: 'a', name: 'Deploys', description: 'Shipping' }), note({ key: 'b', name: 'Tests' }), note({ key: 'c', name: 'Style' })]
  const bodies: Record<string, string> = { a: 'friday', b: 'how we ship: npm test', c: 'short words' }
  const found = (q: string) => searchNotes(notes, q, (n) => bodies[n.key]!).map((n) => n.name)
  expect(found('ship')).toEqual(['Deploys', 'Tests'])
  expect(found('SHIP npm')).toEqual(['Tests'])
  expect(found('  ')).toEqual(['Deploys', 'Tests', 'Style'])
  expect(found('nothing')).toEqual([])
})

it('puts no notes in any prompt: agents reach the global notes and their space’s with tools only', async () => {
  const { garage, create, session, tool, sessions } = await start()
  const app = create('App')
  const other = create('Other')
  // The old index started "Notes:" and told agents about the note tools. What you can use names them on one line.
  expect(session(app).instructions).not.toMatch(/^Notes:/m)
  const mentions = session(app).instructions.split('\n').filter((line) => line.includes('write_note'))
  expect(mentions).toEqual([expect.stringMatching(/^- Notes \(list_notes, .*write_note/)])

  const saved = await tool(app, 'write_note', { name: 'Run the tests', description: 'Before a PR', body: 'npm test' })
  expect(saved.isError).toBe(false)
  const file = join(garage, 'extensions', 'notes', 'run-the-tests.md')
  expect(readFileSync(file, 'utf8')).toBe(`---\nname: Run the tests\ndescription: Before a PR\nspaces: [${app}]\n---\n\nnpm test\n`)
  expect(JSON.parse(saved.text)).toMatchObject({ saved: { name: 'Run the tests', scope: 'space', path: file }, replaced: false })

  expect(await tool('main', 'write_note', { name: 'Style', body: 'Short words', scope: 'space' })).toMatchObject({ isError: true })
  expect((await tool('main', 'write_note', { name: 'Style', description: 'Prose', body: 'Short words' })).isError).toBe(false)
  const global = join(garage, 'extensions', 'notes', 'style.md')
  expect(existsSync(global)).toBe(true)

  // Saved notes still stay out of every prompt.
  for (const chat of [app, other, 'main']) {
    const { instructions } = session(chat)
    expect(instructions).not.toContain('Run the tests')
    expect(instructions).not.toContain('Style')
  }
  expect(JSON.parse((await tool(app, 'list_notes')).text).map((n: Note) => n.name)).toEqual(['Style', 'Run the tests'])
  expect(JSON.parse((await tool(other, 'list_notes')).text).map((n: Note) => n.name)).toEqual(['Style'])

  // Same name in the same scope replaces it.
  const again = await tool(app, 'write_note', { name: 'run the tests', description: 'Before a PR', body: 'npm run test' })
  expect(JSON.parse(again.text).replaced).toBe(true)

  // A worker reaches its space's notes, and saves into its space.
  const spawned = await tool(app, 'spawn_subagent', { task: 'Look' })
  expect(spawned.isError).toBe(false)
  await until(() => sessions.at(-1)!.prompt === 'Look')
  const worker = JSON.parse(spawned.text).chatId as string
  expect(sessions.at(-1)!.options.instructions).not.toContain('run the tests')
  expect((await tool(worker, 'write_note', { name: 'Found', description: 'x', body: 'y' })).isError).toBe(false)
  expect(existsSync(join(garage, 'extensions', 'notes', 'found.md'))).toBe(true)

  const read = await tool(other, 'read_note', { name: 'style' })
  expect(read.text).toContain('Short words')
  expect((await tool(other, 'read_note', { name: 'Run the tests' })).isError).toBe(true)
})

it('searches notes for an agent, with the matching lines', async () => {
  const { create, tool } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Deploys', description: 'Shipping', body: '# Deploys\nShip on Fridays\nNever on Mondays' })
  await tool(app, 'write_note', { name: 'Style', body: 'Short words', scope: 'global' })
  const hits = JSON.parse((await tool(app, 'search_notes', { query: 'fridays' })).text)
  expect(hits).toEqual([expect.objectContaining({ name: 'Deploys', scope: 'space', lines: ['Ship on Fridays'] })])
  expect(JSON.parse((await tool(app, 'search_notes', { query: 'nope' })).text)).toEqual([])
})

it('opens as a popup with a sidebar entry and keys, not a tab, in every chat', async () => {
  const { create, handle, messages } = await start()
  const app = create('App')
  handle({ type: 'context.get', chatId: app })
  const shown = messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === app)
  expect(shown?.type === 'chat.extensions' && shown.panels).toContainEqual({
    extension: 'notes',
    id: 'notes',
    title: 'Notes',
    icon: 'note',
    placement: 'popup',
    shortcut: 'Mod+Shift+N',
    launcher: true,
  })
})

it('makes, writes, renames and deletes notes from the popup', async () => {
  const { garage, create, panel } = await start()
  const app = create('App')
  const dir = join(garage, 'extensions', 'notes')
  const made = JSON.stringify(await panel(app, { name: 'new', value: 'space' }))
  expect(readFileSync(join(dir, 'untitled.md'), 'utf8')).toBe(`---\nname: Untitled\ndescription: \nspaces: [${app}]\n---\n\n`)
  expect(made).toContain('"type":"editor"')
  // A new note goes straight to the editor, with no form to fill in first.
  expect(made).not.toContain('"key":"rename:')
  expect(made).toContain('"autofocus":true')

  // The editor's text is kept exactly as typed, and an Untitled note takes its first line as its name, keeping its
  // editor (same key) so the cursor stays.
  const named = JSON.stringify(await panel(app, { name: 'write', value: '# Ship it\n\n' }))
  expect(existsSync(join(dir, 'untitled.md'))).toBe(false)
  expect(readFileSync(join(dir, 'ship-it.md'), 'utf8')).toBe(`---\nname: Ship it\ndescription: \nspaces: [${app}]\n---\n\n# Ship it\n\n`)
  expect(named).toContain(`"key":"global:untitled.md","text"`)
  expect(named).toContain('"label":"Ship it"')

  await panel(app, { name: 'rename-open', value: 'Releases' })
  const renamed = JSON.stringify(await panel(app, { name: 'described', value: { description: 'Shipping' } }))
  expect(existsSync(join(dir, 'ship-it.md'))).toBe(false)
  expect(readFileSync(join(dir, 'releases.md'), 'utf8')).toContain(`description: Shipping\nspaces: [${app}]\n---\n\n# Ship it\n\n`)
  expect(renamed).toContain(`"key":"global:releases.md"`)
  expect(renamed).not.toContain('"key":"describe:')
  // Once renamed by hand, its first line no longer names it.
  await panel(app, { name: 'write', value: '# Other\n' })
  expect(existsSync(join(dir, 'releases.md'))).toBe(true)

  await panel(app, { name: 'new', value: 'global' })
  expect(readFileSync(join(garage, 'extensions', 'notes', 'untitled.md'), 'utf8')).not.toContain('spaces:')

  const deleted = JSON.stringify(await panel(app, { name: 'delete', value: `global:releases.md` }))
  expect(existsSync(join(dir, 'releases.md'))).toBe(false)
  expect(deleted).not.toContain('"label":"Releases"')
  expect(deleted).toContain('Deleted “Releases”')
  // Undo brings it back, as it was, and opens it.
  const back = JSON.stringify(await panel(app, { name: 'undo' }))
  expect(readFileSync(join(dir, 'releases.md'), 'utf8')).toContain('# Other\n')
  expect(back).toContain(`"key":"global:releases.md","label":"Releases","selected":true`)
  expect(back).not.toContain('Deleted “')
  // Home has no space: it sees every note, and says where each one shows.
  const home = JSON.stringify(await panel('main'))
  expect(home).not.toContain('This space')
  expect(home).toContain('"text":"Releases","rename":"rename-open","hint":"Shipping')
  expect(home).toContain('"label":"App","variant":"ghost","action":{"name":"sharing"')
})

it('lists notes by search, and opens one in the editor', async () => {
  const { create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Deploys', body: 'Ship on Fridays' })
  await tool(app, 'write_note', { name: 'Style', body: 'Short words', scope: 'global' })
  const all = JSON.stringify(await panel(app))
  // Every note, in one list: no folders to go into.
  expect(all).toContain('"label":"Deploys"')
  expect(all).toContain('"label":"Style"')
  expect(all).not.toContain('"type":"breadcrumb"')
  // The first look opens the note edited last, without taking the keyboard.
  expect(all).toContain(`"key":"global:style.md","label":"Style","selected":true`)
  expect(all).toContain('"autofocus":false')
  await panel(app, { name: 'open', value: `global:deploys.md` })
  const found = JSON.stringify(await panel(app, { name: 'search', value: 'friday' }))
  expect(found).toContain('"label":"Deploys"')
  expect(found).not.toContain('"label":"Style"')
  expect(found).toContain('Nothing matches')
  const opened = JSON.stringify(await panel(app, { name: 'open', value: `global:deploys.md` }))
  expect(opened).toContain('"type":"editor"')
  expect(opened).toContain('"text":"Ship on Fridays\\n"')
  expect(opened).toContain('"selected":true')
})

it('never lets one note overwrite another whose name makes the same file', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  const dir = join(garage, 'extensions', 'notes')
  expect((await tool(app, 'write_note', { name: 'C tests', description: 'C', body: 'make test' })).isError).toBe(false)

  // "C++ tests" makes c-tests.md too: refused, and the C note is untouched.
  const clash = await tool(app, 'write_note', { name: 'C++ tests', description: 'C++', body: 'ctest' })
  expect(clash).toMatchObject({ isError: true })
  expect(clash.text).toContain('"C tests"')
  expect(readFileSync(join(dir, 'c-tests.md'), 'utf8')).toContain('make test')

  // From the popup: renaming the open note in place to the clashing name shows the reason under its heading, and
  // writes nothing.
  await panel(app, { name: 'new', value: 'space' })
  await panel(app, { name: 'write', value: 'ctest' })
  expect(readFileSync(join(dir, 'ctest.md'), 'utf8')).toContain('name: ctest')
  const refused = JSON.stringify(await panel(app, { name: 'rename-open', value: 'C++ tests' }))
  expect(refused).toContain('"rename":"rename-open"')
  expect(refused).toContain('share the file c-tests.md with the note \\"C tests\\"')
  expect(readFileSync(join(dir, 'c-tests.md'), 'utf8')).toContain('make test')
  // Renaming to an existing note's exact name is refused too, rather than replacing it; both notes stay.
  const same = JSON.stringify(await panel(app, { name: 'rename-open', value: 'C tests' }))
  expect(same).toContain('A note named \\"C tests\\" already exists in this space')
  expect(readFileSync(join(dir, 'c-tests.md'), 'utf8')).toContain('make test')
  expect(readFileSync(join(dir, 'ctest.md'), 'utf8')).toContain('ctest')
  // The reason goes with the next action.
  expect(JSON.stringify(await panel(app, { name: 'search', value: '' }))).not.toContain('already exists')

  // Renaming to its own name in other letter case still renames it.
  await panel(app, { name: 'rename-open', value: 'CTEST' })
  expect(readFileSync(join(dir, 'ctest.md'), 'utf8')).toContain('name: CTEST')
})

it('deletes a note by name, from the caller’s space or global notes, asking which when both have the name', async () => {
  const { garage, create, tool, sessions } = await start()
  const app = create('App')
  const other = create('Other')
  // One folder holds both: the space's Tests came first, so the one for all spaces takes a free file.
  const dir = join(garage, 'extensions', 'notes')
  const spaceTests = join(dir, 'tests.md')
  const globalTests = join(dir, 'tests-2.md')
  await tool(app, 'write_note', { name: 'Tests', description: 'x', body: 'space' })
  await tool(app, 'write_note', { name: 'Tests', description: 'x', body: 'global', scope: 'global' })
  await tool(app, 'write_note', { name: 'Deploys', description: 'x', body: 'ship' })

  const both = await tool(app, 'delete_note', { name: 'Tests' })
  expect(both).toMatchObject({ isError: true })
  expect(both.text).toContain('say which with scope')
  expect(existsSync(spaceTests)).toBe(true)
  expect(existsSync(globalTests)).toBe(true)

  const gone = await tool(app, 'delete_note', { name: 'tests', scope: 'space' })
  expect(gone.isError).toBe(false)
  expect(JSON.parse(gone.text)).toMatchObject({ deleted: { name: 'Tests', scope: 'space' } })
  expect(existsSync(spaceTests)).toBe(false)
  expect(existsSync(globalTests)).toBe(true)

  // Another space can't reach this space's notes.
  expect(await tool(other, 'delete_note', { name: 'Deploys' })).toMatchObject({ isError: true })
  expect(existsSync(join(dir, 'deploys.md'))).toBe(true)

  // A worker deletes from its space; Home reaches every note, here only the one for all spaces is left.
  const spawned = await tool(app, 'spawn_subagent', { task: 'Look' })
  await until(() => sessions.at(-1)!.prompt === 'Look')
  const worker = JSON.parse(spawned.text).chatId as string
  expect((await tool(worker, 'delete_note', { name: 'Deploys' })).isError).toBe(false)
  expect(existsSync(join(dir, 'deploys.md'))).toBe(false)
  expect(await tool('main', 'delete_note', { name: 'Tests', scope: 'space' })).toMatchObject({ isError: true })
  expect((await tool('main', 'delete_note', { name: 'Tests' })).isError).toBe(false)
  expect(existsSync(globalTests)).toBe(false)
})

it('picks the note to delete by exact name only, naming the closest note otherwise', () => {
  const notes = [
    note({ key: 'global:c-tests.md', name: 'C tests', file: 'c-tests.md' }),
    note({ key: 's:deploys.md', name: 'Deploys', scope: 'space', spaces: ['s'], file: 'deploys.md' }),
  ]
  expect(noteToDelete(notes, 'c tests').name).toBe('C tests')
  expect(noteToDelete(notes, 'deploys', 'space').name).toBe('Deploys')
  // "C++ tests" shares c-tests.md with "C tests", but isn't its name: refused, and the error names it.
  expect(() => noteToDelete(notes, 'C++ tests')).toThrow('No note named "C++ tests"; the closest is "C tests" (all spaces)')
  expect(() => noteToDelete(notes, 'deploys', 'global')).toThrow(
    'No note named "deploys" in notes for all spaces; the closest is "Deploys" (space)',
  )
  expect(() => noteToDelete(notes, 'Release')).toThrow('No note named "Release"; list_notes lists them')

  // A global and a space note sharing a file but not a name: neither is picked for a third name with that file.
  const shared = [
    note({ key: 'global:c-tests.md', name: 'C tests', file: 'c-tests.md' }),
    note({ key: 's:c-tests.md', name: 'C# tests', scope: 'space', spaces: ['s'], file: 'c-tests.md' }),
  ]
  expect(() => noteToDelete(shared, 'C++ tests')).toThrow('No note named "C++ tests"')
  expect(noteToDelete(shared, 'C# tests').scope).toBe('space')
  expect(noteToDelete(shared, 'c tests').scope).toBe('global')
})

it('never deletes a note whose name only shares the file of the name asked for', async () => {
  const { garage, create, tool } = await start()
  const app = create('App')
  // One folder holds both: the space's note takes a free file.
  const dir = join(garage, 'extensions', 'notes')
  await tool(app, 'write_note', { name: 'C++ tests', description: 'x', body: 'global', scope: 'global' })
  await tool(app, 'write_note', { name: 'C# tests', description: 'x', body: 'space' })

  const refused = await tool(app, 'delete_note', { name: 'C tests' })
  expect(refused).toMatchObject({ isError: true })
  expect(refused.text).toContain('No note named "C tests"; the closest is "C++ tests" (all spaces)')
  expect(existsSync(join(dir, 'c-tests.md'))).toBe(true)
  expect(existsSync(join(dir, 'c-tests-2.md'))).toBe(true)

  // The exact name still deletes, from the scope that has it.
  expect((await tool(app, 'delete_note', { name: 'c# tests' })).isError).toBe(false)
  expect(existsSync(join(dir, 'c-tests-2.md'))).toBe(false)
  expect(existsSync(join(dir, 'c-tests.md'))).toBe(true)
})

it('says there are no notes once, in the main pane with New note, and keeps the search and an empty list', async () => {
  const { create, panel } = await start()
  const app = create('App')
  const view = await panel(app)
  const text = JSON.stringify(view)
  expect(text.split('No notes yet').length - 1).toBe(1)
  expect(text).not.toContain('"empty":"No notes yet"')
  const split = view as Extract<ExtensionView, { type: 'split' }>
  expect(split.main).toMatchObject({ type: 'empty', title: 'No notes yet', action: { label: 'New note', action: { name: 'new', value: 'space' } } })
  expect(JSON.stringify(split.side)).toContain('"type":"search"')
})

it('shows notes changed outside Kothar in an open popup', async () => {
  const { garage, create, panel, views } = await start()
  const app = create('App')
  const shows = (text: string) => views(app).some((m) => m.type === 'extension.panel' && JSON.stringify(m.view).includes(text))
  // The space has no notes folder yet: it's waited for.
  expect(JSON.stringify(await panel(app))).toContain('No notes yet')
  const dir = join(garage, 'extensions', 'notes')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'deploys.md'), noteText('Deploys', 'Shipping', 'ship', false, { spaces: [app] }))
  await until(() => shows('"label":"Deploys"'))

  await panel(app, { name: 'open', value: `global:deploys.md` })
  writeFileSync(join(dir, 'deploys.md'), noteText('Deploys', 'Shipping', 'ship on Fridays', false, { spaces: [app] }))
  await until(() => shows('ship on Fridays'))

  // A note for all spaces shows in the same list.
  const global = join(garage, 'extensions', 'notes')
  mkdirSync(global, { recursive: true })
  writeFileSync(join(global, 'style.md'), noteText('Style', '', 'short'))
  await until(() => shows('"label":"Style"'))

  rmSync(join(dir, 'deploys.md'))
  await until(() => {
    const last = views(app).at(-1)
    return last?.type === 'extension.panel' && !JSON.stringify(last.view).includes('"label":"Deploys"')
  })
})

it('stops watching a space’s notes when told to forget it, and everything on close', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-notes-watch-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const seen: string[] = []
  const watcher = noteWatcher((owner) => seen.push(owner), 20)
  cleanups.push(() => watcher.closeAll())
  mkdirSync(join(dir, 'a'))
  watcher.add(join(dir, 'a'), 'a')
  watcher.add(join(dir, 'b'), 'b')
  writeFileSync(join(dir, 'a', 'x.md'), 'x')
  await until(() => seen.includes('a'))
  // A folder that didn't exist is watched for notes appearing in it.
  mkdirSync(join(dir, 'b'))
  writeFileSync(join(dir, 'b', 'x.md'), 'x')
  await until(() => seen.includes('b'))
  watcher.forget('a')
  seen.length = 0
  writeFileSync(join(dir, 'a', 'y.md'), 'y')
  writeFileSync(join(dir, 'b', 'y.md'), 'y')
  await until(() => seen.includes('b'))
  // real-time: absence check: a change in another folder is not reported
  await new Promise((r) => setTimeout(r, 100))
  expect(seen).not.toContain('a')
})

it('reads [[links]] and #tags from a note, never from code', () => {
  expect(linkTarget('Deploys|ship notes')).toBe('Deploys')
  expect(linkTarget('Deploys#Fridays')).toBe('Deploys')
  const text = '# Heading\nSee [[Deploys|ship]], [[Style]] and [[Deploys#x]]. #todo #12 a#b (#idea) #area/sub\n`[[Not]] #not`\n```\n[[Code]] #code\n```\n'
  expect(linksIn(text)).toEqual(['Deploys', 'Style'])
  expect(tagsIn(text)).toEqual(['todo', 'idea', 'area/sub'])
})

it("resolves a link to this space's note first, by name or file, and finds the notes that link to one", () => {
  const notes = [
    note({ key: 'global:deploys.md', name: 'Deploys', file: 'deploys.md' }),
    note({ key: 's:deploys.md', name: 'Deploys', scope: 'space', spaces: ['s'], file: 'deploys.md' }),
    note({ key: 'global:style-guide.md', name: 'Style guide', file: 'style-guide.md' }),
    note({ key: 's:index.md', name: 'Index', scope: 'space', spaces: ['s'], file: 'index.md' }),
  ]
  expect(resolveLink(notes, 'deploys')?.key).toBe('s:deploys.md')
  expect(resolveLink(notes, 'style-guide')?.key).toBe('global:style-guide.md')
  expect(resolveLink(notes, 'Style Guide')?.key).toBe('global:style-guide.md')
  expect(resolveLink(notes, 'Nope')).toBeUndefined()
  const bodies: Record<string, string> = { 's:index.md': '[[Deploys]] and [[Style guide]]', 'global:deploys.md': '[[Style guide]]' }
  const linking = (key: string) => backlinksOf(notes, notes.find((n) => n.key === key)!, (n) => bodies[n.key] ?? '').map((n) => n.key)
  expect(linking('s:deploys.md')).toEqual(['s:index.md'])
  expect(linking('global:style-guide.md')).toEqual(['global:deploys.md', 's:index.md'])
  expect(linking('global:deploys.md')).toEqual([])
})

it('follows a [[link]] from the editor, making the note if there is none, and lists backlinks', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Index', body: 'See [[Deploys]] and [[Style|style]]' })
  await tool(app, 'write_note', { name: 'Style', body: 'Short words', scope: 'global' })
  await panel(app, { name: 'open', value: `global:index.md` })
  // An existing note opens, and lists Index as linking to it.
  const style = JSON.stringify(await panel(app, { name: 'link', value: 'Style' }))
  expect(style).toContain('"text":"Short words\\n"')
  expect(style).toMatch(/"label":"Linked from".*"label":"Index"/)
  // A missing one is made in this space, empty, and opened.
  const made = JSON.stringify(await panel(app, { name: 'link', value: 'Deploys' }))
  expect(readFileSync(join(garage, 'extensions', 'notes', 'deploys.md'), 'utf8')).toBe(`---\nname: Deploys\ndescription: \nspaces: [${app}]\n---\n\n`)
  expect(made).toContain(`"key":"global:deploys.md"`)
  expect(made).toMatch(/"label":"Linked from".*"label":"Index"/)
  // The editor sends links and tags back as actions.
  expect(made).toContain('"links":"link"')
  expect(made).toContain('"tags":"tag"')
  // Home makes a missing note for all spaces.
  await panel('main', { name: 'link', value: 'Inbox' })
  expect(readFileSync(join(garage, 'extensions', 'notes', 'inbox.md'), 'utf8')).not.toContain('spaces:')
})

it('filters the list by a #tag clicked in the editor, which goes into the search', async () => {
  const { create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Deploys', body: 'Ship #ops #todo' })
  await tool(app, 'write_note', { name: 'Style', body: 'Short #writing', scope: 'global' })
  const all = await panel(app)
  // No row of tags above the list: typing # in the search offers them, each with its count.
  expect(JSON.stringify(all)).not.toContain('"type":"segmented"')
  expect(search(all).suggest?.find((s) => s.prefix === '#')?.options).toEqual([
    { value: 'ops', count: 1 },
    { value: 'todo', count: 1 },
    { value: 'writing', count: 1 },
  ])
  await panel(app, { name: 'open', value: `global:deploys.md` })
  const before = search(await panel(app)).key
  const ops = await panel(app, { name: 'tag', value: 'ops' })
  expect(JSON.stringify(ops)).toContain('"label":"Deploys"')
  expect(JSON.stringify(ops)).not.toContain('"label":"Style"')
  // The search box starts over at the query, with the tag in it.
  expect(search(ops)).toMatchObject({ value: '#ops' })
  expect(search(ops).key).not.toBe(before)
  // A second tag joins the first; the same tag again changes nothing.
  expect(search(await panel(app, { name: 'tag', value: 'todo' })).value).toBe('#todo #ops')
  expect(search(await panel(app, { name: 'tag', value: 'ops' })).value).toBe('#todo #ops')
  // Clearing the search shows every note again.
  expect(JSON.stringify(await panel(app, { name: 'search', value: '' }))).toContain('"label":"Style"')
})

it("adds a note to the space's context from the popup, pasted into its next prompts", async () => {
  const { garage, create, tool, panel, session, handle, messages } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Deploys', body: 'Ship on Fridays' })
  const file = join(garage, 'extensions', 'notes', 'deploys.md')
  const before = JSON.stringify(await panel(app, { name: 'open', value: `global:deploys.md` }))
  expect(before).toContain('"label":"Add to context"')
  expect(session(app).instructions).not.toContain('Ship on Fridays')

  const after = JSON.stringify(await panel(app, { name: 'context', value: `global:deploys.md` }))
  expect(after).toMatch(/"label":"In context","disabled":true/)
  handle({ type: 'context.get', chatId: app })
  const context = messages.findLast((m) => m.type === 'chat.context' && m.chatId === app)
  expect(context?.type === 'chat.context' && context.items.map((i) => i.path)).toContain(realpathSync(file))
  expect(session(app).instructions).toContain('Ship on Fridays')

  // Home keeps no files, so it has no such button.
  await tool('main', 'write_note', { name: 'Style', body: 'Short' })
  expect(JSON.stringify(await panel('main', { name: 'open', value: 'global:style.md' }))).not.toContain('to context')
})

it('keeps what Kothar does not use when it saves a file: other front matter, no front matter, the file name', () => {
  const obsidian = '---\ntags:\n  - work\n  - ops\naliases: [Ship]\n---\nBody\n'
  const parsed = parseNote(obsidian, 'Projects/Deploy plan.md')
  expect(parsed).toMatchObject({ name: 'Deploy plan', description: '', body: 'Body\n', extra: ['tags:', '  - work', '  - ops', 'aliases: [Ship]'], noName: true, noDescription: true, tight: true })
  // Saved as it was read, it comes back byte for byte.
  expect(noteText(parsed.name, parsed.description, parsed.body, true, parsed)).toBe(obsidian)
  expect(frontMatterTags(parsed.extra)).toEqual(['work', 'ops'])
  expect(frontMatterTags(['tags: [a, "#b"]'])).toEqual(['a', 'b'])
  // A pin is a front matter line of its own.
  expect(parseNote(noteText('A', '', 'x', true, { pinned: true }), 'a.md')).toMatchObject({ name: 'A', pinned: true, body: 'x' })
  // Nothing to put in front matter: the body alone.
  expect(noteText('Plain', '', 'Just text', true, { noName: true, noDescription: true })).toBe('Just text')
})

it('reads notes in sub-folders, and saves a note in its own file and folder', async () => {
  const { garage, create, panel, tool } = await start()
  const app = create('App')
  // Written in the space's folder from before sharing: they move into the one folder, shared with the space.
  const legacy = join(garage, 'chats', app, 'notes')
  const dir = join(garage, 'extensions', 'notes')
  mkdirSync(join(legacy, 'Projects'), { recursive: true })
  writeFileSync(join(legacy, 'Projects', 'Kothar Plan.md'), 'Ship notes\n')
  writeFileSync(join(legacy, 'Projects', 'tagged.md'), '---\ntags: [ops]\n---\n\nRun it\n')
  const all = JSON.stringify(await panel(app))
  expect(all).toContain(`"key":"global:Projects/Kothar Plan.md","label":"Kothar Plan"`)
  // The row shows where the note shows and a time; its folder shows on hover.
  expect(all).toMatch(/"label":"Kothar Plan",[^{]*"action":\{[^}]*\},"detail":"App · [^"·]*","hint":"In Projects"/)
  // Front matter tags count as tags.
  expect(all).toContain('"suggest":[{"prefix":"#","options":[{"value":"ops","count":1}]}')
  await panel(app, { name: 'open', value: `global:Projects/Kothar Plan.md` })
  await panel(app, { name: 'write', value: 'Ship notes today\n' })
  // Same file, with only the spaces line it got when it moved: the file still names it.
  expect(readFileSync(join(dir, 'Projects', 'Kothar Plan.md'), 'utf8')).toBe(`---\nspaces: [${app}]\n---\n\nShip notes today\n`)
  // An agent's write to the same name replaces it in place too.
  await tool(app, 'write_note', { name: 'Kothar Plan', body: 'From the agent' })
  expect(readFileSync(join(dir, 'Projects', 'Kothar Plan.md'), 'utf8')).toBe(`---\nspaces: [${app}]\n---\n\nFrom the agent\n`)
  expect((await tool(app, 'read_note', { name: 'kothar plan' })).text).toContain('From the agent')
  // Renamed, it gets a file from its new name, in the same folder.
  await panel(app, { name: 'rename-open', value: 'Roadmap' })
  expect(readFileSync(join(dir, 'Projects', 'roadmap.md'), 'utf8')).toBe(`---\nname: Roadmap\nspaces: [${app}]\n---\n\nFrom the agent\n`)
  expect(existsSync(join(dir, 'Projects', 'Kothar Plan.md'))).toBe(false)
})

it('points links at a renamed note in every note that sees it, never in code or at another note of that name', async () => {
  expect(relink('[[Old]] [[old|alias]] [[Old#Part]] `[[Old]]` [[Other]]', (t) => t.toLowerCase() === 'old', 'New')).toBe(
    '[[New]] [[New|alias]] [[New#Part]] `[[Old]]` [[Other]]',
  )
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  const other = create('Other')
  await tool(app, 'write_note', { name: 'Style', body: 'Short words. See [[Style]].', scope: 'global' })
  await tool(app, 'write_note', { name: 'Index', body: 'Read [[Style|the style]] and [[Style#Words]]\n```\n[[Style]]\n```' })
  await tool(other, 'write_note', { name: 'Links', body: 'Also [[style]]' })
  // A space with its own note named Style keeps its links pointing there.
  const third = create('Third')
  await tool(third, 'write_note', { name: 'Style', body: 'Ours' })
  await tool(third, 'write_note', { name: 'Uses', body: '[[Style]]' })
  await panel(app, { name: 'open', value: 'global:style.md' })
  const shown = JSON.stringify(await panel(app, { name: 'rename-open', value: 'Writing style' }))
  expect(shown).toContain('Updated links in 2 notes')
  expect(readFileSync(join(garage, 'extensions', 'notes', 'index.md'), 'utf8')).toContain(
    'Read [[Writing style|the style]] and [[Writing style#Words]]\n```\n[[Style]]\n```',
  )
  expect(readFileSync(join(garage, 'extensions', 'notes', 'links.md'), 'utf8')).toContain('Also [[Writing style]]')
  expect(readFileSync(join(garage, 'extensions', 'notes', 'uses.md'), 'utf8')).toContain('[[Style]]')
  // Its own link to itself follows too.
  expect(readFileSync(join(garage, 'extensions', 'notes', 'writing-style.md'), 'utf8')).toContain('See [[Writing style]].')
})

it('pins notes on top, sorts by edited, made or title, and moves a note between global and the space', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  for (const name of ['Note 10', 'Note 2', 'Alpha']) {
    await tool(app, 'write_note', { name, body: name })
    // real-time: spaces out file timestamps, which the sort reads
    await new Promise((r) => setTimeout(r, 15))
  }
  const labels = (view: ExtensionView, list: string) => {
    const found: string[] = []
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return
      const n = node as { type?: string; label?: string; items?: { label: string }[] }
      if (n.type === 'list' && n.label === list) found.push(...n.items!.map((i) => i.label))
      for (const child of Object.values(node)) walk(child)
    }
    walk(view)
    return found
  }
  // Last changed first out of the box.
  expect(labels(await panel(app), 'Notes')).toEqual(['Alpha', 'Note 2', 'Note 10'])
  // The order picked in the ⋯ menu before the sort control still counts until another is picked.
  mkdirSync(join(garage, 'extensions', 'notes'), { recursive: true })
  writeFileSync(join(garage, 'extensions', 'notes', '.prefs.json'), '{"sort":"title"}')
  expect(JSON.stringify(await panel(app))).toContain('"type":"sort","value":"title","direction":"asc"')
  expect(labels(await panel(app, { name: 'sort-notes', value: { by: 'title', direction: 'asc' } }), 'Notes')).toEqual(['Alpha', 'Note 2', 'Note 10'])
  expect(labels(await panel(app, { name: 'sort-notes', value: { by: 'title', direction: 'desc' } }), 'Notes')).toEqual(['Note 10', 'Note 2', 'Alpha'])
  expect(labels(await panel(app, { name: 'sort-notes', value: { by: 'edited', direction: 'asc' } }), 'Notes')).toEqual(['Note 10', 'Note 2', 'Alpha'])
  // The order is kept for every chat, in a hidden file that isn't a note.
  expect(JSON.parse(readFileSync(join(garage, 'extensions', 'notes', '.list-sort.json'), 'utf8'))).toEqual({ notes: { by: 'edited', direction: 'asc' } })
  await panel(app, { name: 'sort-notes', value: { by: 'title', direction: 'asc' } })
  const pinned = await panel(app, { name: 'pin', value: `global:note-10.md` })
  expect(labels(pinned, 'Pinned')).toEqual(['Note 10'])
  expect(labels(pinned, 'Notes')).toEqual(['Alpha', 'Note 2'])
  expect(readFileSync(join(garage, 'extensions', 'notes', 'note-10.md'), 'utf8')).toContain('pinned: true')

  await panel(app, { name: 'open', value: `global:alpha.md` })
  await panel(app, { name: 'sharing', value: `global:alpha.md` })
  await panel(app, { name: 'share', value: 'all' })
  const moved = JSON.stringify(await panel(app, { name: 'shared' }))
  // The same file; only the spaces it shows in changed, and its row says so.
  expect(readFileSync(join(garage, 'extensions', 'notes', 'alpha.md'), 'utf8')).not.toContain('spaces:')
  expect(moved).toContain('"label":"All spaces","variant":"ghost","action":{"name":"sharing"')
  expect(moved).toMatch(/"label":"Alpha"[^}]*\}[^}]*"detail":"All spaces"/)
})

it('keeps a version changed outside Kothar while the user typed as a note of its own', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Plan', body: 'one' })
  await panel(app, { name: 'open', value: `global:plan.md` })
  const file = join(garage, 'extensions', 'notes', 'plan.md')
  // Written by another app before Kothar looked again; then the editor saves what the user typed.
  writeFileSync(file, noteText('Plan', '', 'one, edited elsewhere', false, { spaces: [app] }))
  const shown = JSON.stringify(await panel(app, { name: 'write', value: 'one, typed here\n' }))
  expect(readFileSync(file, 'utf8')).toContain('one, typed here')
  expect(readFileSync(join(garage, 'extensions', 'notes', 'plan-changed-outside.md'), 'utf8')).toContain('one, edited elsewhere')
  expect(shown).toContain('changed outside Kothar while you typed')
  // A change the editor was shown is no conflict: saving over it makes no copy.
  writeFileSync(file, noteText('Plan', '', 'agent text', false, { spaces: [app] }))
  await panel(app)
  await panel(app, { name: 'write', value: 'agent text, then mine\n' })
  expect(existsSync(join(garage, 'extensions', 'notes', 'plan-changed-outside-2.md'))).toBe(false)
})

it('imports a folder of Markdown notes with their sub-folders and pictures, skipping what is already there', async () => {
  const { garage, create, panel } = await start()
  const app = create('App')
  const vault = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-vault-')))
  cleanups.push(() => rmSync(vault, { recursive: true, force: true }))
  mkdirSync(join(vault, 'Daily'))
  mkdirSync(join(vault, '.obsidian'))
  writeFileSync(join(vault, 'Home.md'), '# Home\n[[Daily/Monday]]\n')
  writeFileSync(join(vault, 'Daily', 'Monday.md'), 'Standup\n')
  writeFileSync(join(vault, 'Daily', 'shot.png'), 'png')
  writeFileSync(join(vault, '.obsidian', 'app.json'), '{}')
  writeFileSync(join(vault, 'notes.txt'), 'not a note')
  const shown = JSON.stringify(await panel(app, { name: 'import', value: { path: vault } }))
  expect(shown).toContain('Imported 2 notes and 1 picture or file')
  const dir = join(garage, 'extensions', 'notes')
  // Imported into a space, the notes are shared with that space.
  expect(readFileSync(join(dir, 'Home.md'), 'utf8')).toBe(`---\nspaces: [${app}]\n---\n\n# Home\n[[Daily/Monday]]\n`)
  expect(existsSync(join(dir, 'Daily', 'shot.png'))).toBe(true)
  expect(existsSync(join(dir, '.obsidian'))).toBe(false)
  expect(existsSync(join(dir, 'notes.txt'))).toBe(false)
  expect(shown).toContain('"label":"Monday"')
  // Again: the same pictures are skipped; notes (changed by the spaces line) come in beside them.
  writeFileSync(join(vault, 'Home.md'), '# Home, changed\n')
  expect(JSON.stringify(await panel(app, { name: 'import', value: vault }))).toContain('Imported 2 notes; 1 already here')
  expect(readFileSync(join(dir, 'Home 2.md'), 'utf8')).toBe(`---\nspaces: [${app}]\n---\n\n# Home, changed\n`)
  // A missing folder or the notes folder itself is refused, with the reason shown.
  expect(JSON.stringify(await panel(app, { name: 'import', value: join(vault, 'nope') }))).toContain('No folder at')
  expect(JSON.stringify(await panel(app, { name: 'import', value: dir }))).toContain('Pick a folder outside the notes folder')
})

it('finds notes by letters in order and by text with a snippet, and offers to make a note named as typed', async () => {
  expect(fuzzyMatches('Groceries', 'grcs')).toBe(true)
  expect(fuzzyMatches('Groceries', 'scrg')).toBe(false)
  expect(snippetOf('first\nwe ship on fridays only', 'FRIDAYS')).toBe('we ship on fridays only')
  const { create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Groceries', body: 'milk' })
  await tool(app, 'write_note', { name: 'Deploys', body: 'Ship on Fridays' })
  const fuzzy = JSON.stringify(await panel(app, { name: 'search', value: 'grcs' }))
  expect(fuzzy).toContain('"label":"Groceries"')
  // The letters it matched by are highlighted.
  expect(fuzzy).toContain('"marks":[[0,1],[1,2],[3,4],[8,9]]')
  expect(fuzzy).toContain('"label":"New note “grcs”","variant":"primary"')
  expect(fuzzy).toContain('"label":"New note","variant":"normal"')
  const text = JSON.stringify(await panel(app, { name: 'search', value: 'fridays' }))
  // The line it matched shows under its name, the words highlighted.
  expect(text).toContain('"excerpt":{"text":"Ship on Fridays","marks":[[8,15]]}')
  // Nothing matches: making it is the main button.
  const none = JSON.stringify(await panel(app, { name: 'search', value: 'Trip ideas' }))
  expect(none).toContain('"label":"New note “Trip ideas”","variant":"primary"')
  const made = JSON.stringify(await panel(app, { name: 'create', value: { name: 'Trip ideas', scope: 'space' } }))
  expect(made).toContain(`"key":"global:trip-ideas.md","label":"Trip ideas","selected":true`)
  expect(made).toContain('"value":""')
})

it('names a note from its first line, and counts words', () => {
  expect(titleFrom('\n# **Trip** to [[Lisbon|Lisboa]]\nmore')).toBe('Trip to Lisboa')
  expect(titleFrom('- [ ] buy milk')).toBe('buy milk')
  expect(titleFrom('a/b: c')).toBe('a b c')
  expect(titleFrom('word '.repeat(30)).length).toBeLessThanOrEqual(60)
  expect(wordCount('# Hello, world — it’s **two** things')).toBe(5)
})

it('opens the best match on Enter in the search box, or makes the note typed, and offers note names to [[', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Groceries', body: 'milk' })
  await tool(app, 'write_note', { name: 'Deploys', body: 'Ship' })
  const best = JSON.stringify(await panel(app, { name: 'go', value: 'grc' }))
  expect(best).toContain(`"key":"global:groceries.md","label":"Groceries","selected":true`)
  expect(best).toContain('"submit":"go"')
  // The editor offers the other notes' names.
  expect(best).toContain('"completions":["Deploys"]')
  await panel(app, { name: 'go', value: 'Packing list' })
  expect(existsSync(join(garage, 'extensions', 'notes', 'packing-list.md'))).toBe(true)
})

it('lists the notes that name a note without linking it', () => {
  const notes = [
    note({ key: 'a', name: 'Deploys' }),
    note({ key: 'b', name: 'Plan' }),
    note({ key: 'c', name: 'Linked' }),
    note({ key: 'd', name: 'Code' }),
    note({ key: 'e', name: 'Word' }),
  ]
  const bodies: Record<string, string> = {
    a: '',
    b: 'Before deploys (Fridays)',
    c: 'See [[Deploys]] and deploys',
    d: '`deploys` in code',
    e: 'redeploys is another word',
  }
  expect(mentionsOf(notes, notes[0]!, (n) => bodies[n.key]!).map((n) => n.key)).toEqual(['b'])
  expect(mentionsOf([note({ key: 'x', name: 'Go' }), note({ key: 'y', name: 'Y' })], note({ key: 'x', name: 'Go' }), () => 'go go')).toEqual([])
})

it('reads headings outside code, finds words and letters to highlight, and the pictures a note shows', () => {
  expect(headingsIn('# One\ntext\n```\n# not\n```\n## Two [[Link|shown]] ##\n####### seven\n#tag')).toEqual([
    { level: 1, text: 'One', line: 1 },
    { level: 2, text: 'Two shown', line: 6 },
  ])
  expect(wordRanges('Ship on fridays, Friday', 'FRIDAY ship')).toEqual([[0, 4], [8, 14], [17, 23]])
  expect(fuzzyRanges('Groceries', 'grcs')).toEqual([[0, 1], [1, 2], [3, 4], [8, 9]])
  expect(fuzzyRanges('Groceries', 'zz')).toEqual([])
  expect(attachmentsIn('![a](attachments/a.png) ![b](<attachments/b%20c.png>) ![x](../attachments/x.png) `![c](attachments/c.png)` ![d](attachments/../d.png)')).toEqual([
    'attachments/a.png',
    'attachments/b c.png',
  ])
})

it('links the first mention of a name, keeping how it was written, never in code, links or URLs', () => {
  expect(linkMention('About Deploys and deploys', 'Deploys')).toBe('About [[Deploys]] and deploys')
  expect(linkMention('the deploys list', 'Deploys')).toBe('the [[Deploys|deploys]] list')
  expect(linkMention('`deploys` [[Other|deploys]] [deploys](https://x/deploys) https://x/deploys then deploys', 'Deploys')).toBe(
    '`deploys` [[Other|deploys]] [deploys](https://x/deploys) https://x/deploys then [[Deploys|deploys]]',
  )
  expect(linkMention('redeploys', 'Deploys')).toBe('redeploys')
  expect(linkMention('a (C++) b', 'C++')).toBe('a ([[C++]]) b')
})

it("opens with the search box focused, or the editor for a note opened to type in; the editor reads the note's pictures", async () => {
  const { create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Plan', body: 'one' })
  const first = await panel(app)
  const find = (view: ExtensionView, type: string): any => JSON.parse(JSON.stringify(view), (_k, v) => v).side.children.find((c: any) => c.type === type) ?? findDeep(view, type)
  const findDeep = (view: unknown, type: string): any => {
    if (!view || typeof view !== 'object') return undefined
    if ((view as { type?: string }).type === type) return view
    for (const v of Object.values(view)) {
      const found = findDeep(v, type)
      if (found) return found
    }
  }
  // The note last edited is open, but quietly: the keyboard goes to search.
  expect(find(first, 'search').autofocus).toBe(true)
  expect(findDeep(first, 'editor')).toMatchObject({ autofocus: false, keep: 'keep', paste: 'picture', files: expect.stringMatching(/notes$/) })
  const opened = await panel(app, { name: 'open', value: `global:plan.md` })
  expect(find(opened, 'search').autofocus).toBe(false)
  expect(findDeep(opened, 'editor').autofocus).toBe(true)
})

it('"Keep mine" keeps the other version as a note of its own before the editor saves over it', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Plan', body: 'one' })
  await panel(app, { name: 'open', value: `global:plan.md` })
  const file = join(garage, 'extensions', 'notes', 'plan.md')
  // The editor was shown the agent's text over unsent typing; the user keeps theirs.
  writeFileSync(file, noteText('Plan', '', 'agent text', false, { spaces: [app] }))
  await panel(app)
  const kept = JSON.stringify(await panel(app, { name: 'keep', value: 'agent text' }))
  await panel(app, { name: 'write', value: 'my text' })
  expect(readFileSync(file, 'utf8')).toContain('my text')
  expect(readFileSync(join(garage, 'extensions', 'notes', 'plan-changed-outside.md'), 'utf8')).toContain('agent text')
  expect(kept).toContain('That version is kept as “Plan (changed outside)”')
  // Only one copy: the write that follows isn't taken for another conflict.
  expect(existsSync(join(garage, 'extensions', 'notes', 'plan-changed-outside-2.md'))).toBe(false)
})

it('saves a pasted picture beside the note, never over another or outside attachments/, and moves pictures with a note', async () => {
  const { garage, create, tool, panel, messages } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Plan', body: 'one' })
  await panel(app, { name: 'open', value: `global:plan.md` })
  const dir = join(garage, 'extensions', 'notes')
  const png = Buffer.from([137, 80, 78, 71]).toString('base64')
  await panel(app, { name: 'picture', value: { path: 'attachments/pasted-1.png', mimeType: 'image/png', data: png } })
  expect(readFileSync(join(dir, 'attachments', 'pasted-1.png'))).toEqual(Buffer.from([137, 80, 78, 71]))
  // Not over one that's there.
  const again = JSON.stringify(await panel(app, { name: 'picture', value: { path: 'attachments/pasted-1.png', mimeType: 'image/png', data: Buffer.from('x').toString('base64') } }))
  expect(again).toContain('already there')
  expect(readFileSync(join(dir, 'attachments', 'pasted-1.png'))).toEqual(Buffer.from([137, 80, 78, 71]))
  // Nowhere but attachments/, and only pictures.
  for (const path of ['../x.png', 'attachments/../../x.png', 'attachments/a b.png', 'attachments/x.svg', 'attachments/sub/x.png', 'x.png']) {
    expect(PASTED_PICTURE.test(path), path).toBe(false)
    await panel(app, { name: 'picture', value: { path, mimeType: 'image/png', data: png } })
  }
  expect(messages.filter((m) => m.type === 'error' || (m.type === 'extension.panel' && m.error)).length).toBeGreaterThan(0)
  for (const path of ['x.png', 'notes/x.png', 'attachments/x.svg']) expect(existsSync(join(garage, 'chats', app, path)), path).toBe(false)
  expect(existsSync(join(dir, 'x.png'))).toBe(false)
  // Shared with every space, the note keeps its pictures: they're in the same folder.
  await panel(app, { name: 'write', value: 'one\n\n![](attachments/pasted-1.png)\n' })
  await panel(app, { name: 'sharing', value: `global:plan.md` })
  await panel(app, { name: 'share', value: 'all' })
  expect(existsSync(join(garage, 'extensions', 'notes', 'attachments', 'pasted-1.png'))).toBe(true)
  expect(readFileSync(join(dir, 'plan.md'), 'utf8')).not.toContain('spaces:')
})

it('shows an outline for a note with headings, which jumps the editor, and links a mention in one click', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Deploys', body: '# Deploys\n\n## Before\n\ntext\n\n## After\n\nmore' })
  await tool(app, 'write_note', { name: 'Plan', body: 'Check deploys first' })
  const open = JSON.stringify(await panel(app, { name: 'open', value: `global:deploys.md` }))
  expect(open).toContain('"type":"card","title":"Outline"')
  expect(open).toContain('"label":"\u2003After","action":{"name":"jump","value":7}')
  const jumped = JSON.stringify(await panel(app, { name: 'jump', value: 7 }))
  expect(jumped).toMatch(/"jump":\{"key":"[^"]+","line":7\}/)
  // A short note has none.
  expect(JSON.stringify(await panel(app, { name: 'open', value: `global:plan.md` }))).not.toContain('"title":"Outline"')
  const back = JSON.stringify(await panel(app, { name: 'open', value: `global:deploys.md` }))
  expect(back).toContain('"button":{"label":"Link","action":{"name":"link-mention","value":"global:plan.md"}')
  const linked = JSON.stringify(await panel(app, { name: 'link-mention', value: `global:plan.md` }))
  expect(readFileSync(join(garage, 'extensions', 'notes', 'plan.md'), 'utf8')).toContain('Check [[Deploys|deploys]] first')
  // It's a backlink now, no longer a mention.
  expect(linked).toContain('"title":"Linked from"')
  expect(linked).not.toContain('"title":"Mentioned in"')
})

// Every view in a tree, depth first.
const viewsIn = (view: ExtensionView): ExtensionView[] => {
  const kids =
    view.type === 'stack' || view.type === 'row'
      ? view.children
      : view.type === 'card'
        ? view.children
        : view.type === 'split'
          ? [view.side, view.main]
          : []
  return [view, ...kids.flatMap(viewsIn)]
}

it('keeps the popup quiet: New note and Today and Actions for the rest, a note headed by its name and a ⋯ menu', async () => {
  const { create, tool, panel } = await start()
  const app = create('App')
  await tool(app, 'write_note', { name: 'Deploys', description: 'How we ship', body: 'Ship on Fridays #ops' })
  const list = viewsIn((await panel(app)) as ExtensionView)
  const side = list.find((v) => v.type === 'split')
  const sideViews = side?.type === 'split' ? viewsIn(side.side) : []
  const buttons = sideViews.filter((v) => v.type === 'button').map((v) => v.type === 'button' && v.label)
  expect(buttons).toEqual(['New note', 'Today'])
  expect(sideViews.filter((v) => v.type === 'segmented')).toHaveLength(0)
  expect(sideViews.filter((v) => v.type === 'menu')).toHaveLength(0)
  const menus = sideViews.filter((v) => v.type === 'actions')
  expect(menus).toHaveLength(1)
  const labels = menus[0]!.type === 'actions' ? menus[0]!.items.map((i) => ('label' in i ? i.label : '—')) : []
  expect(labels).toEqual(['New note for all spaces', '—', 'Import folder…', 'Import from path…', 'Show folder'])
  // The order is the sort control's, beside the search box, as in every library popup.
  const sort = sideViews.find((v) => v.type === 'sort')
  expect(sort?.type === 'sort' && [sort.value, sort.direction, sort.options.map((o) => o.label)]).toEqual(['edited', 'desc', ['Name', 'Created', 'Last changed']])

  const open = viewsIn((await panel(app, { name: 'open', value: `global:deploys.md` })) as ExtensionView)
  // No badges or always-on metadata: where it's kept, when edited and how long show on hovering the name.
  expect(open.some((v) => v.type === 'badge')).toBe(false)
  const name = open.find((v) => v.type === 'heading' && v.text === 'Deploys')
  expect(name?.type === 'heading' && name.hint).toMatch(/^How we ship\nEdited .* · 4 words$/)
  // Where it shows is a button beside the name, which opens the list of spaces to share it with.
  expect(open.find((v) => v.type === 'button' && v.label === 'This space')).toMatchObject({ action: { name: 'sharing', value: 'global:deploys.md' } })
  const noteMenu = open.find((v) => v.type === 'menu' && v.label === 'More for Deploys')
  expect(noteMenu?.type === 'menu' && noteMenu.items.map((i) => ('label' in i ? i.label : '—'))).toEqual([
    'Add to context',
    'Pin',
    'Rename',
    'Edit description…',
    'Show in Finder',
    '—',
    'Delete',
  ])
})

describe('the note list', () => {
  const list = (view: ExtensionView, label: string) => {
    const found: { key: string; label: string; detail?: string; badges?: unknown; selected?: boolean }[] = []
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return
      const n = node as { type?: string; label?: string; items?: typeof found }
      if (n.type === 'list' && n.label === label) found.push(...n.items!)
      for (const child of Object.values(node)) walk(child)
    }
    walk(view)
    return found
  }
  // The side list's group headings, in order, as "label count".
  const groups = (view: ExtensionView) => {
    if (view.type !== 'split') return []
    const side = view.side.type === 'stack' ? view.side.children : []
    return side.flatMap((child) =>
      child.type === 'row' && child.children.length === 2 && child.children.every((c) => c.type === 'text' && c.tone === 'muted' && c.small)
        ? [child.children.map((c) => (c.type === 'text' ? c.text : '')).join(' ')]
        : [],
    )
  }
  const sorted = (view: ExtensionView) => JSON.stringify(view).match(/"type":"sort","value":"(\w+)","direction":"(\w+)"/)?.slice(1)

  async function threeSpaces() {
    const t = await start()
    const app = t.create('App')
    const docs = t.create('Docs')
    t.create('Empty')
    await t.tool(app, 'write_note', { name: 'Deploys', body: 'Ship on Fridays #ops' })
    // real-time: spaces out file timestamps, which the sort reads
    await new Promise((r) => setTimeout(r, 15))
    await t.tool(docs, 'write_note', { name: 'Glossary', body: 'See [[Tone]] #writing #ops' })
    // real-time: spaces out file timestamps, which the sort reads
    await new Promise((r) => setTimeout(r, 15))
    await t.tool(docs, 'write_note', { name: 'Tone', body: 'Plain words' })
    // real-time: spaces out file timestamps, which the sort reads
    await new Promise((r) => setTimeout(r, 15))
    await t.tool(app, 'write_note', { name: 'Style', body: 'Short words #writing', scope: 'global' })
    return { ...t, app, docs }
  }

  it('lists every note in one list, with no folders, in a space, a subagent and Home, each row saying where it shows', async () => {
    const { app, panel, tool, sessions } = await threeSpaces()
    let view = await panel(app)
    expect(JSON.stringify(view)).not.toContain('"type":"breadcrumb"')
    expect(list(view, 'Folders')).toEqual([])
    expect(groups(view)).toEqual([])
    // Last changed first, out of the box.
    expect(sorted(view)).toEqual(['edited', 'desc'])
    expect(list(view, 'Notes').map((i) => `${i.label}: ${i.detail?.split(' · ')[0]}`)).toEqual(['Style: All spaces', 'Tone: Docs', 'Glossary: Docs', 'Deploys: App'])

    const spawned = await tool(app, 'spawn_subagent', { task: 'Look' })
    await until(() => sessions.at(-1)!.prompt === 'Look')
    const worker = JSON.parse(spawned.text).chatId as string
    expect(list(await panel(worker), 'Notes')).toHaveLength(4)
    view = await panel('main')
    expect(list(view, 'Notes')).toHaveLength(4)
    // A new note from Home is for every space; from a space, for that space.
    expect(JSON.stringify(view)).toContain('"label":"New note","variant":"primary","action":{"name":"new","value":"global"}')
  })

  it('names every space a note is shared with on its row', async () => {
    const { app, docs, panel } = await threeSpaces()
    await panel(app, { name: 'open', value: 'global:tone.md' })
    await panel(app, { name: 'sharing', value: 'global:tone.md' })
    await panel(app, { name: 'share', value: app })
    const view = await panel(app, { name: 'shared' })
    expect(list(view, 'Notes').find((i) => i.label === 'Tone')!.detail?.split(' · ').slice(0, 2)).toEqual(['App', 'Docs'])
    expect(docs).toBeTruthy()
  })

  it('sorts by name and by when a note was made or changed, and remembers the order picked', async () => {
    const { garage, app, panel } = await threeSpaces()
    let view = await panel(app, { name: 'sort-notes', value: { by: 'title', direction: 'asc' } })
    expect(list(view, 'Notes').map((i) => i.label)).toEqual(['Deploys', 'Glossary', 'Style', 'Tone'])
    // Sorted by name, the row says only where the note shows.
    expect(list(view, 'Notes')[0]!.detail).toBe('App')
    view = await panel(app, { name: 'sort-notes', value: { by: 'created', direction: 'asc' } })
    expect(list(view, 'Notes').map((i) => i.label)).toEqual(['Deploys', 'Glossary', 'Tone', 'Style'])
    expect(JSON.parse(readFileSync(join(garage, 'extensions', 'notes', '.list-sort.json'), 'utf8'))).toEqual({ notes: { by: 'created', direction: 'asc' } })
    // Another chat sees the same order.
    expect(sorted(await panel('main'))).toEqual(['created', 'asc'])
  })

  it('narrows by #tag and in:space from the search, with words matching tags and spaces too', async () => {
    const { app, docs, panel } = await threeSpaces()
    // Glossary shows in App too, and Deploys in no space.
    await panel(app, { name: 'open', value: 'global:glossary.md' })
    await panel(app, { name: 'sharing', value: 'global:glossary.md' })
    await panel(app, { name: 'share', value: app })
    await panel(app, { name: 'open', value: 'global:deploys.md' })
    await panel(app, { name: 'sharing', value: 'global:deploys.md' })
    await panel(app, { name: 'share', value: app })
    await panel(app, { name: 'shared' })
    const labels = async (query: string) => list(await panel(app, { name: 'search', value: query }), 'Notes').map((i) => i.label).sort()
    expect(await labels('#ops')).toEqual(['Deploys', 'Glossary'])
    expect(await labels('#ops #writing')).toEqual(['Glossary'])
    // in:<space> is what shows there: shared with it, or with every space.
    expect(await labels('in:docs')).toEqual(['Glossary', 'Style', 'Tone'])
    expect(await labels('in:app')).toEqual(['Glossary', 'Style'])
    expect(await labels('in:all')).toEqual(['Style'])
    expect(await labels('in:none')).toEqual(['Deploys'])
    expect(await labels('in:app #writing')).toEqual(['Glossary', 'Style'])
    expect(await labels('in:app in:docs')).toEqual(['Glossary', 'Style'])
    // Plain words find a note by its tags and by the spaces it shows in, besides its name and text.
    expect(await labels('writing')).toEqual(['Glossary', 'Style'])
    expect(await labels('docs')).toEqual(['Glossary', 'Tone'])
    expect(await labels('in:docs plain')).toEqual(['Tone'])
    const view = await panel(app, { name: 'search', value: 'in:docs' })
    // A filter alone keeps the order picked; nothing matching says so.
    expect(sorted(view)).toEqual(['edited', 'desc'])
    expect(JSON.stringify(await panel(app, { name: 'search', value: '#nothing' }))).toContain('"empty":"Nothing matches"')
    expect(docs).toBeTruthy()
  })

  it('offers tags and places to filter by, with counts, and Enter opens the best match of a filtered search', async () => {
    const { app, panel } = await threeSpaces()
    const view = await panel(app)
    const parsed = search(view).suggest!
    // Tags, most used first; places with notes: All spaces, each space by name, Not shared (none here). Empty has none.
    expect(parsed.find((s) => s.prefix === '#')!.options.map((o) => `${o.value} ${o.count}`)).toEqual(['ops 2', 'writing 2'])
    expect(parsed.find((s) => s.prefix === 'in:')!.options.map((o) => `${o.value}:${o.label} ${o.count}`)).toEqual(['all:All spaces 1', 'app:App 2', 'docs:Docs 3'])
    expect(JSON.stringify(view)).toContain('"placeholder":"Search, #tag, in:space"')
    const opened = await panel(app, { name: 'go', value: 'in:docs #ops' })
    expect(list(opened, 'Notes').find((i) => i.selected)?.label).toBe('Glossary')
  })

  it('reads an order saved as Tags or Spaces, which are gone, as Last changed', async () => {
    const { garage, app, panel } = await threeSpaces()
    writeFileSync(join(garage, 'extensions', 'notes', '.list-sort.json'), JSON.stringify({ notes: { by: 'tags', direction: 'asc' } }))
    const view = await panel(app)
    expect(sorted(view)).toEqual(['edited', 'desc'])
    expect(groups(view)).toEqual([])
    expect(list(view, 'Notes').map((i) => i.label)).toEqual(['Style', 'Tone', 'Glossary', 'Deploys'])
  })

  it('opens another space’s note to read and write, its links resolving where it shows', async () => {
    const { garage, app, docs, panel } = await threeSpaces()
    await panel(app, { name: 'open', value: 'global:glossary.md' })
    const view = await panel(app, { name: 'link', value: 'Tone' })
    expect(JSON.stringify(view)).toContain('"text":"Plain words\\n"')
    await panel(app, { name: 'write', value: 'Plain, short words' })
    const tone = readFileSync(join(garage, 'extensions', 'notes', 'tone.md'), 'utf8')
    expect(tone).toContain('Plain, short words')
    // It keeps the space it showed in.
    expect(tone).toContain(`spaces: [${docs}]`)
    // A new note from App goes into App.
    await panel(app, { name: 'create', value: { name: 'Voice', scope: 'space' } })
    expect(readFileSync(join(garage, 'extensions', 'notes', 'voice.md'), 'utf8')).toContain(`spaces: [${app}]`)
  })

  it('keeps pinned notes on top, and opens this space’s last note on each opening', async () => {
    const { app, panel, handle, views } = await threeSpaces()
    await panel(app, { name: 'pin', value: 'global:glossary.md' })
    await panel(app, { name: 'open', value: 'global:tone.md' })
    const seen = views(app).length
    handle({ type: 'extension.panel.get', chatId: app, extension: 'notes', panel: 'notes', opened: true } as ClientMessage)
    await until(() => views(app).length > seen)
    const last = views(app).at(-1)
    const view = last?.type === 'extension.panel' ? last.view! : (undefined as never)
    expect(list(view, 'Pinned').map((i) => `${i.label}: ${i.detail?.split(' · ')[0]}`)).toEqual(['Glossary: Docs'])
    expect(list(view, 'Notes').map((i) => i.label)).not.toContain('Glossary')
    // The open note stays open when the popup opens again.
    expect(list(view, 'Notes').find((i) => i.selected)?.label).toBe('Tone')
  })
})

describe('how a note reads', () => {
  const editorIn = (view: ExtensionView | undefined) => {
    let found: Extract<ExtensionView, { type: 'editor' }> | undefined
    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return
      if ((node as { type?: string }).type === 'editor') found = node as typeof found
      for (const child of Object.values(node)) walk(child)
    }
    walk(view)
    return found
  }

  it('draws the note at Medium width and the Default size, and a settings change shows at once in an open popup', async () => {
    const { create, tool, panel, handle, views } = await start()
    const app = create('App')
    await tool(app, 'write_note', { name: 'Deploys', body: 'Ship on Fridays' })
    // The popup is open (drawn once), on the note.
    await panel(app)
    const view = await panel(app, { name: 'open', value: `global:deploys.md` })
    expect(editorIn(view)).toMatchObject({ width: 'medium', size: 'normal' })

    handle({ type: 'extension.setValue', extensionId: 'notes', key: 'lineWidth', value: 'narrow' })
    handle({ type: 'extension.setValue', extensionId: 'notes', key: 'textSize', value: 'large' })
    const latest = () => {
      const last = views(app).at(-1)
      return last?.type === 'extension.panel' ? editorIn(last.view) : undefined
    }
    await until(() => latest()?.width === 'narrow' && latest()?.size === 'large')
    expect(latest()).toMatchObject({ label: 'Deploys', width: 'narrow', size: 'large' })
  })
})

it('renames a note in place from its row in the list, keeping its description; a clash shows why and writes nothing', async () => {
  const { garage, create, tool, panel } = await start()
  const app = create('App')
  const dir = join(garage, 'extensions', 'notes')
  expect((await tool(app, 'write_note', { name: 'Deploys', description: 'How we ship', body: 'Fridays' })).isError).toBe(false)
  expect((await tool(app, 'write_note', { name: 'Style', description: 'Tone', body: 'Plain words' })).isError).toBe(false)
  const listed = JSON.stringify(await panel(app, { name: 'search', value: '' }))
  // The list lets its rows rename in place, each starting from the note's name.
  expect(listed).toContain('"rename":"rename-row"')
  expect(listed).toContain('"rename":{"value":"Deploys"}')

  await panel(app, { name: 'rename-row', value: { key: 'global:deploys.md', text: 'Releases' } })
  expect(existsSync(join(dir, 'deploys.md'))).toBe(false)
  expect(readFileSync(join(dir, 'releases.md'), 'utf8')).toContain('name: Releases\ndescription: How we ship')

  // Taken: a notice says why, and both notes stay as they were.
  const refused = JSON.stringify(await panel(app, { name: 'rename-row', value: { key: 'global:releases.md', text: 'Style' } }))
  expect(refused).toContain('A note named \\"Style\\" already exists')
  expect(readFileSync(join(dir, 'releases.md'), 'utf8')).toContain('Fridays')
  expect(readFileSync(join(dir, 'style.md'), 'utf8')).toContain('Plain words')
  // An empty name keeps the note's name.
  await panel(app, { name: 'rename-row', value: { key: 'global:releases.md', text: '  ' } })
  expect(existsSync(join(dir, 'releases.md'))).toBe(true)
})
