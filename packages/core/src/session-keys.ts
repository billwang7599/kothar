import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keepFromSandbox } from './kept-paths.ts'

// Each session's key for Kothar's tools (kothar-mcp.ts) sits in a folder of its own that every other session's
// sandbox is denied, never in the engine's environment: on macOS any process of the same user, a sandboxed one
// included, can read another's environment (sysctl KERN_PROCARGS2), so an agent in a chat with limits could take a key
// from a chat on Allow all and act as it. The engine reads it from here (SessionOptions.kotharMcp.dir); its own
// sandbox gets the folder back (Sandbox.own).
export const SESSION_KEYS_DIR = 'session-keys'
export const KEY_FILE = 'token'

export function openSessionKeys(garage: string) {
  const root = join(garage, SESSION_KEYS_DIR)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  // Empties the folder but never deletes it: a Linux sandbox still running, left by a core that crashed, would then see
  // the next one and the keys in it (bwrap.ts).
  const empty = () => {
    // Gone with the whole main folder: nothing left to clear.
    if (!existsSync(root)) return
    for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true, force: true })
  }
  // What a core that stopped without cleaning up left: its keys died with it.
  empty()
  const show = keepFromSandbox(root, { folder: true })
  return {
    /** A new folder holding token in KEY_FILE, readable by this user only. */
    write(token: string) {
      const dir = join(root, randomBytes(12).toString('hex'))
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(join(dir, KEY_FILE), token, { mode: 0o600 })
      return dir
    },
    remove: (dir: string) => rmSync(dir, { recursive: true, force: true }),
    close() {
      show()
      empty()
    },
  }
}
