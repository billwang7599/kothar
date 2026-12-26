// What a local server needs installed to run: Node.js for npx, uv for uvx, Docker for docker run. Checked through the
// Machine (host.run) with the user's login shell, as clients.ts starts servers, when a server is added and when it's
// switched on; a server whose runtime is missing never starts, and says why. Node.js and uv can be installed from the
// row: with Homebrew if the Mac has it, else the official installer. Docker (and anything else) only links to its download.
import { join } from 'node:path'
import type { ExtensionRun } from '@kothar/extension-api'
import { maskedParts } from './masking.ts'
import type { ServerConfig } from './store.ts'

export type RuntimeInfo = {
  label: string
  // How it's installed from the row; without one the row links to download instead.
  install?: 'node' | 'uv'
  download: string
}

const NODE: RuntimeInfo = { label: 'Node.js', install: 'node', download: 'https://nodejs.org/en/download' }
const UV: RuntimeInfo = { label: 'uv', install: 'uv', download: 'https://docs.astral.sh/uv/getting-started/installation/' }
const KNOWN: Record<string, RuntimeInfo> = {
  npx: NODE,
  node: NODE,
  npm: NODE,
  uvx: UV,
  uv: UV,
  docker: { label: 'Docker', download: 'https://www.docker.com/products/docker-desktop/' },
  podman: { label: 'Podman', download: 'https://podman.io/docs/installation' },
  python: { label: 'Python', download: 'https://www.python.org/downloads/' },
  python3: { label: 'Python', download: 'https://www.python.org/downloads/' },
  bun: { label: 'Bun', download: 'https://bun.sh' },
  bunx: { label: 'Bun', download: 'https://bun.sh' },
  deno: { label: 'Deno', download: 'https://deno.com' },
  pnpm: { label: 'pnpm', download: 'https://pnpm.io/installation' },
}

// What a command needs: a known runtime, or the command itself ("/opt/bin/x").
export const runtimeOf = (command: string): RuntimeInfo => KNOWN[command.split('/').at(-1)!] ?? { label: maskedParts([command]), download: '' }

export type RuntimeState = {
  state: 'checking' | 'present' | 'missing' | 'installing'
  // While installing: what it's doing (the installer's last line); after a failed install: why.
  text?: string
  error?: string
  since?: number
}

export type RuntimesDeps = {
  run: () => ExtensionRun | undefined
  // The login shell commands run through, so the check finds what clients.ts would start.
  shell: string
  // A folder of the extension's own, for a downloaded installer.
  dir: () => string | undefined
  now: () => number
  changed: () => void
  fetch?: typeof fetch
}

