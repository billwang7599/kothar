import { randomBytes } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openPrivateFolder, PRIVATE_DIR } from './private-folder.ts'

// How the kothar CLI (packages/cli) finds a running core and proves it may drive it. While a core runs, it keeps
// <garage>/cli.json: its port and a token of the CLI's own, readable only by the user (0600). The server takes that
// token only on a WebSocket with no Origin header. Browsers always send Origin on a WebSocket, so a web page can never
// use it. A program the user runs can read the file; that's the point, and it could already read the garage itself.
// An agent can't: the file, and the one it's written through, are in the private folder, kept from every sandbox
// (private-folder.ts). <garage>/cli.json itself is a link to it, for whoever looks there: every kothar command so far.
// Going back to Kothar 0.6.0 works: its core puts a plain file in the link's place, and the next one here a link again.
// The UI's own token is never written by the core. The desktop app hands it to its window from memory
// (packages/desktop/src/core-token.ts); a plain browser tab keeps it in sessionStorage, which the browser may write to
// its profile on disk.
// The core holds the garage alone (garage-lock.ts), so one core writes this file; it removes it on close while it's
// still its own.

export const CLI_FILE = 'cli.json'

export type CliAccess = { port: number; token: string; pid: number }

export const newCliToken = () => randomBytes(32).toString('base64url')

/** Writes the file for this core and returns its removal, which leaves a newer core's file alone. */
export function writeCliAccess(garage: string, access: CliAccess): () => void {
  const file = join(openPrivateFolder(garage), CLI_FILE)
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(access) + '\n', { mode: 0o600 })
  // mode applies only to a new file; a temp file left by a crash keeps the mode it had.
  chmodSync(temp, 0o600)
  renameSync(temp, file)
  const link = join(garage, CLI_FILE)
  // Made beside it and renamed over it, so a command never finds nothing there. Relative, so the main folder can move.
  const newLink = `${link}.${process.pid}.tmp`
  rmSync(newLink, { force: true })
  symlinkSync(join(PRIVATE_DIR, CLI_FILE), newLink)
  renameSync(newLink, link)
  return () => {
    // The link first: it reads as this core's only while the file behind it is.
    for (const path of [link, file]) {
      try {
        if (readAccess(path)?.token === access.token) unlinkSync(path)
      } catch {}
    }
  }
}

export const readCliAccess = (garage: string) => readAccess(join(garage, CLI_FILE))

function readAccess(path: string): CliAccess | undefined {
  try {
    const { port, token, pid } = JSON.parse(readFileSync(path, 'utf8'))
    if (!Number.isInteger(port) || typeof token !== 'string' || !token) return undefined
    return { port, token, pid: Number(pid) }
  } catch {
    return undefined
  }
}
