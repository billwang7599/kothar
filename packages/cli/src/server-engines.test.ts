import { createFakeAdapter } from '@kothar/core/fake'
import type { Adapter, CoreMessage, EngineInfo, Machine } from '@kothar/core/shared'
import { fakeMachine } from '@kothar/core/test-machine'
import { expect, it } from 'vitest'
import type { Connection } from './client.ts'
import { run } from './commands.ts'
import type { ServerIo } from './server-commands.ts'
import { offered, planInstall, type EngineTools } from './server-engines.ts'

// kothar server engines, with pretend engines, a pretend shell and a pretend server: nothing is installed or run for
// real, and no engine or model is called.

type World = {
  installed: Set<string>
  signedIn: Set<string>
  // What the pretend server finds (its own PATH), when it differs from this terminal.
  serverSees?: (id: string) => boolean
  // Engines a look the server began before the install still reports, once each and first, as not installed.
  stale?: string[]
}

function engine(id: string, name: string, install: string, world: World, installOn?: string[]): Adapter {
  return {
    ...createFakeAdapter(),
    id,
    name,
    install,
    ...(installOn && { installOn }),
    detect: async () => ({ installed: world.installed.has(id), signedIn: world.signedIn.has(id), ...(world.installed.has(id) && { detail: `${id} 1.0` }) }),
  }
}

function setup({
  platform = 'linux' as NodeJS.Platform,
  npmPrefix = '/usr',
  writable = (_: string): boolean => false,
  server = true,
  terminal = true,
  answers = [] as string[],
  exitCodes = {} as Record<string, number>,
  missing = [] as string[],
  world = { installed: new Set<string>(), signedIn: new Set<string>() } as World,
} = {}) {
  const adapters = [
    engine('claude-code', 'Claude Code', 'curl -fsSL https://claude.ai/install.sh | bash', world, ['darwin', 'linux']),
    engine('codex', 'Codex', 'npm install -g @openai/codex', world, ['darwin', 'linux', 'win32']),
    engine('mac-only', 'Mac Only', 'curl -fsSL https://example.com/install.sh | bash', world, ['darwin']),
  ]
  const fake = fakeMachine({ 'npm prefix -g': { code: 0, stdout: `${npmPrefix}\n`, stderr: '' } })
  // `command -v <program>`: found unless it's in missing.
  const machine: Machine = {
    ...fake.machine,
    run: async (command, args, options) => {
      if (command === '/bin/sh' && args[1] === 'command -v "$1"') {
        const program = args[3]!
        return missing.includes(program) ? { code: 1, stdout: '', stderr: '' } : { code: 0, stdout: `/usr/bin/${program}\n`, stderr: '' }
      }
      return fake.machine.run(command, args, options)
    },
  }
  const shells: { command: string; env: Record<string, string> }[] = []
  const asked: string[] = []
  const sent: unknown[] = []
  let closed = 0
  const tools: EngineTools = {
    adapters,
    machine,
    home: '/home/me',
    platform,
    writable,
    detectTimeoutMs: 1000,
    shell: async (command, env) => {
      shells.push({ command, env })
      const id = adapters.find((a) => a.install === command)!.id
      const code = exitCodes[id] ?? 0
      if (code === 0) world.installed.add(id)
      return code
    },
    ...(terminal && {
      confirm: async (question: string) => {
        asked.push(question)
        return /^y/i.test(answers.shift() ?? 'n')
      },
    }),
    core: async () => {
      if (!server) return undefined
      const listeners = new Set<(message: CoreMessage) => void>()
      const connection: Connection = {
        chats: new Map(),
        listen: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
        send: (message) => {
          sent.push(message)
          if (message.type !== 'engines.detect') return
          for (const id of world.stale?.splice(0) ?? []) {
            const engine: EngineInfo = { id, enabled: true, installed: false, signedIn: false }
            queueMicrotask(() => listeners.forEach((l) => l({ type: 'engine.updated', engine } as CoreMessage)))
          }
          for (const adapter of adapters) {
            const installed = world.installed.has(adapter.id) && (world.serverSees?.(adapter.id) ?? true)
            const engine: EngineInfo = { id: adapter.id, name: adapter.name!, enabled: true, installed, signedIn: installed && world.signedIn.has(adapter.id), ...(installed && { detail: `${adapter.id} 1.0` }) }
            queueMicrotask(() => listeners.forEach((l) => l({ type: 'engine.updated', engine } as CoreMessage)))
          }
        },
        close: () => void closed++,
      }
      return connection
    },
  }
  let out = ''
  let err = ''
  const io: ServerIo = {
    env: { KOTHAR_GARAGE: '/nowhere' },
    stdout: (text) => void (out += text),
    stderr: (text) => void (err += text),
    engineTools: async () => tools,
  }
  return { io, world, shells, asked, sent, out: () => out, err: () => err, closed: () => closed }
}

