import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { bwrapPlan, bwrapWorks, findBwrap } from './bwrap.ts'
import { readCliAccess, writeCliAccess } from './cli-access.ts'
import { type Kept, keepFromSandbox, keepListFromSandbox } from './kept-paths.ts'
import { createLocalMachine, realPath, sandboxed } from './machine.ts'
import { openPrivateFolder, privateFolder } from './private-folder.ts'
import { openSessionKeys } from './session-keys.ts'
import type { Sandbox } from './shared.ts'
import { until } from './test-wait.ts'

const root = realPath(mkdtempSync(join(tmpdir(), 'kothar-kept-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const undo: (() => void)[] = []
afterEach(() => {
  for (const each of undo.splice(0).reverse()) each()
})
let dirs = 0
const newDir = (...names: string[]) => {
  const dir = join(root, ...(names.length ? names : [`dir-${++dirs}`]))
  mkdirSync(dir, { recursive: true })
  return dir
}
const home = newDir('home')
const file = (path: string, text = 'secret') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

it('hands the same list to the sandbox of every platform, and none once undone', () => {
  const dir = newDir()
  const names = [join(dir, 'folder'), join(dir, 'file'), join(dir, 'listed')]
  mkdirSync(names[0]!)
  undo.push(keepFromSandbox(names[0]!, { folder: true }), keepFromSandbox(names[1]!), keepListFromSandbox(() => [{ path: names[2]! }]))
  writeFileSync(join(dir, 'other'), '')
  const plans = () => [
    sandboxed('/bin/true', [], { writable: [] }, 'darwin').args,
    sandboxed('/bin/true', [], { writable: [] }, 'linux', { bwrap: '/usr/bin/bwrap', home }).args,
  ]
  const [mac, linux] = plans()
  for (const name of names) expect(mac!.some((arg) => arg.endsWith(`=${name}`)), name).toBe(true)
  // Linux covers the folder all three are in, binds back what isn't kept, and covers the one that stays.
  expect(linux!.slice(linux!.indexOf('--unshare-pid') + 1, linux!.indexOf('--'))).toEqual([
    ...['--perms', '0700', '--tmpfs', dir],
    ...['--ro-bind-try', join(dir, 'folder'), join(dir, 'folder')],
    ...['--ro-bind-try', join(dir, 'other'), join(dir, 'other')],
    ...['--perms', '0700', '--tmpfs', join(dir, 'folder')],
    ...['--remount-ro', dir],
    ...['--remount-ro', join(dir, 'folder')],
  ])
  for (const each of undo.splice(0)) each()
  for (const args of plans()) expect(args.some((arg) => arg.includes(dir))).toBe(false)
})

describe('the bwrap plan for what is kept', () => {
  const planOf = (kept: Kept[], sandbox: Sandbox = { writable: [] }) => {
    const { args, gaps } = bwrapPlan('/bin/true', [], sandbox, { home, realPath, kept })
    return { args: args.slice(args.indexOf('--unshare-pid') + 1, args.indexOf('--')), gaps }
  }

  it('covers a folder that stays with an empty one, after every other mount, then gives the session its own back', () => {
    const keys = newDir()
    const mine = newDir(keys.slice(root.length + 1), 'mine')
    expect(planOf([{ path: keys, folder: true }], { writable: [dirname(keys)], own: mine })).toEqual({
      args: ['--bind', dirname(keys), dirname(keys), '--perms', '0700', '--tmpfs', keys, '--bind', mine, mine, '--remount-ro', keys],
      gaps: [],
    })
  })

  it('makes the mounts a cover buries again on top of it, writable or read-only as they were, but none inside what is kept', () => {
    const dir = newDir()
    for (const name of ['work', 'locked', 'kept']) mkdirSync(join(dir, name))
    const { args } = planOf([{ path: join(dir, 'kept') }], { writable: [dir, join(dir, 'kept')], readOnly: [join(dir, 'locked')] })
    expect(args.slice(args.indexOf('--perms'))).toEqual([
      ...['--perms', '0700', '--tmpfs', dir],
      ...['--ro-bind-try', join(dir, 'locked'), join(dir, 'locked')],
      ...['--bind-try', join(dir, 'work'), join(dir, 'work')],
      ...['--ro-bind', join(dir, 'locked'), join(dir, 'locked')],
      ...['--remount-ro', dir],
    ])
  })

  it('covers the nearest folder there is when what is kept, and its folder, are not there yet', () => {
    const dir = newDir()
    file(join(dir, 'other'))
    expect(planOf([{ path: join(dir, 'not', 'yet', 'token') }, { path: join(dir, 'later'), folder: true }])).toEqual({
      args: ['--perms', '0700', '--tmpfs', dir, '--ro-bind-try', join(dir, 'other'), join(dir, 'other'), '--remount-ro', dir],
      gaps: [],
    })
  })

  it('never covers home or a folder holding it: hides what is there now and says the gap, or that it can be made', () => {
    const token = file(join(home, 'token'))
    const said = (path: string, how: string) => `${path} is kept from agents, but one already working can read it if it's ${how} meanwhile`
    expect(planOf([{ path: token }, { path: join(home, 'none') }])).toEqual({
      args: ['--ro-bind', '/dev/null', token],
      gaps: [said(token, 'replaced'), said(join(home, 'none'), 'made')],
    })
  })

  it('does the same in a folder with too many entries to bind back', () => {
    const dir = newDir()
    for (let i = 0; i < 301; i++) writeFileSync(join(dir, `n${i}`), '')
    const { args, gaps } = planOf([{ path: join(dir, 'n1') }])
    expect(args).toEqual(['--ro-bind', '/dev/null', join(dir, 'n1')])
    expect(gaps).toHaveLength(1)
  })
})

// In a real bwrap, as bwrap.test.ts runs them: on Linux, where bwrap is installed (or KOTHAR_BWRAP points at one).
const bwrap = process.platform === 'linux' ? findBwrap(process.env) : undefined

describe.skipIf(!bwrapWorks(bwrap).ok)('a sandboxed process on Linux', () => {
  const gaps: string[] = []
  const machine = createLocalMachine({ platform: 'linux', killGraceMs: 200, linux: { bwrap: bwrap!, home, gap: (text) => gaps.push(text) } })
  // Answers one line of JavaScript at a time: its value, or the error's code.
  const EVAL = `
    const fs = require('node:fs')
    const run = (command) => { const r = require('node:child_process').spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' }); return [r.status, r.stdout] }
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      let answer
      try { answer = eval(line) ?? 'ok' } catch (error) { answer = error.code ?? String(error) }
      console.log(JSON.stringify(answer))
    })`
  const start = (sandbox: Sandbox) => {
    const proc = machine.spawn(process.execPath, ['-e', EVAL], { cwd: root, sandbox })
    undo.push(() => proc.kill())
    let out = ''
    let failed: string | undefined
    let asked = 0
    proc.onStdout((chunk) => (out += chunk))
    proc.onExit((_, stderr) => (failed = stderr))
    const ask = async (script: string) => {
      const mine = asked++
      proc.write(`${script}\n`)
      await until(() => failed !== undefined || out.split('\n').length > mine + 1)
      if (out.split('\n').length <= mine + 1) throw new Error(failed)
      return JSON.parse(out.split('\n')[mine]!)
    }
    return { ask, read: (path: string) => ask(`fs.readFileSync(${JSON.stringify(path)}, 'utf8')`) }
  }
  const replace = (path: string, text: string) => {
    writeFileSync(`${path}.new`, text)
    renameSync(`${path}.new`, path)
  }

  it("can't read the CLI's token by either name, nor a newer core's written while it runs", async () => {
    const garage = newDir()
    undo.push(keepFromSandbox(openPrivateFolder(garage), { folder: true }))
    writeCliAccess(garage, { port: 1, token: 'first', pid: 1 })
    const agent = start({ writable: [newDir()] })
    const places = [join(garage, 'cli.json'), join(privateFolder(garage), 'cli.json')]
    for (const place of places) expect(await agent.read(place)).toBe('ENOENT')
    writeCliAccess(garage, { port: 2, token: 'second', pid: 2 })
    expect(readCliAccess(garage)?.token).toBe('second')
    for (const place of places) expect(await agent.read(place)).toBe('ENOENT')
    expect(await agent.ask(`fs.readdirSync(${JSON.stringify(privateFolder(garage))})`)).toEqual([])
  })

  it("reads and writes its own key folder, and sees no other session's, there before, made later or by the next core", async () => {
    const garage = newDir()
    const keys = openSessionKeys(garage)
    const [mine, theirs] = [keys.write('mine'), keys.write('theirs')]
    const agent = start({ writable: [], own: mine })
    expect(await agent.read(join(mine, 'token'))).toBe('mine')
    expect(await agent.ask(`fs.realpathSync.native(${JSON.stringify(mine)})`)).toBe(mine)
    expect(await agent.ask(`fs.writeFileSync(${JSON.stringify(join(mine, 'config'))}, 'x')`)).toBe('ok')
    expect(readFileSync(join(mine, 'config'), 'utf8')).toBe('x')
    expect(await agent.read(join(theirs, 'token'))).toBe('ENOENT')
    expect(await agent.read(join(keys.write('later'), 'token'))).toBe('ENOENT')
    expect(await agent.ask(`fs.readdirSync(${JSON.stringify(dirname(mine))}).length`)).toBe(1)
    expect(await agent.ask(`fs.writeFileSync(${JSON.stringify(join(dirname(mine), 'x'))}, 'x')`)).toBe('EROFS')
    keys.close()
    const next = openSessionKeys(garage)
    undo.push(next.close)
    expect(await agent.read(join(next.write('next'), 'token'))).toBe('ENOENT')
  })

  it("can't read what an extension keeps: there, replaced, deleted and made again, or made later; reads the rest", async () => {
    const dir = newDir()
    const [token, native, later] = [file(join(dir, 'token')), join(dir, 'native'), join(dir, 'later')]
    file(join(native, 'key'))
    file(join(dir, 'notes.md'), 'notes')
    file(join(dir, 'pictures', 'a'), 'a')
    undo.push(keepListFromSandbox(() => [token, native, later].map((path) => ({ path }))))
    const agent = start({ writable: [] })
    const all = [token, join(native, 'key'), later]
    for (const path of all) expect(await agent.read(path), path).toBe('ENOENT')
    replace(token, 'new')
    rmSync(native, { recursive: true })
    file(join(native, 'key'))
    file(later)
    for (const path of all) expect(await agent.read(path), path).toBe('ENOENT')
    expect(await agent.read(join(dir, 'notes.md'))).toBe('notes')
    // Folders in it are live.
    expect(await agent.read(file(join(dir, 'pictures', 'b'), 'b'))).toBe('b')
  })

  it('is kept from what an extension added since the last session started', async () => {
    const dir = newDir()
    const token = file(join(dir, 'token'))
    let kept: Kept[] = []
    undo.push(keepListFromSandbox(() => kept))
    expect(await start({ writable: [] }).read(token)).toBe('secret')
    kept = [{ path: token }]
    expect(await start({ writable: [] }).read(token)).toBe('ENOENT')
  })

  it("can't read, replace or delete what is kept in a folder it may write, and its other writes there last", async () => {
    const dir = newDir()
    const secrets = newDir(dir.slice(root.length + 1), 'garage', 'private')
    const token = file(join(secrets, 'token'))
    const pair = file(join(dir, 'garage', 'extensions', 'x', 'pair'))
    const work = newDir(dir.slice(root.length + 1), 'garage', 'extensions', 'x', 'work')
    undo.push(keepFromSandbox(secrets, { folder: true }), keepFromSandbox(pair))
    const agent = start({ writable: [dir] })
    for (const path of [token, pair]) {
      expect(await agent.read(path)).toBe('ENOENT')
      // An error, never a write that's lost with the sandbox.
      expect(await agent.ask(`fs.writeFileSync(${JSON.stringify(path)}, 'x')`)).toBe('EROFS')
    }
    expect(await agent.ask(`fs.renameSync(${JSON.stringify(secrets)}, ${JSON.stringify(join(dir, 'moved'))})`)).toBe('EBUSY')
    // Moving a folder above it takes the cover along.
    expect(await agent.ask(`fs.renameSync(${JSON.stringify(join(dir, 'garage'))}, ${JSON.stringify(join(dir, 'g2'))})`)).toBe('ok')
    expect(await agent.read(join(dir, 'g2', 'private', 'token'))).toBe('ENOENT')
    expect(await agent.read(join(dir, 'g2', 'extensions', 'x', 'pair'))).toBe('ENOENT')
    expect(await agent.ask(`fs.renameSync(${JSON.stringify(join(dir, 'g2'))}, ${JSON.stringify(join(dir, 'garage'))})`)).toBe('ok')
    for (const path of [join(dir, 'new'), join(work, 'new')]) {
      expect(await agent.ask(`fs.writeFileSync(${JSON.stringify(path)}, 'kept')`)).toBe('ok')
      expect(readFileSync(path, 'utf8')).toBe('kept')
    }
    expect([token, pair].map((path) => readFileSync(path, 'utf8'))).toEqual(['secret', 'secret'])
  })

  it("can't read what is kept through a symlink, to its folder or itself, and says which it can't promise", async () => {
    const dir = newDir()
    const real = file(join(newDir(), 'token'))
    symlinkSync(dirname(real), join(dir, 'linked'))
    const elsewhere = file(join(newDir(), 'elsewhere'))
    symlinkSync(elsewhere, join(dir, 'token'))
    undo.push(keepFromSandbox(join(dir, 'linked', 'token')), keepFromSandbox(join(dir, 'token')))
    gaps.length = 0
    const agent = start({ writable: [] })
    for (const path of [real, join(dir, 'linked', 'token'), join(dir, 'token')]) expect(await agent.read(path), path).toBe('ENOENT')
    // A device over the file itself, which the sandbox's mounts refuse to open.
    expect(await agent.read(elsewhere)).toBe('EACCES')
    expect(gaps).toEqual([expect.stringContaining(`${elsewhere} is kept from agents, but`)])
    replace(real, 'new')
    expect(await agent.read(real)).toBe('ENOENT')
  })

  it("can't take a cover off or look behind it from a namespace of its own", async () => {
    const dir = newDir()
    const secrets = newDir(dir.slice(root.length + 1), 'private')
    file(join(secrets, 'token'))
    const work = newDir()
    undo.push(keepFromSandbox(secrets, { folder: true }))
    const agent = start({ writable: [work] })
    const tries = [`umount ${secrets}`, `umount -l ${secrets}`, `mount --bind ${dir} ${work}`, `mount --rbind ${dir} ${work}`, `mount --move ${secrets} ${work}`, `mount -o remount,rw,bind ${secrets}`]
    const script = `${tries.join('; ')}; cat ${secrets}/token ${work}/private/token ${work}/token`
    const [status, out] = await agent.ask(`run(${JSON.stringify(`unshare -Urm sh -c '${script}' 2>/dev/null`)})`)
    expect(status).not.toBe(0)
    expect(out).toBe('')
    expect(readdirSync(secrets)).toEqual(['token'])
  })
})
