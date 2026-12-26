// A process for bad-requests.test.ts: the real server (server.ts) on a port of its own, with a stand-in core whose files
// go wrong in the ways real ones can. It has no last-resort error handler (unexpected-errors.ts), so an error
// nothing catches ends it at once, and the test sees that. It sends its port once it listens, and how many files it holds open when
// asked ('files').
import { mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Core } from './core.ts'
import { openRemoteAccess } from './remote-access.ts'
import { startServer } from './server.ts'

const [uiOrigin, token, cliToken, publicOrigin] = process.argv.slice(2) as [string, string, string, string]

const dir = mkdtempSync(join(tmpdir(), 'kothar-bad-requests-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
const page = join(dir, 'index.html')
writeFileSync(page, '<!doctype html><title>Kothar</title>')
// Bigger than what a connection takes in before its other end reads, so a download can be left halfway. Nothing is
// written in them, so they take no room on the disk.
const BIG_BYTES = 32 * 1024 * 1024
const big = join(dir, 'big.png')
for (const file of [big, join(dir, 'big.js')]) {
  writeFileSync(file, '')
  truncateSync(file, BIG_BYTES)
}

// Files that fail once they're read: gone since they were looked up, or a folder by now.
const FILES: Record<string, string> = { gone: join(dir, 'gone.png'), folder: dir, big }
const fail = () => {
  throw new Error('a file gone between two looks')
}
const own: Record<string, unknown> = {
  startupProblems: () => [],
  serveMcp: () => async () => {},
  attachment: (_chat: string, file: string) => ({ path: FILES[file] ?? page, mimeType: 'text/plain', name: file === 'odd-name' ? '\ud800.txt' : 'a.txt' }),
  chatImage: (_chat: string, path: string) => (path === 'throws' ? fail() : { path: FILES[path] ?? big, mimeType: 'image/png', size: BIG_BYTES }),
  chatFile: (_chat: string, path: string) => ({ path: FILES[path] ?? page, mimeType: 'application/pdf', size: 1024 }),
  extensionFile: (_id: string, path: string) => (path === 'throws' ? fail() : { path: FILES[path] ?? page, mimeType: 'image/png' }),
  dropUpload: fail,
}
const core = new Proxy(own, { get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : () => []) })

const access = openRemoteAccess({ garage: dir, app: '0.0.0', name: 'box' })
access.setPublicOrigin(publicOrigin, true)
const server = await startServer({ core: core as unknown as Core, port: 0, uiOrigin, token, cliToken, uiDir: dir, access })

process.on('message', (message) => {
  if (message === 'files') process.send!({ files: readdirSync('/dev/fd').length })
})
// The test is done with this process, or gone.
process.on('disconnect', () => process.exit(0))
process.send!({ port: server.port })
