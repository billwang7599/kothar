// A headless Chrome of the bench's own, on a throwaway profile, that can't reach the internet (every host but 127.0.0.1
// fails to resolve at once, so a saved page's leftover links to images or fonts fail fast and the same way for every
// tool), and a byte counter in front of its DevTools port.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, connect as tcp, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** The browser to run (any Chrome or Chromium). */
export const CHROME = process.env.CHROME ?? 'google-chrome'

export const CHROME_ARGS = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--window-size=1280,800', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1', '--remote-debugging-port=0']

export async function startChrome(prefix = 'kb-chrome-', extra: string[] = []) {
  const profile = mkdtempSync(join(tmpdir(), prefix))
  const chrome = spawn(CHROME, [...CHROME_ARGS, ...extra, `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const { port, path } = await new Promise<{ port: number; path: string }>((resolve, reject) => {
    let said = ''
    chrome.stderr!.on('data', (chunk) => {
      said += String(chunk)
      const found = /DevTools listening on ws:\/\/[^:]+:(\d+)(\/\S+)/.exec(said)
      if (found) resolve({ port: Number(found[1]), path: found[2]! })
    })
    chrome.on('exit', () => reject(new Error(`Chrome exited: ${said.slice(-2000)}`)))
  })
  const stop = async () => {
    if (chrome.exitCode === null) {
      const exited = new Promise((resolve) => chrome.once('exit', resolve))
      chrome.kill()
      await exited
    }
    rmSync(profile, { recursive: true, force: true })
  }
  return { profile, port, path, endpoint: `http://127.0.0.1:${port}`, pid: chrome.pid, stop }
}

/**
 * Forwards a local port to Chrome's DevTools port byte for byte and counts what crosses each way. Chrome builds its
 * webSocketDebuggerUrl from the request's Host header, so a client that asks /json/version here is sent back here too.
 * toChrome: requests (tool → Chrome); fromChrome: answers and events (Chrome → tool).
 */
export async function countingProxy(chromePort: number) {
  const counts = { toChrome: 0, fromChrome: 0 }
  const sockets = new Set<Socket>()
  const server = createServer((client) => {
    const upstream = tcp(chromePort, '127.0.0.1')
    // No Nagle: without this, small messages sit up to 40 ms waiting for an ACK (Linux), which no tool pays without
    // the counter in between.
    client.setNoDelay(true)
    upstream.setNoDelay(true)
    sockets.add(client).add(upstream)
    client.on('data', (chunk) => (counts.toChrome += chunk.length))
    upstream.on('data', (chunk) => (counts.fromChrome += chunk.length))
    client.pipe(upstream)
    upstream.pipe(client)
    const end = () => {
      client.destroy()
      upstream.destroy()
      sockets.delete(client)
      sockets.delete(upstream)
    }
    client.on('error', end).on('close', end)
    upstream.on('error', end).on('close', end)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    endpoint: `http://127.0.0.1:${port}`,
    counts,
    total: () => counts.toChrome + counts.fromChrome,
    close: () => {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}
