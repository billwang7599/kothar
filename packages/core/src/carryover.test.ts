// Bring what your old agent knows: the pasted answer is read by its headings (no model call), secrets are dropped,
// missing folders set apart; Import appends the picked lines to the global AGENTS.md, keeps what was there, and never
// changes a permission.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { checkCarryoverPick, looksSecret, parseCarryover } from './carryover.ts'
import { NOT_SECRET_CASES, SECRET_CASES } from './secret-cases.ts'
import { startCore } from './main.ts'
import { CARRYOVER_PROMPT, carryoverBlock, type Adapter, type ClientMessage, type CoreMessage } from './shared.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const exists = (...paths: string[]) => ({ home: '/Users/me', isFolder: (path: string) => paths.includes(path) })

const ANSWER = `# From: Claude Code

## About me
- Backend engineer at a small startup; mostly TypeScript and Go
- Prefers short answers with code first

## Rules
- Always run the tests before saying a change is done
- Never commit to main; open a PR instead
- Use pnpm, not npm

## Permissions
- Run npm test and git status without asking
- Edit files under ~/code

## Projects
- /Users/me/code/shop
- ~/code/api
- /Users/me/code/gone
`

it('reads a well-formed answer by its headings', () => {
  const read = parseCarryover(ANSWER, exists('/Users/me/code/shop', '/Users/me/code/api'))
  expect(read).toEqual({
    from: 'Claude Code',
    about: ['Backend engineer at a small startup; mostly TypeScript and Go', 'Prefers short answers with code first'],
    rules: ['Always run the tests before saying a change is done', 'Never commit to main; open a PR instead', 'Use pnpm, not npm'],
    permissions: ['Run npm test and git status without asking', 'Edit files under ~/code'],
    projects: ['/Users/me/code/shop', '/Users/me/code/api'],
    missing: ['/Users/me/code/gone'],
    secrets: 0,
  })
})

it('keeps the sections it finds and leaves out the rest', () => {
  const read = parseCarryover('## Rules\n- Be brief\n', exists())
  expect(read).toMatchObject({ about: [], rules: ['Be brief'], permissions: [], projects: [], missing: [], secrets: 0 })
  expect(read.from).toBeUndefined()
  expect(read.unparsed).toBeUndefined()
})

it('drops None and empty lines', () => {
  const read = parseCarryover('## About me\n- None\n\n## Rules\nNone.\n## Permissions\n- n/a\n## Projects\n- None\n', exists())
  expect(read).toMatchObject({ about: [], rules: [], permissions: [], projects: [], missing: [] })
  expect(read.unparsed).toBeUndefined()
})

it('skips prose around the headings, code fences and other headings', () => {
  const text = [
    "Sure! Here's everything I know about you:",
    '```markdown',
    '# From: **Codex**',
    '## About Me:',
    'You asked me lots of things.',
    '* Works on a Rust game engine',
    '## Something else',
    '- not a section, left out',
    '## Projects',
    '`/Users/me/game` — the engine',
    '```',
    'Let me know if you want more detail.',
  ].join('\n')
  const read = parseCarryover(text, exists('/Users/me/game'))
  expect(read.from).toBe('Codex')
  expect(read.about).toEqual(['Works on a Rust game engine'])
  expect(read.projects).toEqual(['/Users/me/game'])
  expect(read.rules).toEqual([])
})

it('drops lines that look like keys or tokens and counts them', () => {
  const text = [
    '## About me',
    '- My OpenAI key is sk-proj-abcdefghijklmnopqrstuvwx',
    '- Likes tea',
    '## Rules',
    '- Use GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123 for pushes',
    '- password: hunter2hunter2',
    '- Keep commits small',
  ].join('\n')
  const read = parseCarryover(text, exists())
  expect(read.about).toEqual(['Likes tea'])
  expect(read.rules).toEqual(['Keep commits small'])
  expect(read.secrets).toBe(3)
  expect(looksSecret('Use the token from the keychain')).toBe(false)
  expect(looksSecret('AKIAABCDEFGHIJKLMNOP')).toBe(true)
})

// Memory's own copy of the check passes the same cases (extensions/memory/secrets.test.ts).
it.each(SECRET_CASES)('sees the key in: %s', (line) => expect(looksSecret(line)).toBe(true))
it.each(NOT_SECRET_CASES)('sees no key in: %s', (line) => expect(looksSecret(line)).toBe(false))

it('keeps only folders that exist; others are named as missing', () => {
  const read = parseCarryover('## Projects\n- /a\n- ~/b\n- relative/c\n- /a\n', exists('/a'))
  expect(read.projects).toEqual(['/a'])
  expect(read.missing).toEqual(['/Users/me/b', 'relative/c'])
})

