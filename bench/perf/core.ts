// Starts Kothar's core in this process for the perf suite: a fresh seeded main folder, the fake engine only (no real
// engine or model is ever called), and the built UI (packages/ui/dist) served by the core itself.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seed, type SPACES } from './seed.ts'

export const REPO = new URL('../../', import.meta.url)

// What the fake engine streams for every message sent in the suite: thinking, then a long reply with lists and code,
// one or two words a step. Steps come every 16 ms, so a reply streams for about 10 s, near a real engine's pace.
function streamedReply(): object[] {
  const words: string[] = []
  for (let p = 0; p < 12; p++) {
    words.push(`Paragraph ${p} explains what changed in the chat scroll and why the window keeps its place while text arrives. `.repeat(2))
    if (p % 3 === 1) words.push('\n\n```ts\n' + Array.from({ length: 8 }, (_, i) => `const value${p}${i} = compute(${i}) // step ${i}`).join('\n') + '\n```\n\n')
    if (p % 4 === 2) words.push('\n\n- first point to note\n- second point to note\n- third point to note\n\n')
    words.push('\n\n')
  }
  const text = words.join('')
  const deltas = text.split(/(?<= )/).map((word) => ({ type: 'text.delta', text: word }))
  return [
    ...'Thinking about how to answer this one carefully. '.split(/(?<= )/).map((word) => ({ type: 'thinking.delta', text: word })),
    ...deltas,
    { type: 'text.completed', text },
  ]
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

export type Running = { url: string; token: string; garage: string; close: () => Promise<void> }

/** A core on the fake engine. `root` is the checkout whose core and built UI to run (default this one); the speed
 *  check's same-job comparison passes a built checkout of the PR's base commit, so the harness stays the same and only
 *  the app's code differs. `spaces` and `script`: other spaces and another streamed reply than the suite's own. */
export async function startKothar(root: URL = REPO, { spaces, script = streamedReply }: { spaces?: typeof SPACES; script?: () => object[] } = {}): Promise<Running> {
  const garage = seed(mkdtempSync(join(tmpdir(), 'kothar-perf-')), spaces)
  const at = (path: string) => new URL(path, root).href
  const { startCore } = await import(at('packages/core/src/main.ts'))
  const { createFakeAdapter } = await import(at('packages/core/src/adapters/fake.ts'))
  // A base commit from before settings-file.ts keeps seedNewInstall in chat-store.ts.
  const settingsFile = at('packages/core/src/settings-file.ts')
  const { seedNewInstall } = await import(existsSync(new URL(settingsFile)) ? settingsFile : at('packages/core/src/chat-store.ts'))
  seedNewInstall(garage, 'allow-all')
  const settings = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  // Memory off: with no summaries model it shows a toast over the transcript, and its own cost has its own budget
  // test (extensions/memory/budget.test.ts).
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ ...settings, gitMode: 'folder', setup: { done: true }, extensions: { memory: { enabled: false } } }))
  const token = 'perf'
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
  const kothar = await startCore({
    env,
    home: garage,
    uiDir: new URL('packages/ui/dist', root).pathname,
    adapters: [createFakeAdapter(script, 16)],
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
