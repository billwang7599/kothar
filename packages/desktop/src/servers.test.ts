import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ComputerError } from './computer-errors.ts'
import { cleanName, cleanPort, isToken, serverOrigin, serverStore, sshHost } from './servers.ts'

const TOKEN = 'dev1ce-t0ken-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const dirs: string[] = []
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-servers-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const kindOf = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error instanceof ComputerError ? error.kind : 'other'
  }
  return 'none'
}

describe('servers.json', () => {
  it('round-trips at 0600, and nothing the window sees holds the token', () => {
    const file = join(folder(), 'servers.json')
    const store = serverStore(file, { now: () => 1766 })
    expect(store.saved()).toBe(false)
    const box = store.add({ kind: 'tailscale', name: 'Bill’s box', origin: 'https://box.tail1.ts.net', token: TOKEN, deviceId: 'd1' })
    const vps = store.add({ kind: 'ssh', name: 'vps', ssh: { host: 'me@1.2.3.4', port: 2222, remotePort: 4317 }, token: `${TOKEN}2`, deviceId: 'd2' })
    store.setCurrent(vps.id)
    expect(statSync(file).mode & 0o777).toBe(0o600)

    const again = serverStore(file)
    expect(again.list()).toEqual([
      { id: box.id, name: 'Bill’s box', kind: 'tailscale', address: 'box.tail1.ts.net', deviceId: 'd1', addedAt: 1766 },
      { id: vps.id, name: 'vps', kind: 'ssh', address: 'me@1.2.3.4:2222', deviceId: 'd2', addedAt: 1766 },
    ])
    expect(again.current()).toBe(vps.id)
    expect(again.secret(box.id)?.token).toBe(TOKEN)
    expect(JSON.stringify(again.list())).not.toContain(TOKEN)
    expect(JSON.stringify(again.get(box.id))).not.toContain(TOKEN)
    // No temp file left behind.
    expect(readdirSync(join(file, '..'))).toEqual(['servers.json'])
  })

  it('renames, removes (falling back to This Mac) and re-pairs the same address in place', () => {
    const file = join(folder(), 'servers.json')
    const store = serverStore(file, { now: () => 1 })
    const box = store.add({ kind: 'tailscale', name: 'box', origin: 'https://box.tail1.ts.net', token: TOKEN, deviceId: 'd1' })
    store.setCurrent(box.id)
    expect(store.rename(box.id, '  Home box ').name).toBe('Home box')
    const repaired = store.add({ kind: 'tailscale', name: 'other', origin: 'https://box.tail1.ts.net', token: `${TOKEN}x`, deviceId: 'd9' })
    expect(repaired).toMatchObject({ id: box.id, name: 'Home box', deviceId: 'd9' })
    expect(store.list()).toHaveLength(1)
    expect(store.remove(box.id)).toBe(true)
    expect(store.current()).toBeNull()
    expect(store.remove(box.id)).toBe(false)
    expect(kindOf(() => store.rename('nope', 'x'))).toBe('not-found')
    expect(kindOf(() => store.setCurrent('nope'))).toBe('not-found')
  })

  it('keeps no change it couldn’t save', () => {
    const dir = folder()
    const file = join(dir, 'servers.json')
    const store = serverStore(file, { now: () => 1 })
    const box = store.add({ kind: 'tailscale', name: 'box', origin: 'https://box.tail1.ts.net', token: TOKEN, deviceId: 'd1' })
    store.setCurrent(box.id)
    const before = store.list()
    chmodSync(dir, 0o500)
    try {
      expect(() => store.add({ kind: 'tailscale', name: 'two', origin: 'https://two.tail1.ts.net', token: TOKEN, deviceId: 'd2' })).toThrow()
      expect(() => store.add({ kind: 'tailscale', name: 'box', origin: 'https://box.tail1.ts.net', token: `${TOKEN}x`, deviceId: 'd9' })).toThrow()
      expect(() => store.rename(box.id, 'Studio')).toThrow()
      expect(() => store.remove(box.id)).toThrow()
      expect(() => store.setCurrent(null)).toThrow()
      expect(store.list()).toEqual(before)
      expect(store.secret(box.id)?.token).toBe(TOKEN)
      expect(store.current()).toBe(box.id)
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(serverStore(file).list()).toEqual(before)
  })

  it('keeps a damaged file aside and starts empty instead of failing', () => {
    const dir = folder()
    const file = join(dir, 'servers.json')
    const logged: string[] = []
    for (const damaged of ['{not json', JSON.stringify({ servers: [{ id: 'x', kind: 'ssh', ssh: { host: '-oProxyCommand=x' } }] })]) {
      writeFileSync(file, damaged)
      const store = serverStore(file, { now: () => logged.length, log: (line) => logged.push(line) })
      expect(store.list()).toEqual([])
      expect(store.current()).toBeNull()
      expect(existsSync(file)).toBe(false)
    }
    expect(readdirSync(dir).sort()).toEqual(['servers.damaged-0.json', 'servers.damaged-1.json'])
    expect(readFileSync(join(dir, 'servers.damaged-0.json'), 'utf8')).toBe('{not json')
    expect(logged).toHaveLength(2)
  })

  it('reads nothing until asked', () => {
    const file = join(folder(), 'servers.json')
    writeFileSync(file, '{not json')
    const store = serverStore(file, { log: () => {} })
    expect(store.saved()).toBe(true)
    expect(existsSync(file)).toBe(true)
  })

  it('takes a token with a routing id, as the server does, and round-trips it', () => {
    const file = join(folder(), 'servers.json')
    const routed = `r0uting_id-1.${TOKEN}`
    expect(isToken(routed)).toBe(true)
    const box = serverStore(file).add({ kind: 'tailscale', name: 'box', origin: 'https://b.ts.net', token: routed, deviceId: 'd' })
    expect(serverStore(file).secret(box.id)?.token).toBe(routed)
    // Exactly <routing id>.<secret>: nothing else with a dot.
    for (const bad of [`a.b.${TOKEN}`, `.${TOKEN}`, `${TOKEN}.`, `${'r'.repeat(65)}.${TOKEN}`, `r!.${TOKEN}`, 'route.short'])
      expect(isToken(bad), bad).toBe(false)
  })

  it('refuses a token or name that is not one', () => {
    const store = serverStore(join(folder(), 'servers.json'))
    expect(kindOf(() => store.add({ kind: 'tailscale', name: 'box', origin: 'https://b.ts.net', token: 'short', deviceId: 'd' }))).toBe('pair-failed')
    expect(kindOf(() => store.add({ kind: 'tailscale', name: ' ', origin: 'https://b.ts.net', token: TOKEN, deviceId: 'd' }))).toBe('bad-name')
    expect(kindOf(() => cleanName('a\u0007b'))).toBe('bad-name')
    expect(kindOf(() => cleanName('x'.repeat(65)))).toBe('bad-name')
  })
})

describe('addresses', () => {
  it('takes https, or http only to this Mac, as an origin', () => {
    expect(serverOrigin('https://box.tail1.ts.net/')).toBe('https://box.tail1.ts.net')
    expect(serverOrigin(' box.tail1.ts.net ')).toBe('https://box.tail1.ts.net')
    expect(serverOrigin('https://box.tail1.ts.net:8443')).toBe('https://box.tail1.ts.net:8443')
    expect(serverOrigin('http://127.0.0.1:4317')).toBe('http://127.0.0.1:4317')
    expect(serverOrigin('http://localhost:4317')).toBe('http://localhost:4317')
  })

  it.each([
    ['http://box.tail1.ts.net', 'insecure-url'],
    ['ftp://box', 'insecure-url'],
    ['file:///etc/passwd', 'insecure-url'],
    ['javascript:alert(1)', 'insecure-url'],
    ['ws://127.0.0.1:4317', 'bad-url'],
    ['wss://box.ts.net', 'bad-url'],
    ['https://me:pw@box.ts.net', 'bad-url'],
    ['https://box.ts.net@evil.example', 'bad-url'],
    ['https://box.ts.net/pair', 'bad-url'],
    ['https://box.ts.net/?token=x', 'bad-url'],
    ['https://box.ts.net/#x', 'bad-url'],
    ['https://box .ts.net', 'bad-url'],
    ['https://box.ts.net:99999', 'bad-url'],
    ['', 'bad-url'],
  ])('refuses %s', (input, kind) => {
    expect(kindOf(() => serverOrigin(input))).toBe(kind)
  })

  it('takes an SSH host only as a destination', () => {
    for (const ok of ['box', 'me@box', 'me@box.example.com', 'deploy_1@10.0.0.2', 'me@::1', 'my-alias']) expect(sshHost(ok)).toBe(ok)
    for (const bad of [
      '-oProxyCommand=touch /tmp/x',
      '-p',
      'me@-oProxyCommand=x',
      '-me@box',
      'me@box -oProxyCommand=x',
      'me@box\n-oX',
      'box\u0000',
      'me@box;rm -rf ~',
      'me@$(reboot)',
      'me@`id`',
      'me@box%h',
      'ssh://me@box',
      'me@',
      '@box',
      '',
      'a'.repeat(321),
    ])
      expect(kindOf(() => sshHost(bad)), bad).toBe('bad-host')
  })

  it('checks ports', () => {
    expect(cleanPort(undefined, 22)).toBe(22)
    expect(cleanPort('2222', 22)).toBe(2222)
    expect(cleanPort(65535, 22)).toBe(65535)
    for (const bad of [0, 65536, -1, 1.5, '22 -oX', '0x16', 'abc', Number.NaN]) expect(kindOf(() => cleanPort(bad, 22))).toBe('bad-port')
  })
})
