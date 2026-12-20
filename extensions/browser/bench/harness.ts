// What the browser benches share (speed.ts, task.ts): local pages on a server of their own, a headless Chrome on a
// profile that's thrown away, the browser tools called as an agent calls them, and timings reported as medians.
// Bench only: nothing here ships.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionHost } from '@kothar/extension-api'
import { createBrowserTools } from '../tools.ts'

/** The browser to run (any Chrome or Chromium). */
export const CHROME = process.env.CHROME ?? 'google-chrome'

/** A small HTML page with this title, body and script. */
export const page = (title: string, body: string, script = '') =>
  `<!doctype html><html><head><title>${title}</title></head><body>${body}<script>${script}</script></body></html>`

/**
 * Serves pages by path on 127.0.0.1. special answers a path itself first (true when it did), for slow or odd
 * responses; anything else not in pages is a 404. The query string is ignored.
 */
export async function serve(pages: Record<string, string>, special: (path: string, response: ServerResponse) => boolean = () => false) {
  const server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0]!
    if (special(path, response)) return
    const html = pages[path]
    if (!html) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'text/html' }).end(html)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  return { base, close }
}

/**
 * A headless Chrome of its own, on a profile that's thrown away. With --remote-debugging-port=0 it writes
 * DevToolsActivePort into that folder, as Chrome does once the user turns on the Remote debugging switch. endpoint is
 * Chrome's own DevTools endpoint; stop ends Chrome and deletes the profile.
 */
export async function startChrome(prefix: string) {
  const profile = mkdtempSync(join(tmpdir(), prefix))
  const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-sandbox', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const endpoint = await new Promise<string>((resolve, reject) => {
    let said = ''
    chrome.stderr.on('data', (chunk) => {
      said += String(chunk)
      const found = /DevTools listening on ws:\/\/([^/]+)\//.exec(said)
      if (found) resolve(`http://${found[1]}`)
    })
    chrome.on('exit', () => reject(new Error(`Chrome exited: ${said}`)))
  })
  const stop = async () => {
    const exited = new Promise((resolve) => chrome.once('exit', resolve))
    chrome.kill()
    await exited
    rmSync(profile, { recursive: true, force: true })
  }
  return { profile, endpoint, stop }
}

export type Tools = ReturnType<typeof createBrowserTools>
const host = { requestPermission: async () => ({ allow: true }) } as unknown as ExtensionHost
const call = { caller: { id: 'chat', name: 'Bench', engine: 'fake' }, values: {}, host } as unknown as Parameters<NonNullable<Tools['tools'][number]['run']>>[1]

/** The browser tools for one space, reaching Chrome at endpointOf, every permission allowed. */
export const newTools = (endpointOf: () => Promise<string>) =>
  createBrowserTools({ host: () => host, spaceIdOf: () => 'space', endpointOf, activity: () => {}, ready: () => true })

/** Calls a tool by name, as an agent does. */
export const run = async (tools: Tools, name: string, input: Record<string, unknown>): Promise<unknown> => tools.tools.find((t) => t.name === name)!.run(input, call)

/** The ref (e12) of the first line of a tool's page text that has label. */
export const ref = (text: unknown, label: string) => {
  const line = String(text).split('\n').find((l) => l.includes(label))
  const found = line && /\[(e\d+)\]/.exec(line)
  if (!found) throw new Error(`No ${label} in:\n${text}`)
  return found[1]!
}

/** Times kept by step name; time runs one and keeps how long it took, report prints each step's median. */
export function timings() {
  const times: Record<string, number[]> = {}
  const time = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
    const start = performance.now()
    const result = await work()
    const took = performance.now() - start
    ;(times[step] ??= []).push(took)
    if (process.env.VERBOSE) console.error(`${step}: ${Math.round(took)} ms`)
    return result
  }
  const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!
  const report = (heading: string) => {
    console.log(heading)
    for (const [step, list] of Object.entries(times)) console.log(`${step.padEnd(34)} ${Math.round(median(list)).toString().padStart(6)}`)
  }
  return { times, time, report }
}
