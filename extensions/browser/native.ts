// Pairing the Kothar Chrome extension with no code to paste: Kothar registers a native messaging host with Chrome
// (sh.kothar.browser), and the extension asks it for the pairing code (agent.js fromKothar). Chrome runs the host only
// for the extension whose id is in its manifest (allowed_origins), so no web page or other extension can ask.
//
// The host is a tiny shell script that prints one message Kothar wrote beforehand (Chrome's framing: a 4-byte length,
// then JSON), so it needs no Node and answers even while Kothar is closed. The message holds the code, so it's kept
// like the relay's own state file: readable by the user only. When the code changes (New code, another port), Kothar
// writes the message again and the extension picks it up on its next try.
//
// macOS and Linux only: Windows registers hosts in the registry, and there the extension still takes a pasted code.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { writeWhole } from './saved.ts'

export const NATIVE_HOST = 'sh.kothar.browser'

// Each Chromium browser's own folder, relative to home: the host goes in its NativeMessagingHosts folder, only for the
// browsers that are there.
const BROWSER_DIRS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: [
    'Library/Application Support/Google/Chrome',
    'Library/Application Support/Google/Chrome Beta',
    'Library/Application Support/Google/Chrome Dev',
    'Library/Application Support/Google/Chrome Canary',
    'Library/Application Support/Chromium',
    'Library/Application Support/BraveSoftware/Brave-Browser',
    'Library/Application Support/Microsoft Edge',
  ],
  linux: [
    '.config/google-chrome',
    '.config/google-chrome-beta',
    '.config/google-chrome-unstable',
    '.config/chromium',
    '.config/BraveSoftware/Brave-Browser',
    '.config/microsoft-edge',
  ],
}

export type NativeHostOptions = {
  // Browser's own folder (host.storage.dir): the script and its message go in native-host/ there.
  storageDir: string
  // The Kothar Chrome extension's id (relay.ts extensionId).
  extensionId: string
  // Tests: a fake home and platform.
  home?: string
  platform?: NodeJS.Platform
}

export type NativeHost = {
  // Whether a browser has the host: the extension then pairs by itself.
  readonly registered: boolean
  // Writes the code the host answers with, when it changed.
  setCode(code: string): void
  // Takes the host out of every browser and deletes its files (Browser turned off).
  remove(): void
}

// Chrome's native messaging framing: the JSON's length in 4 bytes, in the machine's byte order (little-endian on
// every Mac and Linux machine Kothar runs on), then the JSON.
export function frame(message: object): Buffer {
  const body = Buffer.from(JSON.stringify(message))
  const length = Buffer.alloc(4)
  length.writeUInt32LE(body.length)
  return Buffer.concat([length, body])
}

const messageFileIn = (storageDir: string) => join(storageDir, 'native-host', 'pairing.msg')

/** The code the host was last given, for a relay whose own file is damaged; undefined when there's none. */
export function codeGiven(storageDir: string): string | undefined {
  try {
    const { code } = JSON.parse(readFileSync(messageFileIn(storageDir)).subarray(4).toString()) as { code?: unknown }
    return typeof code === 'string' ? code : undefined
  } catch {
    return undefined
  }
}

// A path quoted for sh: Kothar's folder has a space in it.
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`

export function nativeHostManifestDirs(home = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  return (BROWSER_DIRS[platform] ?? []).map((dir) => join(home, dir)).filter((dir) => existsSync(dir)).map((dir) => join(dir, 'NativeMessagingHosts'))
}

export function registerNativeHost(options: NativeHostOptions): NativeHost {
  const messageFile = messageFileIn(options.storageDir)
  const folder = dirname(messageFile)
  const script = join(folder, 'kothar-pairing')
  const manifestName = `${NATIVE_HOST}.json`
  const dirs = nativeHostManifestDirs(options.home, options.platform)
  let written: string | undefined

  const writeIfChanged = (file: string, text: string | Buffer, mode: number) => {
    let now: Buffer | undefined
    try {
      now = readFileSync(file)
    } catch {}
    if (!now || !now.equals(Buffer.from(text))) writeWhole(file, text, { mode })
    else chmodSync(file, mode)
  }

  let registered = false
  if (dirs.length) {
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      // Chrome passes the extension's origin as an argument and the message on stdin; the answer is the same for both.
      writeIfChanged(script, `#!/bin/sh\n# Kothar's pairing code for its Chrome extension (Settings → Browser).\nexec /bin/cat ${quoted(messageFile)}\n`, 0o700)
      const manifest = `${JSON.stringify(
        {
          name: NATIVE_HOST,
          description: 'Kothar: pairs the Kothar Chrome extension with Kothar',
          path: script,
          type: 'stdio',
          allowed_origins: [`chrome-extension://${options.extensionId}/`],
        },
        null,
        2,
      )}\n`
      for (const dir of dirs) {
        try {
          mkdirSync(dir, { recursive: true })
          writeIfChanged(join(dir, manifestName), manifest, 0o644)
          registered = true
        } catch {
          // That browser's folder isn't writable: it takes a pasted code.
        }
      }
    } catch {
      registered = false
    }
  }

  return {
    get registered() {
      return registered
    },
    setCode(code) {
      if (!registered || code === written) return
      try {
        writeIfChanged(messageFile, frame({ code }), 0o600)
        written = code
      } catch {}
    },
    remove() {
      unregisterNativeHost(options)
      registered = false
      written = undefined
    },
  }
}

// Takes the host out of every browser and deletes its files: Browser turned off, or connecting without the extension.
export function unregisterNativeHost(options: Pick<NativeHostOptions, 'storageDir' | 'home' | 'platform'>): void {
  for (const dir of nativeHostManifestDirs(options.home, options.platform)) rmSync(join(dir, `${NATIVE_HOST}.json`), { force: true })
  rmSync(join(options.storageDir, 'native-host'), { recursive: true, force: true })
}
