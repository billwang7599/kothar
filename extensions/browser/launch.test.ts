import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { chromeInstalls } from './direct.ts'
import { chromeToOpen, isRunning, launchChrome, launchCommand } from './launch.ts'

const dirs: string[] = []
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-launch-')))
  dirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

const ID = 'a'.repeat(32)
// The Kothar extension ran in this profile, at this time.
const ran = (browser: string, profile: string, at: number) => {
  const dir = join(browser, profile, 'Local Extension Settings', ID)
  mkdirSync(dir, { recursive: true })
  utimesSync(dir, at, at)
}

it('on a Mac opens Chrome behind everything with no window, through the one running if there is one', () => {
  const chrome = { install: { name: 'Chrome', app: 'Google Chrome', dir: '/x' }, profile: 'Profile 1' }
  for (const running of [true, false]) {
    expect(launchCommand(chrome, running, 'darwin')).toEqual(['open', ['-n', '-g', '-a', 'Google Chrome', '--args', '--no-startup-window', '--profile-directory=Profile 1']])
  }
  // Which profile isn't known: Chrome picks, as ever.
  expect(launchCommand({ install: chrome.install }, false, 'darwin')[1].at(-1)).toBe('--no-startup-window')
})

it('on Windows opens a closed Chrome minimized, and only loads the profile of one that runs', () => {
  const chrome = { install: { name: 'Chrome', app: 'chrome', dir: 'C:\\x' }, profile: 'Default' }
  const exe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  expect(launchCommand(chrome, false, 'win32', exe)).toEqual(['cmd', ['/c', 'start', '', '/min', exe, '--profile-directory=Default']])
  expect(launchCommand(chrome, true, 'win32', exe)).toEqual(['cmd', ['/c', 'start', '', '/min', exe, '--no-startup-window', '--profile-directory=Default']])
})

it('on Linux opens a closed Chrome with its window (it would end without one), and only loads the profile of one that runs', () => {
  const chrome = { install: { name: 'Chrome', app: 'google-chrome', dir: '/x' }, profile: 'Default' }
  expect(launchCommand(chrome, false, 'linux')).toEqual(['google-chrome', ['--profile-directory=Default']])
  expect(launchCommand(chrome, true, 'linux')).toEqual(['google-chrome', ['--no-startup-window', '--profile-directory=Default']])
})

it('opens the browser and profile where the Kothar extension ran last, on each platform', () => {
  for (const platform of ['darwin', 'win32', 'linux'] as const) {
    const home = tempDir()
    const at = (name: string) => chromeInstalls(platform, home, {}).find((i) => i.name === name)!
    mkdirSync(at('Chrome').dir, { recursive: true })
    writeFileSync(join(at('Chrome').dir, 'Local State'), '{}')
    // Nothing shows which one was paired: the Chrome Settings would open, on the profile it picks.
    expect(chromeToOpen(ID, platform, home, {})).toEqual({ install: at('Chrome') })
    ran(at('Chrome').dir, 'Default', 1000)
    ran(at('Chrome').dir, 'Profile 2', 2000)
    expect(chromeToOpen(ID, platform, home, {})).toEqual({ install: at('Chrome'), profile: 'Profile 2' })
    ran(at('Chrome Beta').dir, 'Default', 3000)
    expect(chromeToOpen(ID, platform, home, {})).toEqual({ install: at('Chrome Beta'), profile: 'Default' })
  }
})

it('knows Brave and Edge, which Kothar pairs with too, and no browser at all', () => {
  const home = tempDir()
  expect(chromeToOpen(ID, 'darwin', home, {})).toBeUndefined()
  ran(join(home, 'Library/Application Support/BraveSoftware/Brave-Browser'), 'Default', 1000)
  expect(chromeToOpen(ID, 'darwin', home, {})).toMatchObject({ install: { app: 'Brave Browser' }, profile: 'Default' })
})

it('tells a running Chrome from a closed one and from one that crashed', () => {
  const dir = tempDir()
  expect(isRunning(dir, 'darwin')).toBe(false)
  symlinkSync(`my-mac.local-${process.pid}`, join(dir, 'SingletonLock'))
  expect(isRunning(dir, 'darwin')).toBe(true)
  const crashed = tempDir()
  // Past every system's highest process id.
  symlinkSync('my-mac.local-2147483646', join(crashed, 'SingletonLock'))
  expect(isRunning(crashed, 'linux')).toBe(false)
  expect(isRunning(dir, 'win32')).toBe(false)
  writeFileSync(join(dir, 'lockfile'), '')
  expect(isRunning(dir, 'win32')).toBe(true)
})

it("says it couldn't start a Chrome that isn't there", async () => {
  const install = { name: 'Chrome', app: join(tempDir(), 'no-such-chrome'), dir: tempDir() }
  expect(await launchChrome({ install }, 'linux')).toBe(false)
  expect(await launchChrome({ install }, 'win32', {})).toBe(false)
})
