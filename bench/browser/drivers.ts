// One driver per tool: the same few actions (connect, navigate, snapshot, find, click, type, screenshot, new tab), each
// done the way an agent calls that tool, with no model. Every driver attaches to a fresh headless Chrome the bench
// started (its own throwaway profile), so the browser is the same binary and state for all of them.
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mkdirSync, writeFileSync } from 'node:fs'
import { newTools, run, type Tools } from '../../extensions/browser/bench/harness.ts'
import { McpClient, type McpResult, textOf } from './mcp.ts'

const exec = promisify(execFile)

/** What a timed action gave back: the text the agent reads, and the bytes of an image if any. */
export type Answer = { text: string; imageBytes?: number }

export type Driver = {
  name: string
  /** Whether navigate's answer already holds the page's text (no snapshot call needed to see the page). */
  navigateReads: boolean
  /** endpoint: Chrome's DevTools HTTP address; browserPath: its /devtools/browser/<id> path. */
  connect(endpoint: string, browserPath: string): Promise<void>
  navigate(url: string): Promise<Answer>
  snapshot(): Promise<Answer>
  find?(text: string): Promise<Answer>
  click(ref: string, label: string): Promise<Answer>
  type(ref: string, label: string, text: string): Promise<Answer>
  screenshot(): Promise<Answer>
  newTab(url: string): Promise<Answer>
  /** The ref of the first element whose line has label (role "name"), in a snapshot this tool gave. */
  refOf(snapshot: string, label: string): string
  close(): Promise<void>
}

const answerOf = (result: McpResult | unknown): Answer => {
  if (typeof result === 'string') return { text: result }
  const r = result as McpResult
  const images = (r.content ?? []).filter((c) => c.type === 'image' && c.data)
  return { text: textOf(r), ...(images.length && { imageBytes: images.reduce((n, c) => n + Math.floor((c.data!.length * 3) / 4), 0) }) }
}

const lineWith = (snapshot: string, label: string) => {
  const line = snapshot.split('\n').find((l) => l.includes(label))
  if (!line) throw new Error(`No ${label} in the snapshot (${snapshot.length} chars): ${snapshot.slice(0, 400)}`)
  return line
}

// Kothar's Browser tools, called in this process as the core calls them for an agent (the engine's MCP hop to the core
// isn't counted; it's the same for every tool Kothar exposes and is a JSON message on a local socket).
//
// route 'plain': the tools drive Chrome's DevTools endpoint themselves. route 'direct': the way Kothar reaches the user's
// own Chrome with no extension (direct.ts): Kothar holds one connection to Chrome, found through the DevToolsActivePort
// file in Chrome's folder, and each space's tools talk to Kothar's local endpoint in front of it (one more local hop).
export function kothar(route: 'plain' | 'direct' = 'plain'): Driver {
  let tools: Tools
  let direct: { close(): Promise<void> } | undefined
  let folder = ''
  const call = (name: string, input: Record<string, unknown>) => run(tools, name, input)
  return {
    name: route === 'plain' ? 'Kothar' : 'Kothar (direct route)',
    navigateReads: true,
    async connect(endpoint, browserPath) {
      if (route === 'direct') {
        // A Chrome folder of its own holding only DevToolsActivePort, pointing at the endpoint given (the bench's byte
        // counter in front of Chrome), as Chrome writes it once the Remote debugging switch is on.
        folder = mkdtempSync(join(tmpdir(), 'kb-direct-'))
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'DevToolsActivePort'), `${new URL(endpoint).port}\n${browserPath}\n`)
        const { startDirect } = await import('../../extensions/browser/direct.ts')
        const started = await startDirect({ stateFile: join(folder, 'kothar-direct.json'), installs: [{ name: 'Chrome', app: 'chrome', dir: folder }] })
        direct = started
        if (!(await started.connection(10_000))) throw new Error(`Direct route didn't connect: ${started.state}`)
        tools = newTools(async () => started.cdpUrl('space'))
      } else tools = newTools(async () => endpoint)
      await call('browser_tabs', { action: 'list' })
    },
    navigate: async (url) => answerOf(await call('browser_open', { url })),
    snapshot: async () => answerOf(await call('browser_snapshot', {})),
    find: async (text) => answerOf(await call('browser_find', { text })),
    click: async (ref) => answerOf(await call('browser_act', { action: 'click', ref })),
    type: async (ref, _label, text) => answerOf(await call('browser_type', { ref, text })),
    screenshot: async () => answerOf(await call('browser_screenshot', {})),
    newTab: async (url) => answerOf(await call('browser_open', { url, newTab: true })),
    refOf: (snapshot, label) => {
      const found = /\[(e\d+)\]/.exec(lineWith(snapshot, label))
      if (!found) throw new Error(`No ref on ${label}`)
      return found[1]!
    },
    async close() {
      await tools?.stop()
      await direct?.close()
      if (folder) rmSync(folder, { recursive: true, force: true })
    },
  }
}

/** An MCP server's start, initialize and tools/list (the handshake an engine does), apart from attaching to Chrome. */
export type McpTimes = { spawnMs: number }

