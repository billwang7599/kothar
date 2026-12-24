import { randomBytes } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// How the kothar CLI (packages/cli) finds a running core and proves it may drive it. While a core runs, it keeps
// <garage>/cli.json: its port and a token of the CLI's own, readable only by the user (0600). The server takes that
// token only on a WebSocket with no Origin header. Browsers always send Origin on a WebSocket, so a web page can never
// use it. A program the user runs can read the file; that's the point, and it could already read the garage itself.
// An agent can't: the file, and the one it's written through, are kept from every sandbox (main.ts).
// The UI's own token is never written by the core. The desktop app hands it to its window from memory
// (packages/desktop/src/core-token.ts); a plain browser tab keeps it in sessionStorage, which the browser may write to
// its profile on disk.
// The core holds the garage alone (garage-lock.ts), so one core writes this file; it removes it on close while it's
// still its own.

export const CLI_FILE = 'cli.json'

export type CliAccess = { port: number; token: string; pid: number }

export const newCliToken = () => randomBytes(32).toString('base64url')

/** The file, and the one this process writes it through first (renamed over it), both holding the token. */
export const cliAccessFiles = (garage: string) => {
  const file = join(garage, CLI_FILE)
  return { file, temp: `${file}.${process.pid}.tmp` }
}

/** Writes the file for this core and returns its removal, which leaves a newer core's file alone. */
export function writeCliAccess(garage: string, access: CliAccess): () => void {
  const { file, temp } = cliAccessFiles(garage)
  writeFileSync(temp, JSON.stringify(access) + '\n', { mode: 0o600 })
  // mode applies only to a new file; a temp file left by a crash keeps the mode it had.
  chmodSync(temp, 0o600)
  renameSync(temp, file)
  return () => {
    try {
      if (readCliAccess(garage)?.token === access.token) unlinkSync(file)
    } catch {}
  }
}

export function readCliAccess(garage: string): CliAccess | undefined {
  try {
    const { port, token, pid } = JSON.parse(readFileSync(join(garage, CLI_FILE), 'utf8'))
    if (!Number.isInteger(port) || typeof token !== 'string' || !token) return undefined
    return { port, token, pid: Number(pid) }
  } catch {
    return undefined
  }
}
