import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { bwrapPlan, bwrapWorks, findBwrap, NO_BWRAP_HINT, onPath, socketShields } from './bwrap.ts'
import { createLocalMachine, linuxSandboxOf, realPath, sandboxed } from './machine.ts'
import { until } from './test-wait.ts'

const root = realPath(mkdtempSync(join(tmpdir(), 'kothar-bwrap-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let dirs = 0
const newDir = (name = `dir-${++dirs}`) => {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  return dir
}
const home = newDir('home')
// A Unix socket someone listens on at path, until closed.
const listening = (path: string) => new Promise<{ close(): void }>((resolve) => {
  const server = createServer((c) => c.end())
  server.listen(path, () => resolve(server))
})
const plan = (sandbox: Parameters<typeof bwrapPlan>[2], runtimeDir?: string) =>
  bwrapPlan('/bin/true', [], sandbox, { home, realPath, kept: [], ...(runtimeDir && { runtimeDir }) })
// The mounts, as [flag, path] pairs, after the base ones and before the command (where it lands, for a two-path flag).
// A mode (--perms) is left out.
const mounts = (args: string[]) => {
  const start = args.indexOf('--unshare-pid') + 1
  const pairs: [string, string][] = []
  for (let i = start; args[i] !== '--'; ) {
    if (args[i] === '--perms') {
      i += 2
      continue
    }
    const one = ['--tmpfs', '--remount-ro'].includes(args[i]!)
    pairs.push([args[i]!, args[i + (one ? 1 : 2)]!])
    i += one ? 2 : 3
  }
  return pairs
}

describe('the bwrap plan', () => {
  it('binds writable paths over a read-only root, then read-only paths over them', () => {
    const dir = newDir()
    mkdirSync(join(dir, 'locked'))
    const { args } = plan({ writable: [dir], readOnly: [join(dir, 'locked')] })
    expect(args.slice(0, 7)).toEqual(['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'])
    expect(mounts(args)).toEqual([
      ['--bind', dir],
      ['--ro-bind', join(dir, 'locked')],
    ])
    expect(args.slice(args.indexOf('--') + 1)).toEqual(['/bin/true'])
  })

  it('opens a folder for a prefix and pins everything else in it read-only', () => {
    const dir = newDir()
    for (const name of ['auth.json', 'auth.json.lock', 'config.toml']) writeFileSync(join(dir, name), '')
    mkdirSync(join(dir, 'sessions'))
    const { args, gaps } = plan({ writable: [join(dir, 'auth.json*')] })
    expect(mounts(args)).toEqual([
      ['--bind', dir],
      ['--ro-bind', join(dir, 'config.toml')],
      ['--ro-bind', join(dir, 'sessions')],
    ])
    expect(gaps).toEqual([`new files can be created in ${dir}`])
  })

  it("opens only the matching files of a folder that holds a symlink, which can't be pinned", () => {
    const dir = newDir()
    writeFileSync(join(dir, 'auth.json'), '')
    symlinkSync('/etc/hostname', join(dir, 'settings.json'))
    const { args, gaps } = plan({ writable: [join(dir, 'auth.json*')] })
    expect(mounts(args)).toEqual([['--bind', join(dir, 'auth.json')]])
    expect(gaps[0]).toMatch(/only existing files can be written .* holds a symlink \(settings.json\)/)
  })

  it('never opens home, or a folder holding it, for a path that does not exist yet', () => {
    const { args, gaps } = plan({ writable: [join(home, 'not-yet'), join(root, 'nope')] })
    expect(mounts(args)).toEqual([])
    expect(gaps).toHaveLength(2)
  })

  it('skips writable paths whose folder is missing, as there is nothing there to write', () => {
    const { args, gaps } = plan({ writable: [join(home, 'Library', 'Keychains', 'login.keychain-db*')] })
    expect(mounts(args)).toEqual([])
    expect(gaps).toEqual([])
  })

  it('needs no folder opened for a prefix inside a writable folder', () => {
    const dir = newDir()
    writeFileSync(join(dir, 'packed-refs'), '')
    const { args, gaps } = plan({ writable: [dir, join(dir, 'packed-refs*')] })
    expect(mounts(args)).toEqual([['--bind', dir]])
    expect(gaps).toEqual([])
  })

  it('says when a read-only path inside a writable folder does not exist, so it could be made', () => {
    const dir = newDir()
    const { gaps } = plan({ writable: [dir], readOnly: [join(dir, 'hooks'), join(root, 'elsewhere')] })
    expect(gaps).toEqual([`${join(dir, 'hooks')} doesn't exist, so it can be created`])
  })

  it('hides the runtime folder (the session bus) when there is one', () => {
    const runtime = newDir()
    expect(mounts(plan({ writable: [] }, runtime).args)).toEqual([['--tmpfs', runtime]])
    expect(mounts(plan({ writable: [] }, join(root, 'missing')).args)).toEqual([])
  })

  describe('sockets of programs outside', () => {
    const shielded = (sandbox: Parameters<typeof bwrapPlan>[2], options: Omit<Parameters<typeof bwrapPlan>[3], 'home' | 'realPath' | 'kept'>) =>
      bwrapPlan('/bin/true', [], sandbox, { home, realPath, kept: [], ...options })

    it('covers a socket folder with an empty tmpfs and a socket with /dev/null, after everything else', () => {
      const dir = newDir()
      const work = newDir()
      mkdirSync(join(dir, 'tmux-1000'))
      writeFileSync(join(dir, 'supervisor.sock'), '')
      const { args, gaps } = shielded({ writable: [work] }, { shields: [{ path: join(dir, 'tmux-1000') }, { path: join(dir, 'supervisor.sock') }] })
      expect(mounts(args)).toEqual([
        ['--bind', work],
        ['--tmpfs', join(dir, 'tmux-1000')],
        ['--ro-bind', join(dir, 'supervisor.sock')],
      ])
      expect(args[args.indexOf(join(dir, 'supervisor.sock')) - 1]).toBe('/dev/null')
      expect(gaps).toEqual([])
    })

    it('gives a covered folder and the runtime folder mode 700, as tmux refuses one others can read; never a fresh one', () => {
      const tmp = newDir()
      const run = newDir()
      const runtime = newDir()
      mkdirSync(join(tmp, 'tmux-1000'))
      mkdirSync(join(tmp, 'screens'))
      const options = { runtimeDir: runtime, fresh: [run], shields: [{ path: join(tmp, 'tmux-1000'), program: 'tmux', folder: true as const }, { path: join(tmp, 'screens') }] }
      const { args } = shielded({ writable: [] }, options)
      const modes = args.flatMap((arg, i) => (arg === '--tmpfs' ? [[args[i - 2] === '--perms' ? args[i - 1] : 'none', args[i + 1]]] : []))
      expect(modes).toEqual([
        ['none', run],
        ['0700', runtime],
        ['0700', join(tmp, 'tmux-1000')],
        ['0700', join(tmp, 'screens')],
      ])
    })

    it('covers every name matching a prefix, and nothing else', () => {
      const dir = newDir()
      for (const name of ['vscode-ipc-1.sock', 'vscode-ipc-2.sock', 'vscode-typescript1000']) writeFileSync(join(dir, name), '')
      const { args } = shielded({ writable: [] }, { shields: [{ path: join(dir, 'vscode-ipc-*') }] })
      expect(mounts(args).map(([, path]) => path).sort()).toEqual([join(dir, 'vscode-ipc-1.sock'), join(dir, 'vscode-ipc-2.sock')])
    })

    it("makes an installed program's missing folder, mode 700 as it would, so it can be covered; says what it can't cover", () => {
      const dir = newDir()
      const shields = [
        { path: join(dir, 'tmux-1000'), program: 'tmux', folder: true as const },
        { path: join(dir, 'emacs1000'), program: 'emacs', folder: true as const },
        { path: join(dir, 'docker.sock'), program: 'docker' },
        { path: join(dir, 'pm2.sock'), program: 'pm2' },
      ]
      const { args, gaps } = shielded({ writable: [] }, { shields, installed: (program) => program !== 'emacs' && program !== 'pm2' })
      expect(mounts(args)).toEqual([['--tmpfs', join(dir, 'tmux-1000')]])
      expect(statSync(join(dir, 'tmux-1000')).mode & 0o777).toBe(0o700)
      expect(existsSync(join(dir, 'emacs1000'))).toBe(false)
      expect(gaps).toEqual([`${join(dir, 'docker.sock')} doesn't exist yet, so docker could make a socket there that this sandbox reaches`])
    })

    it('makes a shared folder fresh: an empty tmpfs, what was there bound back read-only, shielded entries left out', () => {
      const run = newDir()
      mkdirSync(join(run, 'postgresql'))
      mkdirSync(join(run, 'user', '1000'), { recursive: true })
      mkdirSync(join(run, 'podman'))
      writeFileSync(join(run, 'docker.sock'), '')
      symlinkSync('/dev/shm', join(run, 'shm'))
      const shields = [{ path: join(run, 'docker.sock') }, { path: join(run, 'podman') }, { path: join(run, 'user') }, { path: join(run, 'containerd'), program: 'containerd' }]
      const { args, gaps } = shielded({ writable: [] }, { shields, fresh: [run], runtimeDir: join(run, 'user', '1000'), installed: () => true })
      expect(mounts(args)).toEqual([
        ['--tmpfs', run],
        ['--ro-bind-try', join(run, 'postgresql')],
        ['--symlink', join(run, 'shm')],
        ['--remount-ro', run],
      ])
      expect(args[args.indexOf(join(run, 'shm')) - 1]).toBe('/dev/shm')
      expect(gaps).toEqual([])
    })

    it('covers a shielded folder inside one bound back into a fresh folder', () => {
      const run = newDir()
      mkdirSync(join(run, 'screen', 'S-me'), { recursive: true })
      const { args } = shielded({ writable: [] }, { shields: [{ path: join(run, 'screen', 'S-me') }], fresh: [run] })
      expect(mounts(args)).toEqual([
        ['--tmpfs', run],
        ['--ro-bind-try', join(run, 'screen')],
        ['--tmpfs', join(run, 'screen', 'S-me')],
        ['--remount-ro', run],
      ])
    })

    it('never makes home, a folder holding it, or one the sandbox writes fresh', () => {
      const work = newDir()
      mkdirSync(join(work, 'inner'))
      const { args } = shielded({ writable: [work] }, { fresh: [home, root, join(work, 'inner')] })
      expect(mounts(args)).toEqual([['--bind', work]])
    })

    it('follows where the environment moves them, and ignores relative paths', () => {
      const env = {
        TMUX_TMPDIR: '/srv/tmux',
        TMUX: '/srv/other/default,123,0',
        DOCKER_HOST: 'unix:///srv/docker.sock',
        CONTAINER_HOST: 'unix:///srv/podman.sock',
        PM2_HOME: '/srv/pm2',
        ZELLIJ_SOCKET_DIR: 'relative',
        EMACS_SOCKET_NAME: 'server',
      }
      const { shields, fresh } = socketShields(env, '/home/me', 1000, 'me')
      const paths = shields.map((shield) => shield.path)
      expect(paths).toEqual(expect.arrayContaining(['/srv/tmux/tmux-1000', '/srv/other/default', '/srv/docker.sock', '/srv/podman.sock', '/srv/pm2/rpc.sock', '/run/docker.sock', '/tmp/zellij-1000']))
      expect(paths).not.toContain('/tmp/tmux-1000')
      expect(paths.filter((path) => !path.startsWith('/'))).toEqual([])
      expect(paths).not.toContain('relative')
      expect(fresh).toEqual(expect.arrayContaining(['/run', '/srv/pm2']))
      expect(socketShields({}, '/home/me', 1000, 'me').shields.map((shield) => shield.path)).toContain('/home/me/.pm2/pub.sock')
    })

    it("covers $TMUX's socket alone, and its folder only when that is tmux's own per-user one", () => {
      const paths = (TMUX: string) => socketShields({ TMUX }, '/home/me', 1000, 'me').shields.map((shield) => shield.path)
      expect(paths('/home/me/project/tmux.sock,1,0')).toContain('/home/me/project/tmux.sock')
      expect(paths('/home/me/project/tmux.sock,1,0')).not.toContain('/home/me/project')
      expect(paths('/home/me/tmux.sock,1,0')).not.toContain('/home/me')
      expect(paths('/tmp/tmux.sock,1,0')).not.toContain('/tmp')
      expect(paths('/srv/tmux-1000/default,1,0')).toContain('/srv/tmux-1000')
    })

    it("never covers a folder that is or holds home, a writable path or a read-only one: hides the sockets in it, says the gap", async () => {
      const outer = newDir()
      const work = join(outer, 'project')
      const locked = newDir()
      mkdirSync(work)
      writeFileSync(join(work, 'code.txt'), '')
      const sockets = await Promise.all([join(work, 'zellij.sock'), join(outer, 'screen.sock'), join(locked, 'pm2.sock')].map(listening))
      try {
        const shields = [{ path: work }, { path: outer }, { path: locked }, { path: home }]
        const { args, gaps } = shielded({ writable: [work], readOnly: [join(locked, 'x')] }, { shields })
        expect(mounts(args).filter(([flag]) => flag === '--tmpfs')).toEqual([])
        expect(mounts(args)).toEqual(expect.arrayContaining([['--ro-bind', join(work, 'zellij.sock')], ['--ro-bind', join(outer, 'screen.sock')]]))
        expect(args[args.indexOf(join(work, 'zellij.sock')) - 1]).toBe('/dev/null')
        expect(mounts(args).map(([, path]) => path)).not.toContain(join(work, 'code.txt'))
        expect(gaps).toEqual(expect.arrayContaining([`${work} isn't hidden whole, as the sandbox uses it: a socket made there later is reached`]))
      } finally {
        for (const socket of sockets) socket.close()
      }
    })

    it('never covers a folder inside a writable path, named or through a symlink, but still covers one in home outside them', async () => {
      const outer = newDir()
      const work = join(outer, 'project')
      const src = join(work, 'src')
      const screens = join(outer, '.screen')
      const tmp = newDir()
      mkdirSync(src, { recursive: true })
      mkdirSync(screens)
      writeFileSync(join(src, 'code.txt'), '')
      symlinkSync(src, join(tmp, 'tmux-1000'))
      const socket = await listening(join(src, 'screen.sock'))
      try {
        const shields = [{ path: src }, { path: join(tmp, 'tmux-1000'), folder: true as const }, { path: screens }]
        const { args, gaps } = bwrapPlan('/bin/true', [], { writable: [work] }, { home: outer, realPath, kept: [], shields })
        expect(mounts(args).filter(([flag]) => flag === '--tmpfs')).toEqual([['--tmpfs', screens]])
        expect(mounts(args)).toContainEqual(['--ro-bind', join(src, 'screen.sock')])
        expect(mounts(args).map(([, path]) => path)).not.toContain(join(src, 'code.txt'))
        expect(gaps).toContain(`${src} isn't hidden whole, as the sandbox uses it: a socket made there later is reached`)
      } finally {
        socket.close()
      }
    })

    it('through a symlink, covers only a real socket, never an ordinary file it leads to', async () => {
      const dir = newDir()
      const work = newDir()
      writeFileSync(join(work, 'code.txt'), '')
      const socket = await listening(join(work, 'real.sock'))
      symlinkSync(join(work, 'code.txt'), join(dir, 'tmux.sock'))
      symlinkSync(join(work, 'code.txt'), join(dir, 'vscode-ipc-file'))
      symlinkSync(join(work, 'real.sock'), join(dir, 'vscode-ipc-socket'))
      try {
        const { args } = shielded({ writable: [work] }, { shields: [{ path: join(dir, 'tmux.sock') }, { path: join(dir, 'vscode-ipc-*') }] })
        expect(mounts(args).filter(([flag]) => flag === '--ro-bind')).toEqual([['--ro-bind', join(work, 'real.sock')]])
      } finally {
        socket.close()
      }
    })

    it('covers whole a folder pinned read-only in a folder opened for a new name, but not one in a writable path', async () => {
      for (const writable of ['job-*', 'notyet']) {
        const tmp = newDir()
        const work = newDir()
        mkdirSync(join(tmp, 'tmux-1000'))
        mkdirSync(join(work, 'src'))
        const socket = await listening(join(tmp, 'tmux-1000', 'default'))
        try {
          const shields = [{ path: join(tmp, 'tmux-1000'), program: 'tmux', folder: true as const }, { path: join(work, 'src') }]
          const { args } = shielded({ writable: [join(tmp, writable), work] }, { shields })
          expect(mounts(args)).toContainEqual(['--ro-bind', join(tmp, 'tmux-1000')])
          expect(mounts(args).filter(([flag]) => flag === '--tmpfs')).toEqual([['--tmpfs', join(tmp, 'tmux-1000')]])
        } finally {
          socket.close()
        }
      }
    })

    it('never makes fresh a folder pinned in an opened one (the pin would undo it), and names its sockets instead', async () => {
      const dir = newDir()
      mkdirSync(join(dir, 'lxd'))
      const socket = await listening(join(dir, 'lxd', 'unix.socket'))
      try {
        const { args } = shielded({ writable: [join(dir, 'notyet')] }, { shields: [{ path: join(dir, 'lxd', 'unix.socket') }], fresh: [join(dir, 'lxd')] })
        expect(mounts(args).filter(([flag]) => flag === '--tmpfs')).toEqual([])
        expect(mounts(args).at(-1)).toEqual(['--ro-bind', join(dir, 'lxd', 'unix.socket')])
      } finally {
        socket.close()
      }
    })

    it("covers tmux's own per-user folder whole in a writable /tmp, made first if missing, but no other folder there", async () => {
      const tmp = newDir()
      mkdirSync(join(tmp, 'tmux-1000'))
      mkdirSync(join(tmp, 'zellij-1000'))
      mkdirSync(join(tmp, 'elsewhere'))
      symlinkSync(join(tmp, 'elsewhere'), join(tmp, 'tmux-1001'))
      const socket = await listening(join(tmp, 'zellij-1000', 'session'))
      try {
        const shields = [
          { path: join(tmp, 'tmux-1000'), program: 'tmux', folder: true as const },
          { path: join(tmp, 'tmux-1002'), program: 'tmux', folder: true as const },
          { path: join(tmp, 'tmux-1001'), program: 'tmux', folder: true as const },
          { path: join(tmp, 'zellij-1000'), program: 'zellij', folder: true as const },
        ]
        const { args } = shielded({ writable: [tmp] }, { shields, installed: () => true })
        expect(mounts(args).filter(([flag]) => flag === '--tmpfs')).toEqual([
          ['--tmpfs', join(tmp, 'tmux-1000')],
          ['--tmpfs', join(tmp, 'tmux-1002')],
        ])
        expect(statSync(join(tmp, 'tmux-1002')).mode & 0o777).toBe(0o700)
        expect(mounts(args)).toContainEqual(['--ro-bind', join(tmp, 'zellij-1000', 'session')])
      } finally {
        socket.close()
      }
    })

    it('leaves an ordinary file with a shielded name in a writable path alone, so writes to it stay, and covers it elsewhere', async () => {
      const work = newDir()
      const other = newDir()
      writeFileSync(join(work, 'plain.sock'), '')
      writeFileSync(join(other, 'plain.sock'), '')
      const socket = await listening(join(work, 'real.sock'))
      try {
        const shields = [{ path: join(work, 'plain.sock') }, { path: join(work, 'real.sock') }, { path: join(other, 'plain.sock') }]
        const { args } = shielded({ writable: [work] }, { shields })
        expect(mounts(args).filter(([flag]) => flag === '--ro-bind')).toEqual([
          ['--ro-bind', join(work, 'real.sock')],
          ['--ro-bind', join(other, 'plain.sock')],
        ])
      } finally {
        socket.close()
      }
    })

    it("names LXD's and Incus's sockets outright, as their folder can be entered but not listed, and says what a prefix there misses", async () => {
      const dir = newDir()
      const socket = await listening(join(dir, 'unix.socket'))
      chmodSync(dir, 0o311)
      try {
        const { shields, fresh } = socketShields({ INCUS_DIR: dir }, home, 1000, 'me')
        const { args, gaps } = shielded({ writable: [] }, { shields, fresh })
        expect(mounts(args)).toContainEqual(['--ro-bind', join(dir, 'unix.socket')])
        expect(gaps).toContain(`${dir} can't be listed, so sockets there starting unix.socket other than those named aren't hidden`)
      } finally {
        chmodSync(dir, 0o700)
        socket.close()
      }
      const paths = socketShields({}, home, 1000, 'me').shields.map((shield) => shield.path)
      expect(paths).toEqual(expect.arrayContaining(['/var/lib/incus/unix.socket', '/var/lib/incus/unix.socket.user', '/var/snap/lxd/common/lxd/unix.socket']))
    })

    it('skips a symlink that leads nowhere, or to a folder for a name ending in *, and covers the socket the others lead to', async () => {
      const dir = newDir()
      const target = join(newDir(), 'socket')
      const socket = await listening(target)
      symlinkSync(join(dir, 'nowhere'), join(dir, 'vscode-ipc-dangling'))
      symlinkSync(home, join(dir, 'vscode-ipc-home'))
      symlinkSync(target, join(dir, 'vscode-ipc-real'))
      symlinkSync(join(dir, 'nowhere'), join(dir, 'tmux.sock'))
      try {
        const { args } = shielded({ writable: [] }, { shields: [{ path: join(dir, 'vscode-ipc-*') }, { path: join(dir, 'tmux.sock') }] })
        expect(mounts(args)).toEqual([['--ro-bind', target]])
      } finally {
        socket.close()
      }
    })

    it("hides WSL's interop sockets, through which a Linux process starts Windows programs", () => {
      const paths = socketShields({ WSL_INTEROP: '/run/WSL/8_interop' }, '/home/me', 1000, 'me').shields.map((shield) => shield.path)
      expect(paths).toEqual(expect.arrayContaining(['/run/WSL', '/run/WSL/8_interop']))
    })

    it('finds installed programs on the PATH', () => {
      const bin = newDir()
      writeFileSync(join(bin, 'tmux'), '')
      expect(onPath({ PATH: bin })('tmux')).toBe(true)
      expect(onPath({ PATH: bin })('kothar-no-such-program')).toBe(false)
    })
  })

  it('is what a Linux machine runs a sandboxed command with, temp folder made and set', () => {
    const tmpDir = join(newDir(), '.tmp')
    const linux = { bwrap: '/usr/bin/bwrap', home }
    const jailed = sandboxed('/bin/echo', ['hi'], { writable: [], tmpDir }, 'linux', linux)
    expect(jailed.command).toBe('/usr/bin/bwrap')
    expect(mounts(jailed.args)).toEqual([['--bind', tmpDir]])
    expect(jailed.args.slice(-3)).toEqual(['--', '/bin/echo', 'hi'])
    expect(jailed.env.TMPDIR).toBe(tmpDir)
    expect(existsSync(tmpDir)).toBe(true)
  })

  it('finds bwrap where KOTHAR_BWRAP says, else on the PATH, and says why it cannot sandbox without it', () => {
    const bin = newDir()
    writeFileSync(join(bin, 'bwrap'), '')
    expect(findBwrap({ KOTHAR_BWRAP: join(bin, 'bwrap') })).toBe(join(bin, 'bwrap'))
    expect(findBwrap({ KOTHAR_BWRAP: join(bin, 'none') })).toBeUndefined()
    expect(findBwrap({ PATH: bin })).toBe(join(bin, 'bwrap'))
    expect(bwrapWorks(undefined)).toEqual({ ok: false, why: 'bubblewrap (bwrap) isn’t installed', hint: NO_BWRAP_HINT.missing })
    const broken = bwrapWorks(join(bin, 'bwrap'))
    expect(broken.ok).toBe(false)
  })

  it('refuses a bwrap older than 0.5.0 in one check, saying so, as it can\'t cover a socket; says other failures as they are', () => {
    // Stand-ins: a new one runs anything; an old one stops at --perms as bwrap 0.4 does (its exact words); a broken one
    // fails as a system without user namespaces does.
    const stand = (body: string) => {
      const dir = newDir()
      const script = join(dir, 'bwrap')
      writeFileSync(script, `#!/bin/sh\necho x >> ${JSON.stringify(join(dir, 'calls'))}\n${body}`, { mode: 0o755 })
      return { script, calls: () => readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).length }
    }
    const recent = stand('exit 0\n')
    expect(bwrapWorks(recent.script)).toEqual({ ok: true })
    expect(recent.calls()).toBe(1)
    const old = stand(`case " $* " in *" --perms "*) echo "bwrap: Unknown option --perms" >&2; exit 1;; esac\nexit 0\n`)
    expect(bwrapWorks(old.script)).toEqual({
      ok: false,
      why: `bubblewrap (${old.script}) is too old: Kothar needs 0.5.0 or newer. Install a newer one, or point KOTHAR_BWRAP to it`,
      hint: NO_BWRAP_HINT.old,
    })
    expect(old.calls()).toBe(1)
    expect(linuxSandboxOf({ KOTHAR_BWRAP: old.script }, home, 1000, 'me')).toBeUndefined()
    const broken = stand('echo "bwrap: No permissions to creating new namespace" >&2; exit 1\n')
    expect(bwrapWorks(broken.script)).toEqual({
      ok: false,
      why: `bubblewrap (${broken.script}) can’t make a sandbox here: bwrap: No permissions to creating new namespace`,
      hint: NO_BWRAP_HINT.broken,
    })
  })

  it('hands on a short reason for the user, with no path or bwrap output, from the one check it makes', () => {
    const old = join(newDir(), 'bwrap')
    writeFileSync(old, `#!/bin/sh\necho x >> ${JSON.stringify(`${old}.calls`)}\necho "bwrap: Unknown option --perms" >&2; exit 1\n`, { mode: 0o755 })
    const heard: string[] = []
    expect(linuxSandboxOf({ KOTHAR_BWRAP: old }, home, 1000, 'me', (hint) => heard.push(hint))).toBeUndefined()
    expect(heard).toEqual([NO_BWRAP_HINT.old])
    expect(readFileSync(`${old}.calls`, 'utf8').trim().split('\n')).toHaveLength(1)
    for (const hint of Object.values(NO_BWRAP_HINT)) {
      expect(hint).not.toMatch(/\/|bwrap:/)
      expect(hint).toMatch(/0\.5\.0|log/)
    }
  })

  it('says on the machine why it can’t sandbox, looked up once; a machine that can sandbox, or isn’t Linux, says nothing', () => {
    let looks = 0
    const machine = createLocalMachine({ platform: 'linux', linux: (why) => (looks++, why?.(NO_BWRAP_HINT.missing), undefined) })
    expect(machine.canSandbox).toBe(false)
    expect(machine.whyNoSandbox).toBe(NO_BWRAP_HINT.missing)
    expect(machine.whyNoSandbox).toBe(NO_BWRAP_HINT.missing)
    expect(looks).toBe(1)
    expect(createLocalMachine({ platform: 'linux', linux: { bwrap: '/bin/true', home } }).whyNoSandbox).toBeUndefined()
    expect(createLocalMachine({ platform: 'darwin', linux: (why) => (why?.('x'), undefined) }).whyNoSandbox).toBeUndefined()
  })

  describe('a covered socket gone before bwrap starts', () => {
    // A stand-in bwrap: the first call fails as bwrap does when a path it mounts over is gone (and removes it, as the
    // program did), later ones run the command after `--`. Each call is counted.
    const fakeBwrap = (failAt: string) => {
      const dir = newDir()
      const script = join(dir, 'bwrap')
      writeFileSync(
        script,
        `#!/bin/sh
echo x >> ${JSON.stringify(join(dir, 'calls'))}
if [ ! -e ${JSON.stringify(join(dir, 'failed'))} ]; then
  touch ${JSON.stringify(join(dir, 'failed'))}; rm -f ${JSON.stringify(failAt)}
  echo "bwrap: Can't create file at ${failAt}: Read-only file system" >&2; exit 1
fi
while [ "$1" != "--" ]; do shift; done; shift; exec "$@"
`,
        { mode: 0o755 },
      )
      return { bwrap: script, calls: () => readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).length }
    }

    it('plans again and starts once more, its input sent again', async () => {
      const dir = newDir()
      const socket = join(dir, 'dotnet-diagnostic-1-2-socket')
      writeFileSync(socket, '')
      const fake = fakeBwrap(socket)
      const machine = createLocalMachine({ platform: 'linux', linux: { bwrap: fake.bwrap, home, shields: [{ path: join(dir, 'dotnet-diagnostic-*') }] } })
      const result = await machine.run('/bin/cat', [], { cwd: root, sandbox: { writable: [] }, input: 'the prompt' })
      expect(result).toMatchObject({ code: 0, stdout: 'the prompt' })
      expect(fake.calls()).toBe(2)
    })

    it("doesn't retry any other failure", async () => {
      const fake = fakeBwrap(join(newDir(), 'not-planned'))
      const machine = createLocalMachine({ platform: 'linux', linux: { bwrap: fake.bwrap, home } })
      const result = await machine.run('/bin/cat', [], { cwd: root, sandbox: { writable: [] }, input: 'x' })
      expect(result.code).toBe(1)
      expect(fake.calls()).toBe(1)
    })
  })

  it('makes a Linux machine without a working bwrap refuse to sandbox, never run unsandboxed', () => {
    const machine = createLocalMachine({ platform: 'linux', linux: () => undefined })
    expect(machine.canSandbox).toBe(false)
    expect(() => machine.spawn('/bin/true', [], { cwd: root, sandbox: { writable: [] } })).toThrow(/can't sandbox engines on linux/)
  })
})

// Real processes in a real bwrap: on Linux, where bwrap is installed (or KOTHAR_BWRAP points at one) and can run.
const bwrap = process.platform === 'linux' ? findBwrap(process.env) : undefined
const works = bwrap ? bwrapWorks(bwrap) : { ok: false as const, why: 'not Linux, or no bwrap' }

describe.skipIf(!works.ok)('a sandboxed process on Linux', () => {
  const runtime = newDir('run-user')
  writeFileSync(join(runtime, 'bus'), 'socket stand-in')
  const machine = createLocalMachine({ platform: 'linux', killGraceMs: 200, linux: { bwrap: bwrap!, home, runtimeDir: runtime } })
  const node = process.execPath
  const run = async (script: string, sandbox: Parameters<typeof machine.run>[2]['sandbox']) => {
    const result = await machine.run(node, ['-e', script], { cwd: root, sandbox, timeoutMs: 20_000 })
    if (!result.stdout) throw new Error(result.stderr)
    return JSON.parse(result.stdout)
  }
  const tryWrites = (paths: string[]) => `
    const fs = require('node:fs')
    console.log(JSON.stringify(${JSON.stringify(paths)}.map((path) => {
      try { fs.writeFileSync(path, 'x'); return 'ok' } catch (error) { return error.code }
    })))`

  it('says it can sandbox', () => {
    expect(machine.canSandbox).toBe(true)
  })

  it('writes only inside its writable folders, children included', async () => {
    const [inside, outside] = [newDir(), newDir()]
    expect(await run(tryWrites([join(inside, 'a'), join(outside, 'b'), join(home, 'c')]), { writable: [inside] })).toEqual(['ok', 'EROFS', 'EROFS'])
    const child = `const r = require('node:child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(tryWrites([join(outside, 'd')]))}], { encoding: 'utf8' }); process.stdout.write(r.stdout)`
    expect(await run(child, { writable: [inside] })).toEqual(['EROFS'])
  })

  it("can't write out through a symlink or a hard link it makes, nor replace its writable folder", async () => {
    const [inside, outside] = [newDir(), newDir()]
    writeFileSync(join(outside, 'target'), 'safe')
    const script = `
      const fs = require('node:fs'), out = []
      const tryIt = (f) => { try { f(); out.push('ok') } catch (e) { out.push(e.code) } }
      tryIt(() => fs.symlinkSync(${JSON.stringify(join(outside, 'target'))}, ${JSON.stringify(join(inside, 'link'))}))
      tryIt(() => fs.writeFileSync(${JSON.stringify(join(inside, 'link'))}, 'pwned'))
      tryIt(() => fs.linkSync(${JSON.stringify(join(outside, 'target'))}, ${JSON.stringify(join(inside, 'hard'))}))
      tryIt(() => fs.renameSync(${JSON.stringify(inside)}, ${JSON.stringify(`${inside}-moved`)}))
      console.log(JSON.stringify(out))`
    expect(await run(script, { writable: [inside] })).toEqual(['ok', 'EROFS', 'EXDEV', 'EROFS'])
    expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('safe')
  })

  it('writes a symlinked writable folder through its real path', async () => {
    const real = newDir()
    const link = join(root, `link-${dirs}`)
    symlinkSync(real, link)
    expect(await run(tryWrites([join(link, 'a'), join(real, 'b')]), { writable: [link] })).toEqual(['ok', 'ok'])
  })

  it("can't write the main folder or ~/.ssh, but reads them, as on macOS", async () => {
    const garage = newDir('home/Library/Kothar')
    mkdirSync(join(home, '.ssh'), { recursive: true })
    writeFileSync(join(home, '.ssh', 'id_ed25519'), 'key')
    const work = newDir()
    const key = join(home, '.ssh', 'id_ed25519')
    const script = `
      const fs = require('node:fs')
      const write = (path) => { try { fs.writeFileSync(path, 'x'); return 'ok' } catch (error) { return error.code } }
      console.log(JSON.stringify([fs.readFileSync(${JSON.stringify(key)}, 'utf8'), write(${JSON.stringify(join(garage, 'settings.json'))}), write(${JSON.stringify(join(home, '.ssh', 'authorized_keys'))})]))`
    expect(await run(script, { writable: [work] })).toEqual(['key', 'EROFS', 'EROFS'])
  })

  it('keeps read-only paths inside a writable folder: no write, delete, rename or replace', async () => {
    const dir = newDir()
    mkdirSync(join(dir, 'hooks'))
    writeFileSync(join(dir, 'config'), 'safe')
    const script = `
      const fs = require('node:fs'), out = []
      const tryIt = (f) => { try { f(); out.push('ok') } catch (e) { out.push(e.code) } }
      tryIt(() => fs.writeFileSync(${JSON.stringify(join(dir, 'config'))}, 'x'))
      tryIt(() => fs.unlinkSync(${JSON.stringify(join(dir, 'config'))}))
      tryIt(() => fs.writeFileSync(${JSON.stringify(join(dir, 'new'))}, 'x')); tryIt(() => fs.renameSync(${JSON.stringify(join(dir, 'new'))}, ${JSON.stringify(join(dir, 'config'))}))
      tryIt(() => fs.writeFileSync(${JSON.stringify(join(dir, 'hooks', 'pre-commit'))}, 'x'))
      console.log(JSON.stringify(out))`
    expect(await run(script, { writable: [dir], readOnly: [join(dir, 'config'), join(dir, 'hooks')] })).toEqual(['EROFS', 'EBUSY', 'ok', 'EBUSY', 'EROFS'])
    expect(readFileSync(join(dir, 'config'), 'utf8')).toBe('safe')
  })

  it('refreshes a login the way engines do (lock, temp, rename over it) but changes nothing else in its folder', async () => {
    const dir = newDir('home/.codex')
    writeFileSync(join(dir, 'auth.json'), 'old')
    writeFileSync(join(dir, 'config.toml'), 'safe')
    const script = `
      const fs = require('node:fs'), out = [], p = (n) => require('node:path').join(${JSON.stringify(dir)}, n)
      const tryIt = (f) => { try { f(); out.push('ok') } catch (e) { out.push(e.code) } }
      tryIt(() => fs.mkdirSync(p('auth.json.lock')))
      tryIt(() => { fs.writeFileSync(p('auth.json.tmp'), 'new'); fs.renameSync(p('auth.json.tmp'), p('auth.json')) })
      tryIt(() => fs.rmdirSync(p('auth.json.lock')))
      tryIt(() => fs.writeFileSync(p('config.toml'), 'x'))
      tryIt(() => fs.unlinkSync(p('config.toml')))
      tryIt(() => fs.renameSync(p('auth.json'), p('config.toml')))
      console.log(JSON.stringify(out))`
    expect(await run(script, { writable: [join(dir, 'auth.json*')] })).toEqual(['ok', 'ok', 'ok', 'EROFS', 'EBUSY', 'EBUSY'])
    expect(readFileSync(join(dir, 'auth.json'), 'utf8')).toBe('new')
    expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toBe('safe')
  })

  it("sees only its own processes in /proc, so it can't reach Kothar's or write their memory", async () => {
    const script = `
      const fs = require('node:fs')
      const pids = fs.readdirSync('/proc').filter((n) => /^\\d+$/.test(n)).map(Number)
      let mem = 'ok'; try { fs.writeFileSync('/proc/${process.pid}/mem', 'x') } catch (e) { mem = e.code }
      console.log(JSON.stringify([pids.includes(${process.pid}), Math.max(...pids) < 100, mem]))`
    expect(await run(script, { writable: [] })).toEqual([false, true, 'ENOENT'])
  })

  it("can't make itself a namespace that remounts the file system writable", async () => {
    const work = newDir()
    const script = `
      const r = require('node:child_process').spawnSync('unshare', ['-Urm', 'sh', '-c', 'mount -o remount,rw,bind / && echo x > ${home}/escaped'], { encoding: 'utf8' })
      console.log(JSON.stringify([r.status === 0]))`
    expect(await run(script, { writable: [work] })).toEqual([false])
    expect(existsSync(join(home, 'escaped'))).toBe(false)
  })

  it("doesn't see the user's runtime folder, where the session bus lives", async () => {
    const script = `console.log(JSON.stringify(require('node:fs').readdirSync(${JSON.stringify(runtime)})))`
    expect(await run(script, { writable: [] })).toEqual([])
  })

  it('takes any path as it is, quotes, spaces and newlines included', async () => {
    const odd = newDir(`we"ird \\ (dir)\n--bind / /`)
    expect(await run(tryWrites([join(odd, 'a'), join(root, 'escaped')]), { writable: [odd] })).toEqual(['ok', 'EROFS'])
  })

  // A program outside the sandbox that writes files when asked over a Unix socket, as tmux, Docker or pm2 can: the
  // read-only mounts don't stop connect(), so the sandbox must not see the socket at all.
  describe('sockets of programs outside it', () => {
    const tmp = newDir('tmp')
    const run2 = newDir('run2')
    const shields = [
      { path: join(tmp, 'tmux-1000'), program: 'tmux', folder: true as const },
      { path: join(tmp, 'late-1000'), program: 'late', folder: true as const },
      { path: join(run2, 'docker.sock'), program: 'docker' },
      { path: join(run2, 'podman'), program: 'podman' },
    ]
    const guarded = createLocalMachine({
      platform: 'linux',
      killGraceMs: 200,
      linux: { bwrap: bwrap!, home, runtimeDir: runtime, shields, fresh: [run2], installed: () => true },
    })
    const helpers: { kill(): void }[] = []
    afterAll(() => helpers.forEach((helper) => helper.kill()))
    // Listens on socket (making its folder, as tmux does) and writes out with what it's sent; resolves once listening.
    const helper = (socket: string, out: string) =>
      new Promise<void>((resolve, reject) => {
        const script = `
          const fs = require('node:fs'), net = require('node:net'), path = require('node:path')
          const [socket, out] = process.argv.slice(1)
          fs.mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 })
          try { fs.unlinkSync(socket) } catch {}
          net.createServer((c) => c.on('data', (d) => { fs.writeFileSync(out, String(d)); c.end('done') })).listen(socket, () => console.log('up'))`
        const child = spawn(process.execPath, ['-e', script, socket, out], { stdio: ['ignore', 'pipe', 'inherit'] })
        helpers.push(child)
        child.stdout.once('data', () => resolve())
        child.once('exit', (code) => reject(new Error(`helper exited ${code}`)))
      })
    // Waits for a line on stdin, then asks socket to write; prints 'done' or the error code.
    const client = (socket: string) => `
      const net = require('node:net')
      console.log('ready')
      process.stdin.once('data', () => {
        const c = net.connect(${JSON.stringify(socket)})
        c.on('connect', () => c.write('escaped')); c.on('data', (d) => { console.log(String(d)); c.end() })
        c.on('error', (e) => console.log(e.code))
      })`
    const guardedRun = async (script: string, sandbox: Parameters<typeof guarded.run>[2]['sandbox']) => {
      const result = await guarded.run(node, ['-e', script], { cwd: root, sandbox, timeoutMs: 20_000 })
      if (!result.stdout) throw new Error(result.stderr)
      return JSON.parse(result.stdout)
    }
    const ask = async (socket: string, machine: typeof guarded, before?: () => Promise<void>) => {
      const proc = machine.spawn(node, ['-e', client(socket)], { cwd: root, sandbox: { writable: [] } })
      let out = ''
      proc.onStdout((chunk) => (out += chunk))
      await until(() => out.includes('ready'))
      await before?.()
      proc.write('go\n')
      await until(() => out.trim().split('\n').length > 1)
      proc.kill()
      return out.trim().split('\n')[1]
    }

    it('still reaches sockets it should: a database in a fresh folder, an ssh agent, and its own', async () => {
      const out = newDir()
      const postgres = join(run2, 'postgresql', '.s.PGSQL.5432')
      await helper(postgres, join(out, 'db'))
      const agent = join(tmp, 'ssh-XXXX', 'agent.1')
      await helper(agent, join(out, 'agent'))
      expect(await ask(postgres, guarded)).toBe('done')
      expect(await ask(agent, guarded)).toBe('done')
      // A build's own server and client, in its writable folder and its temp folder.
      const work = newDir()
      const own = (socket: string) => `
        const net = require('node:net'), fs = require('node:fs')
        net.createServer((c) => c.on('data', (d) => c.end('ok ' + d))).listen(${JSON.stringify(socket)}, () => {
          const c = net.connect(${JSON.stringify(socket)}); c.on('connect', () => c.write('hi'))
          c.on('data', (d) => { console.log(JSON.stringify(String(d))); process.exit(0) })
        })`
      const sandbox = { writable: [work], tmpDir: join(work, '.tmp') }
      expect(await guardedRun(own(join(work, 'test.sock')), sandbox)).toBe('ok hi')
      expect(await guardedRun(own(join(work, '.tmp', 'test.sock')), sandbox)).toBe('ok hi')
    })

    it('reaches such a helper on the old plan, which is the hole (control)', async () => {
      const dir = newDir()
      await helper(join(dir, 'sock'), join(dir, 'written'))
      expect(await ask(join(dir, 'sock'), machine)).toBe('done')
      expect(readFileSync(join(dir, 'written'), 'utf8')).toBe('escaped')
    })

    it("can't reach a helper whose socket folder was there when it started", async () => {
      const out = newDir()
      await helper(join(tmp, 'tmux-1000', 'default'), join(out, 'written'))
      expect(await ask(join(tmp, 'tmux-1000', 'default'), guarded)).toBe('ENOENT')
      expect(existsSync(join(out, 'written'))).toBe(false)
    })

    it('sees a covered folder and the runtime folder as its own, mode 700, so tmux can start there', async () => {
      const script = `const fs = require('node:fs'); console.log(JSON.stringify([${JSON.stringify(join(tmp, 'tmux-1000'))}, ${JSON.stringify(runtime)}].map((p) => (fs.statSync(p).mode & 0o777).toString(8))))`
      expect(await guardedRun(script, { writable: [] })).toEqual(['700', '700'])
    })

    it("can't reach a helper started after it, in a folder that didn't exist yet", async () => {
      const out = newDir()
      const socket = join(tmp, 'late-1000', 'default')
      expect(await ask(socket, guarded, () => helper(socket, join(out, 'written')))).toBe('ENOENT')
      expect(existsSync(join(out, 'written'))).toBe(false)
    })

    it("can't reach a service socket made in a shared folder after it started, nor one there before", async () => {
      const out = newDir()
      await helper(join(run2, 'podman', 'podman.sock'), join(out, 'early'))
      expect(await ask(join(run2, 'podman', 'podman.sock'), guarded)).toBe('ENOENT')
      const late = join(run2, 'docker.sock')
      expect(await ask(late, guarded, () => helper(late, join(out, 'late')))).toBe('ENOENT')
      expect(existsSync(join(out, 'early')) || existsSync(join(out, 'late'))).toBe(false)
    })
  })

  it("keeps its writes with a tmux socket in its project or in home, where the whole folder was covered before", async () => {
    for (const where of ['project', 'home']) {
      const outer = newDir()
      const work = join(outer, 'project')
      mkdirSync(work)
      writeFileSync(join(work, 'code.txt'), 'the project')
      const socket = await listening(join(where === 'home' ? outer : work, 'tmux.sock'))
      try {
        const shielded = createLocalMachine({
          platform: 'linux',
          linux: { bwrap: bwrap!, home: outer, ...socketShields({ TMUX: `${join(where === 'home' ? outer : work, 'tmux.sock')},1,0` }, outer, 1000, 'me'), installed: () => true },
        })
        const result = await shielded.run('/bin/sh', ['-c', `cat ${work}/code.txt && echo saved > ${work}/new.txt`], { cwd: root, sandbox: { writable: [work] }, timeoutMs: 20_000 })
        expect(result.stdout).toBe('the project')
        expect(readFileSync(join(work, 'new.txt'), 'utf8')).toBe('saved\n')
      } finally {
        socket.close()
      }
    }
  })

  it("with this computer's own shields, keeps name lookups and the files in /run, and hides every runtime folder", async () => {
    const real = createLocalMachine({
      platform: 'linux',
      linux: { bwrap: bwrap!, home, ...socketShields(process.env, home, process.getuid?.(), 'kothar-test'), installed: () => false },
    })
    const script = `
      const fs = require('node:fs')
      require('node:dns').lookup('localhost', (error, address) => console.log(JSON.stringify([
        error ? error.code : 'ok', fs.existsSync('/run/user'), fs.readFileSync('/etc/resolv.conf', 'utf8').length > 0,
        fs.readdirSync('/run').length > 0, fs.statSync('/run').isDirectory(),
      ])))`
    const result = await real.run(node, ['-e', script], { cwd: root, sandbox: { writable: [] }, timeoutMs: 20_000 })
    expect(JSON.parse(result.stdout || result.stderr)).toEqual(['ok', false, true, true, true])
  })

  it('gets SIGTERM first, so it can stop cleanly', async () => {
    const dir = newDir()
    const script = `process.on('SIGTERM', () => { require('node:fs').writeFileSync(${JSON.stringify(join(dir, 'stopped'))}, 'yes'); process.exit(0) }); console.log('up'); setInterval(() => {}, 1000)`
    const proc = machine.spawn(node, ['-e', script], { cwd: root, sandbox: { writable: [dir] } })
    await new Promise<void>((resolve) => proc.onStdout(() => resolve()))
    const exited = new Promise<void>((resolve) => proc.onExit(() => resolve()))
    proc.kill()
    await exited
    await until(() => existsSync(join(dir, 'stopped')))
    expect(readFileSync(join(dir, 'stopped'), 'utf8')).toBe('yes')
  })

  it('takes everything it started with it when stopped, even a process that left its group', async () => {
    const marker = `kothar-left-group-${process.pid}-${Date.now()}`
    // The grandchild starts its own session (setsid), so a signal to the engine's process group misses it.
    const grandchild = `require('node:child_process').spawn('setsid', [process.execPath, '-e', '/*${marker}*/ setInterval(() => {}, 1000)'], { stdio: 'ignore' }).unref()`
    const proc = machine.spawn(node, ['-e', `${grandchild}; console.log('up'); setInterval(() => {}, 1000)`], { cwd: root, sandbox: { writable: [] } })
    await new Promise<void>((resolve) => proc.onStdout(() => resolve()))
    const left = () => spawnSync('ps', ['-eo', 'args='], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.includes(marker) && !line.includes('setsid'))
    await until(() => left().length === 1, { everyMs: 50 })
    await machine.stopAll()
    await until(() => left().length === 0, { everyMs: 50 })
  })
})
