// Starts Kothar's core in this process for the accessibility check: a fresh main folder with a few small spaces, the
// fake engine only (no real engine or model is ever called), and the built UI (packages/ui/dist) served by the core.
// The engine's reply is picked per message by `next`, so the check can stream a reply, hand in a plan or start a
// subagent on cue.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const REPO = new URL('../../', import.meta.url)

export const SPACE = { id: 'a11yspace', name: 'Garden planner' }
export const OTHER = { id: 'a11yother', name: 'Recipes' }

const words = (text: string, type: 'text.delta' | 'thinking.delta') => text.split(/(?<= )/).map((word) => ({ type, text: word }))

const reply = (text: string) => [...words('Thinking about this one carefully. ', 'thinking.delta'), ...words(text, 'text.delta'), { type: 'text.completed', text }]

export const SCRIPTS: Record<string, () => object[]> = {
  // A plain reply with Markdown, a list and code.
  reply: () =>
    reply(
      'Here is what I found in the folder.\n\n- a `README.md` with the overview\n- a `src` folder with the code\n\n```ts\nexport const answer = 42\n```\n\nAsk if you want more detail.',
    ),
  // A reply that takes a while, so the check can look at the window mid-stream.
  slow: () => reply('Streaming slowly so the window can be looked at while text arrives. '.repeat(40)),
  // Hands in a plan through Kothar's own MCP tool, as an engine would.
  plan: () => [
    ...words('I will plan this first. ', 'text.delta'),
    {
      type: 'kothar',
      toolId: 'plan1',
      tool: 'submit_plan',
      input: {
        goal: 'Add a watering schedule to the garden planner.',
        files: ['src/schedule.ts', 'src/schedule.test.ts'],
        steps: ['Add the schedule model', 'Show it on the plant page', 'Test the reminders'],
        risks: ['Time zones may shift reminders'],
        tests: 'Unit tests for the schedule, and a check by hand in the window.',
      },
    },
    { type: 'text.completed', text: 'I will plan this first. Plan handed in.' },
  ],
  // Starts a subagent and ends the turn; the subagent's own session gets the plain reply.
  subagent: () => [
    ...words('Starting a subagent for this. ', 'text.delta'),
    { type: 'kothar', toolId: 'sub1', tool: 'spawn_subagent', input: { name: 'Check soil', task: 'Look at the soil notes and report back.' } },
    { type: 'text.completed', text: 'Starting a subagent for this. It will report back.' },
  ],
}

/** What the next session runs; the check sets it before sending. */
export const next = { script: 'reply' }

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

function seed(garage: string) {
  mkdirSync(join(garage, 'work'), { recursive: true })
  ;[SPACE, OTHER].forEach((space, i) => {
    const dir = join(garage, 'chats', space.id)
    mkdirSync(dir, { recursive: true })
    const info = { id: space.id, name: space.name, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-12-01T00:00:00.000Z', order: i }
    writeFileSync(join(dir, 'chat.json'), JSON.stringify(info, null, 2) + '\n')
    const at = (n: number) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + n * 1000).toISOString()
    const log = [
      { at: at(1), type: 'user.message', text: 'What should I plant in a shady corner?' },
      { at: at(2), type: 'turn.started' },
      { at: at(3), type: 'text.completed', text: 'Ferns, hostas and foxgloves do well in shade.\n\n- **Ferns** like damp soil\n- **Hostas** need slug guards' },
      { at: at(4), type: 'turn.completed' },
    ]
    writeFileSync(join(dir, 'log.jsonl'), log.map((e) => JSON.stringify(e) + '\n').join(''))
  })
  // General, as an update leaves it for someone who never used the Home chat: Home then shows its welcome.
  mkdirSync(join(garage, 'chats', 'main'), { recursive: true })
  writeFileSync(join(garage, 'chats', 'main', 'chat.json'), JSON.stringify({ id: 'main', name: 'General', folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-12-01T00:00:00.000Z', order: 2 }) + '\n')
  return garage
}

export type Running = { url: string; token: string; garage: string; close: () => Promise<void> }

/** Starts the core. `setUp: false` leaves setup to do, so the window opens on it. */
export async function startKothar({ setUp = true }: { setUp?: boolean } = {}): Promise<Running> {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-a11y-'))
  if (setUp) seed(garage)
  const at = (path: string) => new URL(path, REPO).href
  const { startCore } = await import(at('packages/core/src/main.ts'))
  const { createFakeAdapter } = await import(at('packages/core/src/adapters/fake.ts'))
  const { seedNewInstall } = await import(at('packages/core/src/settings-file.ts'))
  if (setUp) {
    seedNewInstall(garage, 'allow-all')
    const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true } }))
  }
  const token = 'a11y'
  const port = await freePort()
  const env = {
    PATH: process.env.PATH,
    HOME: garage,
    KOTHAR_GARAGE: garage,
    KOTHAR_WORK: join(garage, 'work'),
    KOTHAR_ENGINE: 'fake',
    KOTHAR_TOKEN: token,
    KOTHAR_PORT: String(port),
  }
  // One message's session takes the cue; every session after it (a subagent's, say) gets the plain reply.
  const script = () => {
    const name = next.script
    next.script = 'reply'
    return SCRIPTS[name]()
  }
  const kothar = await startCore({
    env,
    home: garage,
    uiDir: new URL('packages/ui/dist', REPO).pathname,
    adapters: [createFakeAdapter(script, 12, { kotharMcp: true, steering: true })],
    startProfile: 'allow-all',
  })
  return {
    url: kothar.uiUrl,
    token,
    garage,
    close: async () => {
      await kothar.close(true)
      rmSync(garage, { recursive: true, force: true })
    },
  }
}