it('lists the engines this OS can install, as the running server sees them', async () => {
  const world = { installed: new Set(['claude-code']), signedIn: new Set(['claude-code']) }
  const t = setup({ world })
  expect(await run(['server', 'engines'], t.io)).toBe(0)
  expect(t.sent).toEqual([{ type: 'engines.detect' }])
  expect(t.out()).toContain('Engines for Linux:')
  expect(t.out()).toMatch(/claude-code\s+Claude Code\s+installed \(claude-code 1\.0\), signed in/)
  expect(t.out()).toMatch(/codex\s+Codex\s+not installed/)
  // An engine whose installer is for macOS only isn't offered on Linux.
  expect(t.out()).not.toContain('mac-only')
  expect(t.out()).toContain('Install with: kothar server engines install codex')
  expect(t.closed()).toBe(1)
})

it('lists from this terminal when the server is stopped, and as JSON for scripts', async () => {
  const t = setup({ server: false, world: { installed: new Set(['codex']), signedIn: new Set() } })
  expect(await run(['server', 'engines', '--json'], t.io)).toBe(0)
  const listed = JSON.parse(t.out())
  expect(listed.checkedBy).toBe('terminal')
  expect(listed.engines).toEqual([
    { id: 'claude-code', name: 'Claude Code', installed: false, signedIn: false, install: 'curl -fsSL https://claude.ai/install.sh | bash' },
    { id: 'codex', name: 'Codex', installed: true, signedIn: false, detail: 'codex 1.0', install: 'npm install -g @openai/codex' },
  ])
})

it("shows the maker's exact command and runs it only after a yes; then the server finds it with no restart", async () => {
  const t = setup({ answers: ['y'] })
  expect(await run(['server', 'engines', 'install', 'claude-code'], t.io)).toBe(0)
  expect(t.out()).toContain('  curl -fsSL https://claude.ai/install.sh | bash\n')
  expect(t.asked).toEqual(['Run it? [y/N] '])
  expect(t.shells).toEqual([{ command: 'curl -fsSL https://claude.ai/install.sh | bash', env: {} }])
  expect(t.out()).toContain('Claude Code is installed (claude-code 1.0).')
  // The running server was asked to look again, and found it.
  expect(t.sent).toEqual([{ type: 'engines.detect' }])
  expect(t.err()).toBe('')
  expect(t.out()).toContain('sign in to Claude Code from Kothar on your Mac or phone: Settings → Engines.')
})

it('runs nothing on a no', async () => {
  const t = setup({ answers: ['n'] })
  expect(await run(['server', 'engines', 'install', 'codex'], t.io)).toBe(0)
  expect(t.shells).toEqual([])
  expect(t.out()).toContain('Skipped Codex.')
})

it('installs with --yes without asking, and needs --yes with no terminal to ask in', async () => {
  const quiet = setup({ terminal: false })
  expect(await run(['server', 'engines', 'install', 'codex'], quiet.io)).toBe(2)
  expect(quiet.err()).toContain('Add --yes')
  expect(quiet.shells).toEqual([])

  const t = setup({ terminal: false })
  expect(await run(['server', 'engines', 'install', 'codex', 'claude-code', '--yes'], t.io)).toBe(0)
  expect(t.asked).toEqual([])
  expect(t.shells.map((s) => s.command)).toEqual(['npm install -g @openai/codex', 'curl -fsSL https://claude.ai/install.sh | bash'])
})

