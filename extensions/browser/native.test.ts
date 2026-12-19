import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { createAgent } from './chrome-extension/agent.js'
import { fakeChrome, socketWith } from './test-chrome.ts'
import { frame, NATIVE_HOST, nativeHostManifestDirs, registerNativeHost, unregisterNativeHost } from './native.ts'
import { extensionId, startRelay } from './relay.ts'
import { until as waitUntil } from '@kothar/core/test-wait'
import { NATIVE_HOST as AGENT_NATIVE_HOST } from './chrome-extension/agent.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
// A fake home with Chrome and Brave installed, and Kothar's folder with a space in its name, as on a Mac.
const setup = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-native-')))
  dirs.push(root)
  const home = join(root, 'home')
  mkdirSync(join(home, 'Library/Application Support/Google/Chrome'), { recursive: true })
  mkdirSync(join(home, 'Library/Application Support/BraveSoftware/Brave-Browser'), { recursive: true })
  const storageDir = join(root, 'Application Support', "Kothar's", 'browser')
  mkdirSync(storageDir, { recursive: true })
  return { home, storageDir, options: { storageDir, extensionId: extensionId(), home, platform: 'darwin' as const } }
}

// What Chrome reads from the host: a 4-byte length, then that much JSON.
const runHost = (script: string) => {
  const run = spawnSync(script, [`chrome-extension://${extensionId()}/`], { input: frame({ type: 'pairing' }) })
  expect(run.status).toBe(0)
  const out = run.stdout
  const length = out.readUInt32LE(0)
  expect(out.length).toBe(4 + length)
  return JSON.parse(out.subarray(4).toString())
}

it('registers the host only with the browsers that are installed, for the Kothar extension alone', () => {
  const { home, options } = setup()
  const host = registerNativeHost(options)
  expect(host.registered).toBe(true)
  const found = nativeHostManifestDirs(home, 'darwin')
  expect(found).toEqual([
    join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts'),
    join(home, 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts'),
  ])
  for (const dir of found) {
    const manifest = JSON.parse(readFileSync(join(dir, `${NATIVE_HOST}.json`), 'utf8'))
    expect(manifest).toMatchObject({ name: NATIVE_HOST, type: 'stdio', allowed_origins: [`chrome-extension://${extensionId()}/`] })
    expect(manifest.path.startsWith('/')).toBe(true)
  }
  expect(existsSync(join(home, 'Library/Application Support/Microsoft Edge'))).toBe(false)
  // The extension asks for the same host by name.
  expect(AGENT_NATIVE_HOST).toBe(NATIVE_HOST)
})

it('the host answers with the current code, even from a folder with spaces and quotes, and only the user can read it', () => {
  const { home, options } = setup()
  const host = registerNativeHost(options)
  host.setCode('KOTHAR:41751:first-token-first-token-firs')
  const { path } = JSON.parse(readFileSync(join(nativeHostManifestDirs(home, 'darwin')[0]!, `${NATIVE_HOST}.json`), 'utf8'))
  expect(runHost(path)).toEqual({ code: 'KOTHAR:41751:first-token-first-token-firs' })
  // New code, or another port: the next ask gets the new one.
  host.setCode('KOTHAR:41999:second-token-second-token-s')
  expect(runHost(path)).toEqual({ code: 'KOTHAR:41999:second-token-second-token-s' })
  expect(statSync(join(options.storageDir, 'native-host', 'pairing.msg')).mode & 0o777).toBe(0o600)
  expect(statSync(path).mode & 0o777).toBe(0o700)
})

it('with no browser installed (or on Windows) nothing is registered, and the extension takes a pasted code', () => {
  const { storageDir } = setup()
  const empty = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-native-empty-')))
  dirs.push(empty)
  expect(registerNativeHost({ storageDir, extensionId: extensionId(), home: empty, platform: 'darwin' }).registered).toBe(false)
  const { home } = setup()
  expect(registerNativeHost({ storageDir, extensionId: extensionId(), home, platform: 'win32' }).registered).toBe(false)
  expect(existsSync(join(storageDir, 'native-host'))).toBe(false)
})

it('unregistering takes the host out of every browser and deletes the code', () => {
  const { home, options } = setup()
  registerNativeHost(options).setCode('KOTHAR:41751:first-token-first-token-firs')
  unregisterNativeHost(options)
  for (const dir of nativeHostManifestDirs(home, 'darwin')) expect(existsSync(join(dir, `${NATIVE_HOST}.json`))).toBe(false)
  expect(existsSync(join(options.storageDir, 'native-host'))).toBe(false)
})

// The extension's side, with a fake Chrome whose sendNativeMessage runs the host as Chrome would.
const withHost = (fake: ReturnType<typeof fakeChrome>, answer: () => unknown) => {
  const asked: string[] = []
  ;(fake.chrome.runtime as Record<string, unknown>).sendNativeMessage = async (name: string) => {
    asked.push(name)
    const reply = answer()
    if (reply instanceof Error) throw reply
    return reply
  }
  return asked
}

it('the extension takes its code from Kothar, with nothing pasted', async () => {
  const fake = fakeChrome()
  const asked = withHost(fake, () => ({ code: 'KOTHAR:41751:from-kothar-from-kothar-from' }))
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith('chrome-extension://x'), setTimer: () => 0 })
  await agent.connect()
  expect(asked).toEqual([NATIVE_HOST])
  expect(fake.store.local!.pairing).toEqual({ port: 41751, token: 'from-kothar-from-kothar-from' })
  expect(agent.status).toBe('connecting')
  await agent.unpair()
})

it('without a host it waits for a pasted code, and after Unpair it never asks Kothar until a code is pasted', async () => {
  const fake = fakeChrome()
  let answer: unknown = new Error('Specified native messaging host not found.')
  const asked = withHost(fake, () => answer)
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith('chrome-extension://x'), setTimer: () => 0 })
  await agent.connect()
  expect(agent.status).toBe('unpaired')
  answer = { code: 'not a code' }
  await agent.connect()
  expect(agent.status).toBe('unpaired')
  expect(asked).toHaveLength(2)
  // The user unpaired from the popup: Kothar isn't asked again, even with a code to give.
  answer = { code: 'KOTHAR:41751:from-kothar-from-kothar-from' }
  await agent.unpair()
  await agent.connect()
  expect(asked).toHaveLength(2)
  expect(agent.status).toBe('unpaired')
})

it('after New code, the extension fetches the new one from Kothar and reconnects by itself', async () => {
  const { options } = setup()
  const relay = await startRelay({ stateFile: join(options.storageDir, 'chrome-extension.json'), port: 0 })
  const host = registerNativeHost(options)
  host.setCode(relay.code)
  const script = join(options.storageDir, 'native-host', 'kothar-pairing')
  const fake = fakeChrome()
  withHost(fake, () => runHost(script))
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(`chrome-extension://${extensionId()}`), setTimer: (run: () => void) => setTimeout(run, 1) })
  const until = (check: () => boolean) => waitUntil(check, { tries: 300, everyMs: 10 })
  try {
    await agent.connect()
    await until(() => relay.connected && agent.status === 'connected')
    relay.repair()
    host.setCode(relay.code)
    await until(() => relay.connected && agent.status === 'connected')
    expect(relay.state).toBe('connected')
    expect(relay.paired).toBe(true)
  } finally {
    await agent.unpair()
    await relay.close()
  }
})