// Microsoft's Playwright MCP, attached over CDP to the bench's Chrome.
export function playwrightMcp(bin: string, times: McpTimes): Driver {
  let mcp: McpClient
  let out = ''
  return {
    name: 'Playwright MCP',
    navigateReads: false, // its navigate answers with the URL and title only
    async connect(endpoint) {
      out = mkdtempSync(join(tmpdir(), 'kb-pw-out-'))
      const start = performance.now()
      mcp = new McpClient(bin, ['--cdp-endpoint', endpoint, '--output-dir', out])
      await mcp.initialize()
      await mcp.tools()
      times.spawnMs = performance.now() - start
      await mcp.call('browser_tabs', { action: 'list' })
    },
    navigate: async (url) => answerOf(await mcp.call('browser_navigate', { url })),
    snapshot: async () => answerOf(await mcp.call('browser_snapshot', {})),
    find: async (text) => answerOf(await mcp.call('browser_find', { text })),
    click: async (ref, label) => answerOf(await mcp.call('browser_click', { element: label, target: ref })),
    type: async (ref, label, text) => answerOf(await mcp.call('browser_type', { element: label, target: ref, text })),
    screenshot: async () => answerOf(await mcp.call('browser_take_screenshot', {})),
    newTab: async (url) => answerOf(await mcp.call('browser_tabs', { action: 'new', url })),
    refOf: (snapshot, label) => {
      const found = /\[ref=([^\]\s]+)\]/.exec(lineWith(snapshot, label))
      if (!found) throw new Error(`No ref on ${label}`)
      return found[1]!
    },
    async close() {
      await mcp?.close()
      if (out) rmSync(out, { recursive: true, force: true })
    },
  }
}

// Google's Chrome DevTools MCP, attached with --browserUrl. Its navigate and click don't return the page; an agent takes
// a snapshot after them to see it.
export function devtoolsMcp(bin: string, times: McpTimes): Driver {
  let mcp: McpClient
  // Its tools take the page to act on (pageId); the selected one, from list_pages ("1: <url> [selected]").
  let pageId = 1
  const selected = async () => {
    const text = textOf(await mcp.call('list_pages', {}))
    const found = /^(\d+):.*\[selected\]/m.exec(text) ?? /^(\d+):/m.exec(text)
    if (found) pageId = Number(found[1])
  }
  return {
    name: 'Chrome DevTools MCP',
    navigateReads: false,
    async connect(endpoint) {
      const start = performance.now()
      mcp = new McpClient(bin, ['--browserUrl', endpoint, '--no-usage-statistics'], { CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1', CI: '1' })
      await mcp.initialize()
      await mcp.tools()
      times.spawnMs = performance.now() - start
      await selected()
    },
    navigate: async (url) => answerOf(await mcp.call('navigate_page', { pageId, type: 'url', url })),
    snapshot: async () => answerOf(await mcp.call('take_snapshot', { pageId })),
    click: async (ref) => answerOf(await mcp.call('click', { pageId, uid: ref })),
    type: async (ref, _label, text) => answerOf(await mcp.call('fill', { pageId, uid: ref, value: text })),
    screenshot: async () => answerOf(await mcp.call('take_screenshot', { pageId })),
    async newTab(url) {
      const answer = answerOf(await mcp.call('new_page', { url }))
      // Untimed in effect: a few ms to learn the new page's id, which its next call needs.
      const found = /^(\d+):.*\[selected\]/m.exec(answer.text)
      if (found) pageId = Number(found[1])
      return answer
    },
    refOf: (snapshot, label) => {
      const found = /uid=(\S+)/.exec(lineWith(snapshot, label))
      if (!found) throw new Error(`No uid on ${label}`)
      return found[1]!
    },
    close: async () => mcp?.close(),
  }
}

// Vercel's agent-browser: a CLI an agent runs once per action (a Rust binary talking to its own background daemon).
// Each timed action is one CLI run, as an agent's shell tool would run it.
export function agentBrowser(bin: string, round: number): Driver {
  const session = `kb${process.pid}r${round}`
  const shots = mkdtempSync(join(tmpdir(), 'kb-ab-shots-'))
  let shot = 0
  const cli = async (...args: string[]) => {
    const { stdout } = await exec(bin, ['--session', session, ...args], { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, AGENT_BROWSER_SESSION: session } })
    return stdout
  }
  return {
    name: 'agent-browser',
    navigateReads: false,
    async connect(endpoint) {
      await cli('connect', endpoint)
    },
    navigate: async (url) => ({ text: await cli('open', url) }),
    snapshot: async () => ({ text: await cli('snapshot') }),
    click: async (ref) => ({ text: await cli('click', `@${ref}`) }),
    type: async (ref, _label, text) => ({ text: await cli('fill', `@${ref}`, text) }),
    async screenshot() {
      const file = join(shots, `${shot++}.png`)
      const text = await cli('screenshot', file)
      return { text, imageBytes: statSync(file).size }
    },
    newTab: async (url) => ({ text: await cli('tab', 'new', url) }),
    refOf: (snapshot, label) => {
      const found = /\[ref=([^\]\s,]+)/.exec(lineWith(snapshot, label))
      if (!found) throw new Error(`No ref on ${label}`)
      return found[1]!
    },
    async close() {
      // Ends this session's daemon; the bench stops Chrome itself.
      await cli('close').catch(() => {})
      rmSync(shots, { recursive: true, force: true })
    },
  }
}