it("installs npm engines into ~/.local when npm's global folder needs root, and as is when it's the user's", async () => {
  const root = setup({ npmPrefix: '/usr', writable: () => false })
  await run(['server', 'engines', 'install', 'codex', '--yes'], root.io)
  expect(root.shells).toEqual([{ command: 'npm install -g @openai/codex', env: { NPM_CONFIG_PREFIX: '/home/me/.local' } }])
  expect(root.out()).toContain('  NPM_CONFIG_PREFIX=~/.local npm install -g @openai/codex\n')

  const own = setup({ npmPrefix: '/home/me/.nvm/versions/node/v26.1.0', writable: (dir) => dir.startsWith('/home/me') })
  await run(['server', 'engines', 'install', 'codex', '--yes'], own.io)
  expect(own.shells).toEqual([{ command: 'npm install -g @openai/codex', env: {} }])
})

it('says what a failed installer means and keeps going with the rest', async () => {
  const t = setup({ exitCodes: { codex: 1 } })
  expect(await run(['server', 'engines', 'install', 'codex', 'claude-code', '--yes'], t.io)).toBe(1)
  expect(t.err()).toContain("Codex's installer stopped with exit code 1")
  expect(t.err()).toContain("Kothar's server is fine without it")
  expect(t.out()).toContain('Claude Code is installed')
})

it("says to restart the server when it doesn't see a new engine", async () => {
  const world: World = { installed: new Set(), signedIn: new Set(), serverSees: () => false }
  const t = setup({ world })
  expect(await run(['server', 'engines', 'install', 'codex', '--yes'], t.io)).toBe(1)
  expect(t.err()).toContain("doesn't see Codex yet. Restart it to look again: systemctl --user restart kothar-server")
  // Asked once more before it was believed, and no more than that.
  expect(t.sent).toEqual([{ type: 'engines.detect' }, { type: 'engines.detect' }])
})

it("doesn't take an answer from before the install for the server not seeing the new engine", async () => {
  const world: World = { installed: new Set(), signedIn: new Set(['claude-code']), stale: ['codex', 'claude-code'] }
  const t = setup({ world })
  expect(await run(['server', 'engines', 'install', 'codex', 'claude-code', '--yes'], t.io)).toBe(0)
  expect(t.err()).toBe('')
  // What the later answer says counts: Claude Code is signed in, Codex isn't.
  expect(t.out()).toContain('sign in to Codex from Kothar on your Mac or phone')
  expect(t.closed()).toBe(1)
})

it("refuses engines it doesn't know or that don't install on this OS, before running anything", async () => {
  const unknown = setup()
  expect(await run(['server', 'engines', 'install', 'codex', 'nope', '--yes'], unknown.io)).toBe(2)
  expect(unknown.err()).toContain('there\'s no engine "nope". This computer can have: claude-code, codex.')
  expect(unknown.shells).toEqual([])
  const other = setup()
  expect(await run(['server', 'engines', 'install', 'mac-only', '--yes'], other.io)).toBe(2)
  expect(other.err()).toContain("Mac Only doesn't install on Linux.")
  expect(await run(['server', 'engines', 'install'], setup().io)).toBe(2)
})

it('says what an installer needs when it is missing, and skips one already installed', async () => {
  const t = setup({ missing: ['npm'], world: { installed: new Set(['claude-code']), signedIn: new Set() } })
  expect(await run(['server', 'engines', 'install', 'claude-code', 'codex', '--yes'], t.io)).toBe(1)
  expect(t.out()).toContain('Claude Code is already installed (claude-code 1.0).')
  expect(t.err()).toContain("Codex needs npm to install, and it isn't here.")
  expect(t.shells).toEqual([])
})

it('never runs a command with sudo in it', async () => {
  const sudo = { ...createFakeAdapter(), id: 'x', install: 'curl -fsSL https://x.example/i.sh | sudo bash' }
  await expect(planInstall(sudo, { machine: fakeMachine().machine, writable: () => true, home: '/home/me' })).rejects.toThrow('never runs')
})

it('offers the real engines on Linux and macOS, from their adapters', async () => {
  const { registeredAdapters } = await import('@kothar/core/main')
  const adapters = registeredAdapters({})
  for (const platform of ['linux', 'darwin'] as const) {
    expect(offered(adapters, platform).map((a) => a.id)).toEqual(['claude-code', 'codex', 'opencode', 'antigravity'])
  }
  // None of their commands needs sudo.
  for (const adapter of adapters) expect(adapter.install).not.toMatch(/\bsudo\b/)
})
