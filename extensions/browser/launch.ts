// Opening the user's Chrome for a browser call that finds it closed, without it ever coming to the front.
//
// macOS (measured on Chrome 159, watching the frontmost app): `open -g` alone isn't quiet, since Chrome's startup window
// brings Chrome forward for a second or two; -j (hidden) doesn't either. With --no-startup-window Chrome opens no window
// at all and never comes forward, and its profile still loads, so the Kothar extension in it runs and connects (0.3 s).
// -n matters when Chrome is running with no window: its profile, and the extension with it, are unloaded then, and
// `open` without -n drops the arguments and opens a window. With it a second Chrome starts, hands its arguments to the
// running one, which loads the profile, and ends. The user's tabs from last time still come back with Chrome's first
// window ("Continue where you left off").
//
// Windows and Linux: a Chrome with no window ends as soon as it started, unless an extension has the "background"
// permission. The Kothar extension doesn't ask for it: Chrome would then start at login and stay after its last window
// closes. So there a closed Chrome opens with its window: minimized on Windows (Chrome takes that from how it's started);
// on Linux the desktop decides where it goes. One that's running only gets the profile loaded.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readlinkSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { type ChromeInstall, chromeInstalls, findChrome } from './direct.ts'

// A Chrome to open: with the Kothar extension's profile (its folder's name) when that's known.
export type ChromeToOpen = { install: ChromeInstall; profile?: string }

// The other browsers Kothar pairs with (native.ts), beside Chrome's own channels.
function otherInstalls(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): ChromeInstall[] {
  if (platform === 'darwin') {
    const base = join(home, 'Library', 'Application Support')
    return [
      { name: 'Brave', app: 'Brave Browser', dir: join(base, 'BraveSoftware', 'Brave-Browser') },
      { name: 'Edge', app: 'Microsoft Edge', dir: join(base, 'Microsoft Edge') },
    ]
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    return [
      { name: 'Brave', app: 'brave', dir: join(local, 'BraveSoftware', 'Brave-Browser', 'User Data') },
      { name: 'Edge', app: 'msedge', dir: join(local, 'Microsoft', 'Edge', 'User Data') },
    ]
  }
  const config = env.XDG_CONFIG_HOME ?? join(home, '.config')
  return [
    { name: 'Brave', app: 'brave-browser', dir: join(config, 'BraveSoftware', 'Brave-Browser') },
    { name: 'Edge', app: 'microsoft-edge', dir: join(config, 'microsoft-edge') },
  ]
}

/** The profile in this browser folder where the Kothar extension last ran, and when. Only folder names and times are
 * looked at: Chrome keeps a folder per extension that saved something, as Kothar's does its pairing. */
function profileWith(dir: string, extensionId: string): { profile: string; at: number } | undefined {
  let profiles: string[]
  try {
    profiles = readdirSync(dir)
  } catch {
    return undefined
  }
  let last: { profile: string; at: number } | undefined
  for (const profile of profiles) {
    try {
      const at = statSync(join(dir, profile, 'Local Extension Settings', extensionId)).mtimeMs
      if (!last || at > last.at) last = { profile, at }
    } catch {
      // Not a profile, or one without the Kothar extension.
    }
  }
  return last
}

/** The Chrome the user paired: the browser and profile where the Kothar extension ran last. When none shows it, the
 * Chrome Settings → Browser would open, on whichever profile it picks. */
export function chromeToOpen(extensionId: string, platform: NodeJS.Platform = process.platform, home = homedir(), env: NodeJS.ProcessEnv = process.env): ChromeToOpen | undefined {
  const chromes = chromeInstalls(platform, home, env)
  const paired = [...chromes, ...otherInstalls(platform, home, env)]
    .flatMap((install) => {
      const found = profileWith(install.dir, extensionId)
      return found ? [{ install, ...found }] : []
    })
    .sort((a, b) => b.at - a.at)[0]
  if (paired) return { install: paired.install, profile: paired.profile }
  const install = findChrome(chromes)?.install
  return install && { install }
}

/** Whether this browser is running, as its folder says: Chrome holds a link there naming its process (macOS and Linux;
 * a crashed one leaves it behind), or a lock file (Windows). */
export function isRunning(dir: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') return existsSync(join(dir, 'lockfile'))
  try {
    const pid = Number(readlinkSync(join(dir, 'SingletonLock')).split('-').at(-1))
    if (!Number.isInteger(pid) || pid <= 0) return false
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** On Windows, the browser's program: beside its data for a user's own install, else in Program Files. */
function windowsProgram(install: ChromeInstall, env: NodeJS.ProcessEnv): string | undefined {
  const own = join(install.dir, '..')
  const vendor = env.LOCALAPPDATA && own.startsWith(env.LOCALAPPDATA) ? own.slice(env.LOCALAPPDATA.length) : undefined
  const bases = [own, ...(vendor ? [env.ProgramFiles, env['ProgramFiles(x86)']].flatMap((base) => (base ? [join(base, vendor)] : [])) : [])]
  return bases.map((base) => join(base, 'Application', `${install.app}.exe`)).find((file) => existsSync(file))
}

/** The command that opens it quietly. program: the browser's own, on Windows. */
export function launchCommand(chrome: ChromeToOpen, running: boolean, platform: NodeJS.Platform = process.platform, program = chrome.install.app): [string, string[]] {
  const profile = chrome.profile ? [`--profile-directory=${chrome.profile}`] : []
  if (platform === 'darwin') return ['open', ['-n', '-g', '-a', chrome.install.app, '--args', '--no-startup-window', ...profile]]
  const args = [...(running ? ['--no-startup-window'] : []), ...profile]
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', '/min', program, ...args]]
  return [program, args]
}

/** Opens it quietly. False when it couldn't be started. */
export function launchChrome(chrome: ChromeToOpen, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  // Windows shows an error box of its own for a program that isn't there.
  const program = platform === 'win32' ? windowsProgram(chrome.install, env) : chrome.install.app
  if (!program) return Promise.resolve(false)
  const [command, args] = launchCommand(chrome, isRunning(chrome.install.dir, platform), platform, program)
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
      child.on('error', () => resolve(false))
      // On Linux this is Chrome itself, which stays. Elsewhere it's a helper that ends once Chrome is started, and
      // fails when there's no such app.
      if (platform === 'linux') child.on('spawn', () => resolve(true))
      else child.on('exit', (code) => resolve(code === 0))
      child.unref()
    } catch {
      resolve(false)
    }
  })
}
