import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'

// scripts/install-server.sh, run for real against a pretend home with pretend systemctl, loginctl, launchctl and bwrap
// first on PATH: it never reaches the real ones, never uses sudo and never starts a real service.

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const script = join(repo, 'scripts', 'install-server.sh')
const serviceDir = join(repo, 'packages', 'cli', 'service')

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-install-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const fake = (dir: string, name: string, body: string) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })

// A pretend server build, laid out as npm run package:server lays it out, whose `server status` just answers.
function build(version = '9.9.9') {
  const root = join(tempDir(), 'kothar-server')
  mkdirSync(join(root, 'lib'), { recursive: true })
  mkdirSync(join(root, 'extensions', 'home'), { recursive: true })
  writeFileSync(join(root, 'VERSION'), `${version}\n`)
  writeFileSync(join(root, 'lib', 'kothar.mjs'), `if (process.argv[2] === 'server') console.log('Kothar server ${version}')\n`)
  writeFileSync(join(root, 'extensions', 'home', 'index.ts'), 'export default {}\n')
  cpSync(serviceDir, join(root, 'service'), { recursive: true })
  return root
}

// A home folder and fakes. log: every call the fakes got, one per line.
function machine({ linger = 'no', bwrap }: { linger?: string; bwrap?: 'works' | 'fails' } = {}) {
  const base = tempDir()
  const home = join(base, 'home')
  const bin = join(base, 'fakes')
  mkdirSync(home)
  mkdirSync(bin)
  const log = join(base, 'calls.log')
  writeFileSync(log, '')
  fake(bin, 'systemctl', `echo "systemctl $*" >> '${log}'`)
  fake(bin, 'loginctl', `echo "loginctl $*" >> '${log}'; echo ${linger}`)
  // launchctl print succeeds once something was bootstrapped, as launchd does.
  fake(bin, 'launchctl', `echo "launchctl $*" >> '${log}'
case "$1" in
  print) [ -f '${base}/loaded' ] ;;
  bootstrap) touch '${base}/loaded' ;;
  bootout) rm -f '${base}/loaded' ;;
esac`)
  if (bwrap) fake(bin, 'bwrap', bwrap === 'works' ? 'exit 0' : 'exit 1')
  const run = (args: string[], env: Record<string, string> = {}) => {
    const result = spawnSync('sh', [script, ...args], {
      env: { HOME: home, PATH: `${bin}:${join(home, '.local', 'bin')}:/usr/bin:/bin`, TMPDIR: base, ...env },
      encoding: 'utf8',
    })
    return { code: result.status, out: result.stdout, err: result.stderr, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) }
  }
  const resetLog = () => writeFileSync(log, '')
  return { base, home, bin, run, resetLog }
}

// Every file under dir with its mtime, to tell whether a second run touched anything.
function snapshot(dir: string, into: Record<string, number> = {}) {
  if (!existsSync(dir)) return into
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) snapshot(path, into)
    else into[path] = stat.mtimeMs
  }
  return into
}

it('says there is no download yet, and changes nothing, without --from', () => {
  const m = machine()
  const { code, err } = m.run([])
  expect(code).toBe(2)
  expect(err).toContain("There's no Kothar server download yet")
  expect(readdirSync(m.home)).toEqual([])
})

