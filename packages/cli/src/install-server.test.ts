import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'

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

// /usr/bin and /bin as links, made once, without bwrap: the script sees only the bubblewrap a test fakes, also on a
// machine that has one (GitHub's runner does).
let systemBin: string | undefined
function system() {
  if (systemBin) return systemBin
  const dir = mkdtempSync(join(tmpdir(), 'kothar-install-bin-'))
  const linked = new Set(['bwrap'])
  for (const from of ['/usr/bin', '/bin']) {
    for (const name of readdirSync(from)) {
      if (linked.has(name)) continue
      linked.add(name)
      symlinkSync(join(from, name), join(dir, name))
    }
  }
  systemBin = dir
  return dir
}
afterAll(() => {
  if (systemBin) rmSync(systemBin, { recursive: true, force: true })
})

const fake = (dir: string, name: string, body: string) => writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })

// A pretend server build, laid out as npm run package:server lays it out, whose `server status` just answers.
function build(version = '9.9.9') {
  const root = join(tempDir(), 'kothar-server')
  mkdirSync(join(root, 'lib'), { recursive: true })
  mkdirSync(join(root, 'extensions', 'home'), { recursive: true })
  writeFileSync(join(root, 'VERSION'), `${version}\n`)
  // KOTHAR_FAKE_RUNNING: the version a server left running from before answers with, every time. KOTHAR_FAKE_ANSWERS:
  // the versions it answers with, one per call and the last one from then on ('?' for no version), counted in
  // KOTHAR_FAKE_COUNTER.
  writeFileSync(join(root, 'lib', 'kothar.mjs'), `import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const { KOTHAR_FAKE_RUNNING: running, KOTHAR_FAKE_ANSWERS: answers, KOTHAR_FAKE_COUNTER: counter } = process.env
let answer = running || '${version}'
if (answers && counter) {
  const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0
  writeFileSync(counter, String(n + 1))
  const list = answers.split(',')
  answer = list[Math.min(n, list.length - 1)]
}
// kothar server engines …: written to KOTHAR_FAKE_ENGINES (one call per line), exiting KOTHAR_FAKE_ENGINES_EXIT.
if (process.argv[3] === 'engines') {
  if (process.env.KOTHAR_FAKE_ENGINES) writeFileSync(process.env.KOTHAR_FAKE_ENGINES, process.argv.slice(2).join(' ') + '\\n', { flag: 'a' })
  process.exit(Number(process.env.KOTHAR_FAKE_ENGINES_EXIT || 0))
}
if (process.argv[2] === 'server') console.log(answer === '?' ? 'Kothar server' : 'Kothar server ' + answer)
`)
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
  // launchctl print succeeds once something was bootstrapped, as launchd does. As on a real Mac, bootout returns while
  // the old server is still stopping: print still finds it (the next KOTHAR_FAKE_STOPPING prints, none by default) and
  // bootstrap fails meanwhile. KOTHAR_FAKE_KICKSTART=fail: kickstart fails. KOTHAR_FAKE_DOMAIN=none: the user's gui
  // domain can't be reached, so everything fails, as over ssh on a Mac no one is logged in to.
  fake(bin, 'launchctl', `echo "launchctl $*" >> '${log}'
stopping='${base}/stopping'
if [ "$KOTHAR_FAKE_DOMAIN" = none ]; then echo 'Could not find domain for user gui: 501' >&2; exit 112; fi
case "$1" in
  print)
    # The domain itself, not a service in it.
    case "$2" in gui/*/*) ;; *) exit 0 ;; esac
    if [ -f "$stopping" ]; then
      n=$(cat "$stopping")
      if [ "$n" -gt 0 ] 2>/dev/null; then echo $((n - 1)) > "$stopping"; exit 0; fi
      rm -f "$stopping"
    fi
    [ -f '${base}/loaded' ] ;;
  bootstrap)
    if [ -f "$stopping" ] || [ -f '${base}/loaded' ]; then echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; fi
    touch '${base}/loaded' ;;
  bootout) rm -f '${base}/loaded'; echo "$KOTHAR_FAKE_STOPPING" > "$stopping" ;;
  kickstart) [ "$KOTHAR_FAKE_KICKSTART" != fail ] || { echo 'Could not kickstart service: 1: Operation not permitted' >&2; exit 1; } ;;
esac`)
  if (bwrap) fake(bin, 'bwrap', bwrap === 'works' ? 'exit 0' : 'exit 1')
  const run = (args: string[], env: Record<string, string> = {}) => {
    const result = spawnSync('sh', [script, ...args], {
      // The Node.js running these tests, after the fakes (a test's fake node still wins): CI's lives outside /usr/bin.
      env: { HOME: home, PATH: `${bin}:${join(home, '.local', 'bin')}:${dirname(process.execPath)}:${system()}`, TMPDIR: base, ...env },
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
  // An upgrade restarts the server, which stops replies running there: said before it happens.
  expect(out).toContain('Replies running now stop where they got to')
  expect(err).not.toContain('Lingering is off')
  expect(err).not.toContain('Bubblewrap')
})

it('says when bubblewrap is there but cannot make a sandbox', () => {
  const m = machine({ bwrap: 'fails' })
  const { err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(err).toMatch(/(AppArmor stops bubblewrap|can't make a sandbox here)/)
})

it("finds a bubblewrap in ~/.local/bin, as the server does, even when this shell's PATH lacks it", () => {
  // Found on kothar-ci: a bwrap put in ~/.local/bin (no sudo) was used by the server, yet the installer, run over a
  // non-interactive ssh without ~/.local/bin on PATH, said it wasn't installed.
  const m = machine()
  mkdirSync(join(m.home, '.local', 'bin'), { recursive: true })
  fake(join(m.home, '.local', 'bin'), 'bwrap', 'exit 0')
  const { code, err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux', PATH: `${m.bin}:${dirname(process.execPath)}:${system()}` })
  expect(code).toBe(0)
  expect(err).not.toContain('Bubblewrap')
})

it('says how to sandbox without sudo when bubblewrap is missing, and what lingering off means without sudo', () => {
  const m = machine()
  const { err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux', PATH: `${m.bin}:${dirname(process.execPath)}:${system()}` })
  expect(err).toContain("Bubblewrap isn't installed")
  expect(err).toContain('~/.local/bin/bwrap')
  expect(err).toContain('sudo loginctl enable-linger')
  expect(err).toMatch(/Without sudo, ask whoever runs this computer/)
})

it('--uninstall stops and removes the service, the kothar command and the server, and keeps chats and settings', () => {
  const m = machine({ bwrap: 'works' })
  expect(m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  const data = join(m.home, '.local', 'share', 'kothar')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'settings.json'), '{}')
  m.resetLog()
  const { code, out, calls } = m.run(['--uninstall'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(calls).toEqual(expect.arrayContaining(['systemctl --user disable --now kothar-server.service', 'systemctl --user daemon-reload']))
  expect(existsSync(join(m.home, '.config', 'systemd', 'user', 'kothar-server.service'))).toBe(false)
  expect(existsSync(join(m.home, '.local', 'bin', 'kothar'))).toBe(false)
  expect(existsSync(join(m.home, '.local', 'lib', 'kothar-server'))).toBe(false)
  expect(readFileSync(join(data, 'settings.json'), 'utf8')).toBe('{}')
  expect(out).toContain('Removed Kothar server')
  expect(out).toContain(data)
  // Again: nothing left to remove, and it says so.
  const again = m.run(['--uninstall'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(again.code).toBe(0)
  expect(again.out).toContain("Kothar server isn't installed here")
})

it("--uninstall doesn't say the server stopped when it couldn't reach systemd", () => {
  const m = machine({ bwrap: 'works' })
  expect(m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  fake(m.bin, 'systemctl', 'exit 1')
  const { code, out, err } = m.run(['--uninstall'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(out).not.toContain('Nothing of it runs now')
  expect(err).toContain('It may still be running')
  expect(err).toContain('systemctl --user stop kothar-server.service')
})

// A Mac with the server installed and loaded, and a sleep that notes whether the server's files are still there.
function macToUninstall() {
  const m = machine()
  expect(m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Darwin' }).code).toBe(0)
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  const plist = join(m.home, 'Library', 'LaunchAgents', 'com.kothar.server.plist')
  const sleeps = join(m.base, 'sleeps.log')
  writeFileSync(sleeps, '')
  fake(m.bin, 'sleep', `[ -f '${lib}/9.9.9/VERSION' ] && [ -f '${plist}' ] && echo "$* there" >> '${sleeps}' || echo "$* gone" >> '${sleeps}'`)
  m.resetLog()
  const uninstall = (env: Record<string, string> = {}) => {
    const result = m.run(['--uninstall'], { KOTHAR_INSTALL_OS: 'Darwin', ...env })
    return { ...result, launchd: result.calls.map((c) => c.replace(/^launchctl /, '').replace(/gui\/\d+/, 'gui')) }
  }
  const left = () => [lib, plist, join(m.home, '.local', 'bin', 'kothar')].filter((path) => existsSync(path))
  return { uninstall, left, sleeps: () => readFileSync(sleeps, 'utf8').trim().split('\n').filter(Boolean) }
}

it('--uninstall on macOS waits for the server to stop before it removes its files and says nothing runs', () => {
  const m = macToUninstall()
  const { code, out, err, launchd } = m.uninstall({ KOTHAR_FAKE_STOPPING: '3' })
  expect(code).toBe(0)
  expect(launchd).toEqual(['print gui/com.kothar.server', 'bootout gui/com.kothar.server', ...Array(4).fill('print gui/com.kothar.server'), 'print gui'])
  expect(m.sleeps()).toEqual(Array(3).fill('0.5 there'))
  // The wait can be long, so it's said first.
  expect(out).toMatch(/^Stopping Kothar's server\. If replies are running, this can take up to 90 s\.\nRemoved Kothar server\. Nothing of it runs now\.$/m)
  expect(err).toBe('')
  expect(m.left()).toEqual([])
})

it("--uninstall on macOS doesn't say the server stopped when it never does, and says what to run", () => {
  const m = macToUninstall()
  const { code, out, err } = m.uninstall({ KOTHAR_FAKE_STOPPING: '1000' })
  expect(code).toBe(0)
  // As long as an install waits.
  expect(m.sleeps()).toEqual(Array(200).fill('0.5 there'))
  expect(out).toContain('Removed Kothar server.\n')
  expect(out).not.toContain('Nothing of it runs now')
  expect(err).toMatch(/^It may still be running: it hadn't stopped after 100 s\. If launchctl print gui\/\d+\/com\.kothar\.server still finds it, run: launchctl bootout gui\/\d+\/com\.kothar\.server$/m)
  expect(m.left()).toEqual([])
})

it("--uninstall on macOS doesn't take a launchd it can't reach for a server that stopped", () => {
  const m = macToUninstall()
  const { code, out, err } = m.uninstall({ KOTHAR_FAKE_DOMAIN: 'none' })
  expect(code).toBe(0)
  expect(m.sleeps()).toEqual([])
  expect(out).not.toContain('Nothing of it runs now')
  expect(err).toMatch(/^It may still be running: this login couldn't reach launchd to stop it\. In Terminal on this Mac, logged in as \S+, run: launchctl bootout gui\/\d+\/com\.kothar\.server$/m)
  expect(m.left()).toEqual([])
})

it('--uninstall leaves a kothar command that is not its own, and a kothar-server that is a link', () => {
  const m = machine()
  const bin = join(m.home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'kothar'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
  const elsewhere = join(m.base, 'elsewhere')
  mkdirSync(elsewhere)
  writeFileSync(join(elsewhere, 'keep'), 'x')
  mkdirSync(join(m.home, '.local', 'lib'), { recursive: true })
  symlinkSync(elsewhere, join(m.home, '.local', 'lib', 'kothar-server'))
  const { code } = m.run(['--uninstall'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(readFileSync(join(bin, 'kothar'), 'utf8')).toContain('mine')
  expect(existsSync(join(elsewhere, 'keep'))).toBe(true)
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

it('refuses someone else\'s kothar command before installing anything', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  expect(m.run(['--from', build('1.0.0')], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  writeFileSync(join(m.home, '.local', 'bin', 'kothar'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
  const before = snapshot(m.home)
  m.resetLog()
  const { code, err, calls } = m.run(['--from', build('1.0.1')], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(1)
  expect(err).toContain("isn't Kothar's server launcher")
  // Nothing moved: no new version copied in, current still the old one, no service touched.
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', 'current'])
  expect(readlinkSync(join(lib, 'current'))).toBe('1.0.0')
  expect(snapshot(m.home)).toEqual(before)
  expect(calls).toEqual([])
})

// The folder a version lives in, with the files a Kothar server build has.
function installed(lib: string, name: string, version = name) {
  mkdirSync(join(lib, name, 'lib'), { recursive: true })
  writeFileSync(join(lib, name, 'VERSION'), `${version}\n`)
  writeFileSync(join(lib, name, 'lib', 'kothar.mjs'), '\n')
}

it('keeps the version in use and the one before it, and removes only older Kothar versions', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  for (const version of ['1.0.0', '1.0.1', '1.0.2']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  expect(readdirSync(lib).sort()).toEqual(['1.0.1', '1.0.2', 'current'])
  // Installing the same version again removes nothing: the one before it stays.
  expect(m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  expect(readdirSync(lib).sort()).toEqual(['1.0.1', '1.0.2', 'current'])
  // Back to an older one: it and the one it replaces stay.
  expect(m.run(['--from', build('1.0.1')], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  expect(readdirSync(lib).sort()).toEqual(['1.0.1', '1.0.2', 'current'])
  expect(readlinkSync(join(lib, 'current'))).toBe('1.0.1')
})

it('keeps every older version while the service is not restarted: --no-start, or no systemd to reach', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  expect(m.run(['--from', build('1.0.0')], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  // The server started above still runs from 1.0.0.
  for (const version of ['1.1.0', '1.2.0']) {
    const { code, out } = m.run(['--from', build(version), '--no-start'], { KOTHAR_INSTALL_OS: 'Linux' })
    expect(code).toBe(0)
    expect(out).not.toContain('Removed')
    if (version === '1.2.0') expect(out).toContain("Kept older Kothar server versions: the service wasn't restarted, so a running server may still use one.")
  }
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', '1.1.0', '1.2.0', 'current'])
  const dry = m.run(['--from', build('1.3.0'), '--no-start', '--dry-run'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(dry.out).not.toContain('Would remove')
  expect(dry.out).toContain('Kept older Kothar server versions')

  // systemd out of reach: nothing restarted, so nothing removed either.
  fake(m.bin, 'systemctl', 'exit 1')
  const { code, out, err } = m.run(['--from', build('1.3.0')], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(err).toContain("can't reach your systemd user manager")
  expect(out).toContain('Kept older Kothar server versions')
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', '1.1.0', '1.2.0', '1.3.0', 'current'])

  // Restarted and answering as the new version: now the older ones go.
  fake(m.bin, 'systemctl', 'exit 0')
  const done = m.run(['--from', build('1.4.0')], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(done.code).toBe(0)
  expect(done.out).not.toContain('Kept older')
  expect(readdirSync(lib).sort()).toEqual(['1.3.0', '1.4.0', 'current'])
})

it('keeps older versions when the server that answers after the restart is not the new version', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  for (const version of ['1.0.0', '1.0.1']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  // The installer waits out its 15 s for the right version; a sleep that returns at once keeps this test quick.
  fake(m.bin, 'sleep', `echo "sleep $*" >> '${join(m.base, 'sleeps.log')}'`)
  const { code, out, err } = m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Linux', KOTHAR_FAKE_RUNNING: '1.0.1' })
  expect(code).toBe(1)
  expect(out).toContain("Kept older Kothar server versions: the server that answered isn't 1.0.2.")
  expect(err).toContain("The Kothar server that answered isn't 1.0.2.")
  expect(err).toContain('or is the old one still finishing a reply?')
  // It asked again for the whole 15 s before deciding: 30 tries, half a second apart.
  expect(readFileSync(join(m.base, 'sleeps.log'), 'utf8').trim().split('\n')).toEqual(Array(29).fill('sleep 0.5'))
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', '1.0.1', '1.0.2', 'current'])
})

it('waits while the old server still answers as it closes, then removes older versions once the new one answers', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  fake(m.bin, 'sleep', 'exit 0')
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  for (const version of ['1.0.0', '1.0.1']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  const counter = join(m.base, 'answers')
  const { code, out, err } = m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Linux', KOTHAR_FAKE_ANSWERS: '1.0.1,1.0.1,1.0.2', KOTHAR_FAKE_COUNTER: counter })
  expect(err).not.toContain("that answered isn't")
  expect(code).toBe(0)
  expect(readFileSync(counter, 'utf8')).toBe('3')
  expect(out).toContain('Kothar server 1.0.2')
  expect(out).not.toContain('Kothar server 1.0.1')
  expect(out).not.toContain('Kept older')
  expect(readdirSync(lib).sort()).toEqual(['1.0.1', '1.0.2', 'current'])
})

it('does not claim another version answered when the server never says its version', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  fake(m.bin, 'sleep', 'exit 0')
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  for (const version of ['1.0.0', '1.0.1']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  const counter = join(m.base, 'answers')
  const { code, out, err } = m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Linux', KOTHAR_FAKE_ANSWERS: '1.0.1,?', KOTHAR_FAKE_COUNTER: counter })
  expect(code).toBe(1)
  expect(readFileSync(counter, 'utf8')).toBe('30')
  expect(err).not.toContain("that answered isn't")
  expect(err).toContain("A Kothar server answered but didn't say its version")
  expect(out).toContain("Kept older Kothar server versions: the server that answered didn't say which version it is.")
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', '1.0.1', '1.0.2', 'current'])
})

it('removes only real folders right inside kothar-server that hold a Kothar build, whatever their names', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  expect(m.run(['--from', build('1.0.0')], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  // Old Kothar versions with odd names: all go.
  for (const name of ['0.9.0', '-rf', 'a b', '* ', "it's"]) installed(lib, name, '0.9.0')
  // Not Kothar's, or not safe to follow: all stay.
  mkdirSync(join(lib, 'notes'))
  writeFileSync(join(lib, 'notes', 'todo.txt'), 'keep\n')
  mkdirSync(join(lib, 'version-only'))
  writeFileSync(join(lib, 'version-only', 'VERSION'), '0.1.0\n')
  writeFileSync(join(lib, 'a-file'), 'keep\n')
  const elsewhere = join(m.base, 'elsewhere')
  installed(elsewhere, '0.8.0')
  symlinkSync(join(elsewhere, '0.8.0'), join(lib, 'linked'))
  // VERSION itself a link to a Kothar file elsewhere: not a Kothar build here.
  mkdirSync(join(lib, 'linked-version', 'lib'), { recursive: true })
  writeFileSync(join(lib, 'linked-version', 'lib', 'kothar.mjs'), '\n')
  symlinkSync(join(elsewhere, '0.8.0', 'VERSION'), join(lib, 'linked-version', 'VERSION'))

  const { code, out } = m.run(['--from', build('1.0.1')], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(code).toBe(0)
  expect(out).toContain('Removed Kothar server 0.9.0')
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', '1.0.1', 'a-file', 'current', 'linked', 'linked-version', 'notes', 'version-only'])
  expect(readFileSync(join(lib, 'notes', 'todo.txt'), 'utf8')).toBe('keep\n')
  expect(existsSync(join(elsewhere, '0.8.0', 'VERSION'))).toBe(true)
})

it('removes nothing when kothar-server is itself a link, and says on a dry run what it would remove', () => {
  const m = machine({ linger: 'yes', bwrap: 'works' })
  const real = join(m.base, 'real-lib')
  mkdirSync(real)
  mkdirSync(join(m.home, '.local', 'lib'), { recursive: true })
  symlinkSync(real, join(m.home, '.local', 'lib', 'kothar-server'))
  for (const version of ['1.0.0', '1.0.1', '1.0.2']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Linux' }).code).toBe(0)
  expect(readdirSync(real).sort()).toEqual(['1.0.0', '1.0.1', '1.0.2', 'current'])

  const d = machine({ linger: 'yes', bwrap: 'works' })
  const lib = join(d.home, '.local', 'lib', 'kothar-server')
  for (const version of ['1.0.0', '1.0.1']) d.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Linux' })
  installed(lib, '0.9.0')
  const dry = d.run(['--from', build('1.0.2'), '--dry-run'], { KOTHAR_INSTALL_OS: 'Linux' })
  expect(dry.code).toBe(0)
  expect(dry.out).toContain('Would remove Kothar server 0.9.0')
  expect(dry.out).toContain('Would remove Kothar server 1.0.0')
  expect(readdirSync(lib).sort()).toEqual(['0.9.0', '1.0.0', '1.0.1', 'current'])
})

it('stops before touching anything when HOME is empty', () => {
  const m = machine()
  const { code, err } = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Linux', HOME: '' })
  expect(code).not.toBe(0)
  expect(err).toContain('needs HOME to be set')
  expect(readdirSync(m.home)).toEqual([])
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
  // launchd's own default kills the server 5 s after asking it to stop, before it can stop its engines.
  expect(plist).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>90<\/integer>/)
  expect(first.calls.some((c) => /^launchctl bootstrap gui\/\d+ /.test(c))).toBe(true)
  m.resetLog()
  const second = m.run(['--from', build()], { KOTHAR_INSTALL_OS: 'Darwin' })
  expect(second.code).toBe(0)
  expect(second.calls.filter((c) => !c.startsWith('launchctl print'))).toEqual([])
  expect(second.out).not.toContain('Restarting')
})

// A Mac that installed 1.0.0 and 1.0.1, its plist an older one than the build's (so the next install reloads it), and
// a sleep that only notes its calls.
function macWithOldPlist() {
  const m = machine()
  for (const version of ['1.0.0', '1.0.1']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Darwin' }).code).toBe(0)
  const plist = join(m.home, 'Library', 'LaunchAgents', 'com.kothar.server.plist')
  writeFileSync(plist, `${readFileSync(plist, 'utf8')}<!-- an older plist -->\n`)
  const sleeps = join(m.base, 'sleeps.log')
  writeFileSync(sleeps, '')
  fake(m.bin, 'sleep', `echo "sleep $*" >> '${sleeps}'`)
  m.resetLog()
  return { ...m, lib: join(m.home, '.local', 'lib', 'kothar-server'), sleeps: () => readFileSync(sleeps, 'utf8').trim().split('\n').filter(Boolean) }
}

it('on macOS, waits for the old server to stop after bootout before loading the new one, then removes older versions', () => {
  const m = macWithOldPlist()
  const { code, out, err, calls } = m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Darwin', KOTHAR_FAKE_STOPPING: '3' })
  // The wait can be long, so it isn't silent.
  expect(out).toContain("Restarting Kothar's server. If replies are running, this can take up to 90 s.")
  expect(err).not.toContain('Bootstrap failed')
  expect(code).toBe(0)
  const launchd = calls.filter((c) => c.startsWith('launchctl ')).map((c) => c.split(' ')[1])
  expect(launchd).toEqual(['print', 'bootout', 'print', 'print', 'print', 'print', 'bootstrap'])
  expect(m.sleeps()).toEqual(Array(3).fill('sleep 0.5'))
  expect(readdirSync(m.lib).sort()).toEqual(['1.0.1', '1.0.2', 'current'])
})

it('on macOS, keeps older versions and says what to run when the old server never stops', () => {
  const m = macWithOldPlist()
  const { code, out, err, calls } = m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Darwin', KOTHAR_FAKE_STOPPING: '1000' })
  expect(code).toBe(1)
  expect(err).toMatch(/The old Kothar server still hadn't stopped after 100 s, so the new one wasn't started\. Once launchctl print gui\/\d+\/com\.kothar\.server no longer finds it, run: launchctl bootstrap gui\/\d+ \S+com\.kothar\.server\.plist$/m)
  expect(out).toContain("Kept older Kothar server versions: the old server didn't stop.")
  expect(calls.some((c) => c.startsWith('launchctl bootstrap'))).toBe(false)
  // A little over the plist's 90 s: 200 waits, half a second apart.
  expect(m.sleeps()).toEqual(Array(200).fill('sleep 0.5'))
  expect(readdirSync(m.lib).sort()).toEqual(['1.0.0', '1.0.1', '1.0.2', 'current'])
})

it('on macOS, keeps older versions and says what to run when launchd cannot restart the server', () => {
  const m = machine()
  const lib = join(m.home, '.local', 'lib', 'kothar-server')
  for (const version of ['1.0.0', '1.0.1']) expect(m.run(['--from', build(version)], { KOTHAR_INSTALL_OS: 'Darwin' }).code).toBe(0)
  m.resetLog()
  // Only the server changed, not the plist: kickstart -k restarts it.
  const { code, out, err, calls } = m.run(['--from', build('1.0.2')], { KOTHAR_INSTALL_OS: 'Darwin', KOTHAR_FAKE_KICKSTART: 'fail' })
  expect(calls.some((c) => c.startsWith('launchctl kickstart -k '))).toBe(true)
  expect(out).toContain("Restarting Kothar's server.")
  expect(code).toBe(1)
  expect(err).toContain('Could not kickstart service')
  expect(err).toMatch(/launchd couldn't start Kothar's server \(its reason is above\)\. Try again with: launchctl kickstart -k gui\/\d+\/com\.kothar\.server$/m)
  expect(out).toContain("Kept older Kothar server versions: the new one didn't start.")
  expect(readdirSync(lib).sort()).toEqual(['1.0.0', '1.0.1', '1.0.2', 'current'])
})

describe('engines', () => {
  const engineCalls = (m: ReturnType<typeof machine>) => {
    const file = join(m.base, 'engines.log')
    return { env: { KOTHAR_INSTALL_OS: 'Linux', KOTHAR_FAKE_ENGINES: file }, calls: () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []) }
  }

  it('with no terminal and no --engines, installs none and says how to see them', () => {
    const m = machine()
    const e = engineCalls(m)
    const { code, out } = m.run(['--from', build()], e.env)
    expect(code).toBe(0)
    expect(out).toContain('See which: kothar server engines')
    expect(e.calls()).toEqual([])
  })

  it('installs the engines --engines names, without asking, once the server answers', () => {
    const m = machine()
    const e = engineCalls(m)
    const { code } = m.run(['--from', build(), '--engines', 'claude-code,codex'], e.env)
    expect(code).toBe(0)
    expect(e.calls()).toEqual(['server engines install --yes claude-code codex'])
    expect(m.run(['--from', build(), '--engines=none'], e.env).code).toBe(0)
    expect(e.calls()).toHaveLength(1)
  })

  it('keeps the server installed when an engine install fails, and says so', () => {
    const m = machine()
    const e = engineCalls(m)
    const { code, err } = m.run(['--from', build(), '--engines', 'codex'], { ...e.env, KOTHAR_FAKE_ENGINES_EXIT: '1' })
    expect(code).toBe(0)
    expect(err).toContain("Kothar's server is installed, but not every engine is")
    expect(existsSync(join(m.home, '.local', 'bin', 'kothar'))).toBe(true)
  })

  it('also installs them with --no-start, and only says so on a dry run', () => {
    const m = machine()
    const e = engineCalls(m)
    expect(m.run(['--from', build(), '--no-start', '--engines', 'codex'], e.env).code).toBe(0)
    expect(e.calls()).toEqual(['server engines install --yes codex'])
    const dry = machine()
    const d = engineCalls(dry)
    const { out } = dry.run(['--from', build(), '--dry-run', '--engines', 'codex'], d.env)
    expect(out).toContain('Would install engines: codex')
    expect(d.calls()).toEqual([])
  })

  it('refuses an --engines list that is not engine names, before installing anything', () => {
    const m = machine()
    const { code, err } = m.run(['--from', build(), '--engines', 'codex;rm -rf ~'], { KOTHAR_INSTALL_OS: 'Linux' })
    expect(code).toBe(2)
    expect(err).toContain('--engines takes engine names')
    expect(readdirSync(m.home)).toEqual([])
  })
})