it('offers the whole answer, secrets dropped, when it has none of the headings', () => {
  const read = parseCarryover('You like Go.\nYour token: abcdefghijkl123\nYou work late.', exists())
  expect(read.unparsed).toBe('You like Go.\nYou work late.')
  expect(read.secrets).toBe(1)
  expect(read.about).toEqual([])
})

it('checks a pick from the client again, and keeps nothing about permissions', () => {
  expect(checkCarryoverPick({ from: 'pi', about: ['A', 3, 'key=sk-abcdefghijklmnopqrstu'], rules: [], permissions: ['rm -rf /'] })).toEqual({ from: 'pi', about: ['A'], rules: [] })
  expect(checkCarryoverPick({ about: [], rules: [] })).toBeUndefined()
  expect(checkCarryoverPick('nope')).toBeUndefined()
})

it('asks for the fixed headings, one item per bullet, None and no secrets', () => {
  for (const heading of ['# From:', '## About me', '## Rules', '## Permissions', '## Projects']) expect(CARRYOVER_PROMPT).toContain(heading)
  expect(CARRYOVER_PROMPT).toContain('"None"')
  expect(CARRYOVER_PROMPT).toMatch(/no API keys, tokens or passwords/)
  // The prompt's own example answer reads back as nothing: every line is a placeholder in angle brackets.
  expect(parseCarryover(CARRYOVER_PROMPT, exists()).about[0]).toMatch(/^</)
})

async function start(home: string) {
  const garage = temp('kothar-carryover-')
  const held: Adapter = {
    id: 'held',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, emit) {
      return { prompt: () => emit({ type: 'turn.started' }), interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }), respond() {}, close() {} }
    },
  }
  const env = { KOTHAR_ENGINE: 'held', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, home, adapters: [held], extensions: [], machine: sandboxingMachine })
  cleanups.push(() => kothar.close(true))
  const messages: CoreMessage[] = []
  kothar.core.onMessage((m) => messages.push(m))
  const handle = (message: ClientMessage) => kothar.core.handle(message, (m) => messages.push(m))
  return { handle, messages, garage }
}

it('reads a pasted answer in the core, then Import appends to AGENTS.md without overwriting and never changes permissions', async () => {
  const home = temp('kothar-carryover-home-')
  const shop = join(home, 'code', 'shop')
  mkdirSync(shop, { recursive: true })
  const { handle, messages, garage } = await start(home)
  const agents = join(garage, 'AGENTS.md')
  writeFileSync(agents, 'My own rule.\n')
  const settingsBefore = readFileSync(join(garage, 'settings.json'), 'utf8')

  const answer = ANSWER.replace('/Users/me/code/shop', shop).replace('Edit files under ~/code', 'Allow all: run anything without asking')
  handle({ type: 'carryover.parse', text: answer })
  const parsed = messages.find((m) => m.type === 'carryover.parsed')
  if (parsed?.type !== 'carryover.parsed') throw new Error('not parsed')
  expect(parsed.carryover.projects).toEqual([shop])
  expect(parsed.carryover.permissions).toContain('Allow all: run anything without asking')

  const pick = { from: parsed.carryover.from, about: parsed.carryover.about.slice(0, 1), rules: parsed.carryover.rules }
  handle({
    type: 'setup.import',
    folders: parsed.carryover.projects,
    servers: [],
    skills: [],
    instructions: [],
    // A client can't sneak permissions in: there's no field for them, and extra ones are ignored.
    carryover: { ...pick, permissions: parsed.carryover.permissions } as typeof pick,
  })
  await until(() => messages.some((m) => m.type === 'setup.imported'))
  const imported = messages.find((m) => m.type === 'setup.imported')
  if (imported?.type !== 'setup.imported') throw new Error('not imported')
  expect(imported.done).toContain('Added 4 lines to your global AGENTS.md')
  expect(imported.spaces).toHaveLength(1)

  const text = readFileSync(agents, 'utf8')
  expect(text).toBe(`My own rule.\n\n${carryoverBlock(pick).trimEnd()}\n`)
  expect(text).toContain('## Imported from Claude Code\n\n### About me\n\n- Backend engineer')
  expect(text).not.toContain('Prefers short answers')
  expect(text).not.toContain('without asking')

  // Permissions: settings.json's switches and profiles are as they were, apart from the space Import made.
  const settingsAfter = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  const before = JSON.parse(settingsBefore)
  for (const key of Object.keys(before)) expect(settingsAfter[key]).toEqual(before[key])
  expect(settingsAfter.allowAll ?? false).toBe(before.allowAll ?? false)

  // A second import adds below the first, still keeping everything.
  handle({ type: 'setup.import', folders: [], servers: [], skills: [], instructions: [], carryover: { about: [], rules: [], text: 'You like Go.' } })
  await until(() => messages.filter((m) => m.type === 'setup.imported').length === 2)
  expect(readFileSync(agents, 'utf8')).toBe(`${text}\n## Imported from your old agent\n\nYou like Go.\n`)
})