it('writes nothing on a dry run, and shows the service it would install', () => {
  const m = machine()
  const { code, out, calls } = m.run(['--from', build(), '--dry-run'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(calls.filter((c) => c.startsWith('systemctl'))).toEqual([])
  expect(out).toContain('Would install Kothar server 9.9.9')
  expect(out).toContain('ExecStart=%h/.local/bin/kothar server run')
  expect(readdirSync(m.home)).toEqual([])
})

it('installs on Linux as a user service with no sudo, says what is missing, and a second run changes nothing', () => {
  const m = machine()
  const first = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(first.err).not.toContain('sudo:')
  expect(first.code).toBe(0)
  const launcher = readFileSync(join(m.home, '.local', 'bin', 'kothar'), 'utf8')
  expect(launcher).toContain(`exec '${process.execPath}' '${m.home}/.local/lib/kothar-server/current/lib/kothar.mjs' "$@"`)
  expect(readFileSync(join(m.home, '.config', 'systemd', 'user', 'kothar-server.service'), 'utf8')).toBe(
    readFileSync(join(serviceDir, 'kothar-server.service'), 'utf8'),
  )
  expect(first.calls).toEqual([
    'systemctl --user show-environment',
    'systemctl --user daemon-reload',
    'systemctl --user enable --quiet kothar-server.service',
    'systemctl --user restart kothar-server.service',
    expect.stringMatching(/^loginctl show-user .* -p Linger --value$/),
  ])
  expect(first.out).toContain('Kothar server 9.9.9')
  expect(first.err).toContain("Bubblewrap isn't installed, so Kothar will refuse every send.")
  expect(first.err).toContain('Lingering is off, so Kothar stops when you log out.')

  const before = snapshot(m.home)
  m.resetLog()
  const second = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(second.code).toBe(0)
  expect(second.out).toContain('Kothar server 9.9.9 is already installed.')
  expect(snapshot(m.home)).toEqual(before)
  expect(second.calls).toContain('systemctl --user start kothar-server.service')
  expect(second.calls.some((c) => c.includes('restart'))).toBe(false)
})

it('restarts the service when a new version is installed, from a .tar.gz', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  m.run(['--from', build('1.0.0')], { KOTHAR_INSTALL_OS: 'Linux' })
  const folder = build('1.0.1')
  const tarball = join(tempDir(), 'kothar-server-1.0.1.tar.gz')
  expect(spawnSync('tar', ['-czf', tarball, '-C', join(folder, '..'), 'kothar-server']).status).toBe(0)
  m.resetLog()
  const { code, out, err, calls } = m.run(['--from', tarball], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(out).toContain('Kothar server 1.0.1')
  expect(calls).toContain('systemctl --user restart kothar-server.service')
  expect(err).not.toContain('Lingering is off')
  expect(err).not.toContain('Bubblewrap')
})

it('says when bubblewrap is there but cannot make a sandbox', () => {
  const m = machine({ bwrap: 'fails' })
  const { err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(err).toMatch(/(AppArmor stops bubblewrap|can't make a sandbox here)/)
})

it('leaves a kothar command that is not its own alone', () => {
  const m = machine()
  mkdirSync(join(m.home, '.local', 'bin'), { recursive: true })
  writeFileSync(join(m.home, '.local', 'bin', 'kothar'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
  const { code, err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(1)
  expect(err).toContain("isn't Kothar's server launcher")
  expect(readFileSync(join(m.home, '.local', 'bin', 'kothar'), 'utf8')).toBe('#!/bin/sh\necho mine\n')
})

it('refuses a Node.js that is too old', () => {
  const m = machine()
  fake(m.bin, 'node', 'echo 20.11.0')
  const { code, err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(1)
  expect(err).toContain('needs Node.js 26 or newer; this one is 20.11.0')
  expect(existsSync(join(m.home, '.local'))).toBe(false)
})

it('installs on macOS as a launchd agent with the home folder filled in, and loads it once', () => {
  const m = machine()
  const first = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Darwin' })
  expect(first.code).toBe(0)
  const plist = readFileSync(join(m.home, 'Library', 'LaunchAgents', 'com.kothar.server.plist'), 'utf8')
  expect(plist).toContain(`<string>${m.home}/.local/bin/kothar</string>`)
  expect(plist).not.toContain('@HOME@')
  expect(first.calls.some((c) => /^launchctl bootstrap gui\/\d+ /.test(c))).toBe(true)
  m.resetLog()
  const second = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Darwin' })
  expect(second.code).toBe(0)
  expect(second.calls.filter((c) => !c.startsWith('launchctl print'))).toEqual([])
})