export function openRuntimes(deps: RuntimesDeps) {
  const states = new Map<string, RuntimeState>()
  const checks = new Map<string, Promise<RuntimeState>>()
  const set = (command: string, state: RuntimeState) => {
    states.set(command, state)
    deps.changed()
  }
  // Runs a line through the login shell; never throws.
  const sh = async (line: string, args: string[] = [], onStdout?: (chunk: string) => void, timeoutMs = 20_000) => {
    const run = deps.run()
    if (!run) return { code: 1, stdout: '', stderr: 'Kothar is still starting' }
    try {
      return await run(deps.shell, ['-lc', line, 'kothar', ...args], { timeoutMs, ...(onStdout && { onStdout }) })
    } catch (error) {
      return { code: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
    }
  }
  const exists = async (command: string) => (await sh('command -v "$1"', [command])).code === 0

  // Looks for the command again (a present one stays present); one check at a time per command.
  const check = (command: string): Promise<RuntimeState> => {
    const now = states.get(command)
    if (now?.state === 'present') return Promise.resolve(now)
    if (now?.state === 'installing') return Promise.resolve(now)
    let pending = checks.get(command)
    if (!pending) {
      if (!now) set(command, { state: 'checking' })
      pending = exists(command)
        .then((found): RuntimeState => {
          const next: RuntimeState = found ? { state: 'present' } : { state: 'missing', ...(now?.error && { error: now.error }) }
          set(command, next)
          return next
        })
        .finally(() => checks.delete(command))
      checks.set(command, pending)
    }
    return pending
  }

  // Installs the command's runtime, reporting the installer's lines as it goes; then checks again.
  const install = async (command: string) => {
    const info = runtimeOf(command)
    if (!info.install || states.get(command)?.state === 'installing') return
    const since = deps.now()
    const report = (text: string) => set(command, { state: 'installing', text, since })
    let error: string | undefined
    let next = 'present'
    try {
      const brew = await exists('brew')
      const lastLine = (chunk: string) => {
        const line = chunk.trim().split('\n').filter(Boolean).at(-1)
        if (line) report(line.slice(0, 160))
      }
      if (brew) {
        report(`Installing ${info.label} with Homebrew…`)
        const done = await sh(`brew install ${info.install === 'node' ? 'node' : 'uv'} 2>&1`, [], lastLine, 20 * 60_000)
        if (done.code !== 0) throw new Error(lastOf(done.stdout, done.stderr) || `Homebrew couldn't install ${info.label}`)
      } else if (info.install === 'uv') {
        report('Installing uv with its official installer…')
        const done = await sh('curl -LsSf https://astral.sh/uv/install.sh | sh 2>&1', [], lastLine, 10 * 60_000)
        if (done.code !== 0) throw new Error(lastOf(done.stdout, done.stderr) || "uv's installer failed")
      } else {
        // Node.js's official installer is a macOS package: download the current LTS one and open it for the user.
        report('Downloading the Node.js installer…')
        const pkg = await nodePackage(deps.fetch ?? fetch)
        const dir = deps.dir()
        if (!dir) throw new Error('Kothar is still starting')
        const file = join(dir, pkg.file)
        const got = await sh('mkdir -p "$1" && curl -fsSL -o "$2" "$3"', [dir, file, pkg.url], undefined, 10 * 60_000)
        if (got.code !== 0) throw new Error(lastOf(got.stdout, got.stderr) || "Couldn't download the Node.js installer")
        const opened = await sh('open "$1"', [file])
        if (opened.code !== 0) throw new Error(lastOf(opened.stdout, opened.stderr) || "Couldn't open the Node.js installer")
        next = 'opened'
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure)
    }
    states.delete(command)
    const found = await check(command)
    if (found.state !== 'present') {
      const why =
        error ??
        (next === 'opened'
          ? 'Finish in the Node.js installer that opened, then press Check again.'
          : `${info.label} installed, but your shell still can't find ${command}. Open a new Terminal window to check, then press Check again.`)
      set(command, { state: 'missing', error: why })
    }
  }

  const checkServer = (server: ServerConfig) => (server.transport === 'stdio' && server.command ? check(server.command) : Promise.resolve(undefined))
  return {
    status: (server: ServerConfig) => (server.transport === 'stdio' && server.command ? states.get(server.command) : undefined),
    check: checkServer,
    // Looks again for a missing one (the Check again button).
    recheck(server: ServerConfig) {
      if (server.transport !== 'stdio' || !server.command) return Promise.resolve(undefined)
      if (states.get(server.command)?.state === 'missing') states.delete(server.command)
      return check(server.command)
    },
    install: (server: ServerConfig) => (server.transport === 'stdio' && server.command ? install(server.command) : Promise.resolve()),
    // Before a local server starts: throws, in words, if what it runs isn't there.
    async ensure(server: ServerConfig) {
      const found = await checkServer(server)
      if (!found || found.state === 'present') return
      const info = runtimeOf(server.command!)
      throw new Error(
        found.state === 'installing'
          ? `${info.label} is still installing for ${server.name}`
          : info.download
            ? `${server.name} needs ${info.label}, which isn’t installed on this Mac. Install it in Settings → MCP servers.`
            : `${server.name} runs ${maskedParts([server.command!])}, which isn’t on this Mac`,
      )
    },
  }
}

export type Runtimes = ReturnType<typeof openRuntimes>

const lastOf = (...texts: string[]) => texts.join('\n').trim().split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? ''

// The current LTS release's macOS package, from nodejs.org's release index.
async function nodePackage(doFetch: typeof fetch) {
  const response = await doFetch('https://nodejs.org/dist/index.json', { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`nodejs.org answered ${response.status}`)
  const releases = (await response.json()) as { version: string; lts: string | false; files: string[] }[]
  const lts = releases.find((release) => release.lts && release.files.some((f) => f.endsWith('-pkg')))
  if (!lts) throw new Error('nodejs.org lists no LTS release')
  const file = `node-${lts.version}.pkg`
  return { file, url: `https://nodejs.org/dist/${lts.version}/${file}` }
}
