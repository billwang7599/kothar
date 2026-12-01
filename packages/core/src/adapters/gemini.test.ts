import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localMachine } from '../machine.ts'
import { type EngineEvent, type SessionOptions } from '../shared.ts'
import { errorKindOf } from './error-kind.ts'
import {
  API_KEY_AUTH,
  AUTH_HINT,
  CONTEXT_FILE,
  GEMINI_ERRORS,
  GEMINI_MODELS,
  commandOfTitle,
  createGemini,
  excludedTools,
  gemini,
  geminiPolicy,
  parseJsonOutput,
  withAuthHint,
} from './gemini.ts'
import { fakeMachine } from './test-machine.ts'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const line = (record: unknown) => JSON.stringify(record) + '\n'
const user = { env: {}, home: '/Users/me' }
const adapter = createGemini(user)

// What Gemini CLI 0.35.3 answered to initialize and session/new (a real handshake, with an API key; no prompt sent).
const INITIALIZED = line({
  jsonrpc: '2.0',
  id: 1,
  result: {
    protocolVersion: 1,
    authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Gemini API key' }],
    agentInfo: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.35.3' },
    agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true }, promptCapabilities: { image: true } },
  },
})
const AVAILABLE = [
  'auto-gemini-3',
  'auto-gemini-2.5',
  'gemini-3.1-pro-preview-customtools',
  'gemini-3-flash-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]
const CREATED = line({
  jsonrpc: '2.0',
  id: 2,
  result: {
    sessionId: 'ses-1',
    modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'autoEdit' }, { id: 'yolo' }] },
    models: { availableModels: AVAILABLE.map((modelId) => ({ modelId, name: modelId })), currentModelId: 'auto-gemini-3' },
  },
})
// What Gemini said to session/new on a Google sign-in Google no longer takes.
const INELIGIBLE =
  'This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products: https://antigravity.google'
const update = (update: unknown) => line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update } })

function startSession(extra: Partial<SessionOptions> = {}) {
  const fake = fakeMachine()
  const events: EngineEvent[] = []
  const session = adapter.start(fake.machine, { cwd: '/tmp/project', instructions: 'Be kind.', ...extra }, (e) => events.push(e))
  return { fake, events, session }
}

async function readySession(extra: Partial<SessionOptions> = {}) {
  const started = startSession(extra)
  started.fake.stdout(INITIALIZED)
  await tick()
  started.fake.stdout(CREATED)
  await tick()
  return started
}

// The session's first prompt: its JSON-RPC id, once the turn has started.
async function prompted(extra: Partial<SessionOptions> = {}) {
  const started = await readySession(extra)
  started.session.prompt('List the files')
  await tick()
  const prompt = started.fake.sent().find((m) => m.method === 'session/prompt')
  return { ...started, promptId: prompt.id }
}

const settingsOf = (env?: Record<string, string>) => JSON.parse(env?.KOTHAR_GEMINI_SETTINGS ?? '{}')

describe('Gemini CLI adapter', () => {
  it('runs `gemini --acp` through a launch script, in the project folder, with Kothar\'s settings and instructions', () => {
    const { fake } = startSession()
    const [spawned] = fake.spawned
    expect(spawned).toMatchObject({ command: '/bin/sh', cwd: '/tmp/project' })
    expect(spawned?.args.slice(2)).toEqual(['gemini', '--acp'])
    expect(spawned?.env?.KOTHAR_GEMINI_INSTRUCTIONS).toBe('Be kind.')
    const settings = settingsOf(spawned?.env)
    expect(settings.context.fileName).toBe(CONTEXT_FILE)
    expect(settings).toMatchObject({
      skills: { enabled: false },
      hooksConfig: { enabled: false },
      general: { enableAutoUpdate: false, checkpointing: { enabled: false } },
      privacy: { usageStatisticsEnabled: false },
    })
    // No server at all must not read as "every server".
    expect(settings.mcp.allowed).toEqual(['kothar-none'])
    expect(settings.tools.exclude).toEqual(['save_memory', 'activate_skill', 'ask_user'])
  })

  it('works in the extra folders, and starts read-only turns in plan mode', () => {
    const { fake } = startSession({ extraDirs: ['/a', '/b'], readOnly: true })
    expect(fake.spawned[0]?.args.slice(2)).toEqual(['gemini', '--acp', '--include-directories', '/a,/b', '--approval-mode', 'plan'])
  })

  it('leaves out the tools switched off, or every built-in one', () => {
    expect(excludedTools({ tools: { off: ['google_web_search'], on: [] } })).toEqual(['google_web_search'])
    expect(excludedTools({ noTools: true })).toContain('run_shell_command')
  })

  it("gives Kothar's MCP servers in session/new, lets only them connect, and asks before an extension server's tools", async () => {
    const { fake } = startSession({
      kotharMcp: { url: 'http://127.0.0.1:4317/mcp', token: 'tok' },
      mcpServers: [
        { name: 'browser', command: 'npx', args: ['@playwright/mcp'] },
        { name: 'notes', command: '/usr/local/bin/notes', allowTools: true },
      ],
    })
    fake.stdout(INITIALIZED)
    await tick()
    const created = fake.sent().find((m) => m.method === 'session/new')
    expect(created.params.mcpServers).toEqual([
      { type: 'http', name: 'kothar', url: 'http://127.0.0.1:4317/mcp', headers: [{ name: 'Authorization', value: 'Bearer tok' }] },
      { name: 'browser', command: '/usr/bin/env', args: ['npx', '@playwright/mcp'], env: [] },
      { name: 'notes', command: '/usr/local/bin/notes', args: [], env: [] },
    ])
    const env = fake.spawned[0]?.env
    expect(settingsOf(env).mcp.allowed).toEqual(['kothar', 'browser', 'notes'])
    expect(env?.KOTHAR_GEMINI_POLICY).toBe(geminiPolicy(['browser']))
    expect(env?.KOTHAR_GEMINI_POLICY).toContain('mcpName = "browser"\ndecision = "ask_user"')
    // The token never goes in the arguments.
    expect(fake.spawned[0]?.args.join(' ')).not.toContain('tok')
  })

  it('lets Gemini refresh its sign-in from the sandbox', () => {
    const sandbox = { writable: ['/work'], readable: [], tmpDir: '/tmp/k' } as any
    const { fake } = startSession({ sandbox })
    expect(fake.spawned[0]?.sandbox?.writable).toEqual([
      '/work',
      '/Users/me/.gemini/oauth_creds.json',
      '/Users/me/.gemini/gemini-credentials.json',
      '/Users/me/.gemini/google_accounts.json',
      '/Users/me/Library/Keychains/login.keychain-db*',
    ])
  })

  it('picks the model with session/set_model', async () => {
    const { fake } = await readySession({ model: 'gemini-2.5-pro' })
    expect(fake.sent().find((m) => m.method === 'session/set_model')?.params).toEqual({ sessionId: 'ses-1', modelId: 'gemini-2.5-pro' })
  })

  it('names a call from its id, and shows a shell call with the command its title starts with', async () => {
    const { fake, events, promptId } = await prompted()
    fake.stdout(
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'run_shell_command-1764583000000',
        status: 'in_progress',
        title: 'ls -la [current working directory /tmp/project] (List the files)',
        content: [],
        locations: [],
        kind: 'execute',
      }),
    )
    fake.stdout(
      update({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'run_shell_command-1764583000000',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'a.txt' } }],
      }),
    )
    fake.stdout(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'One file.' } }))
    fake.stdout(line({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } }))
    await tick()
    expect(events).toEqual([
      { type: 'turn.started' },
      {
        type: 'tool.started',
        toolId: 'run_shell_command-1764583000000',
        name: 'run_shell_command',
        kind: 'shell',
        summary: 'ls -la',
        input: { command: 'ls -la' },
      },
      { type: 'tool.completed', toolId: 'run_shell_command-1764583000000', output: 'a.txt', isError: false },
      { type: 'text.delta', text: 'One file.' },
      { type: 'text.completed', text: 'One file.' },
      { type: 'turn.completed' },
    ])
    // Instructions go in Gemini's system prompt (its context file), not ahead of the prompt.
    expect(fake.sent().find((m) => m.method === 'session/prompt')?.params.prompt).toEqual([{ type: 'text', text: 'List the files' }])
  })

  it('asks before an edit, with the file it writes', async () => {
    const { fake, events } = await prompted()
    fake.stdout(
      line({
        jsonrpc: '2.0',
        id: 7,
        method: 'session/request_permission',
        params: {
          sessionId: 'ses-1',
          options: [
            { optionId: 'proceed_always', name: 'Allow All Edits', kind: 'allow_always' },
            { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
          ],
          toolCall: {
            toolCallId: 'replace-1764583000001',
            status: 'pending',
            title: 'src/a.ts: old => new',
            content: [{ type: 'diff', path: '/tmp/project/src/a.ts', oldText: 'old', newText: 'new' }],
            locations: [{ path: '/tmp/project/src/a.ts' }],
            kind: 'edit',
          },
        },
      }),
    )
    await tick()
    const asked = events.find((e) => e.type === 'permission.requested')
    expect(asked).toMatchObject({ name: 'replace', kind: 'edit', path: '/tmp/project/src/a.ts', input: { path: '/tmp/project/src/a.ts' } })
    expect(events.find((e) => e.type === 'tool.started')).toMatchObject({ name: 'replace', kind: 'edit', path: '/tmp/project/src/a.ts' })
  })

  it("names an MCP server's call, with its arguments from the title", async () => {
    const { fake, events } = await prompted()
    fake.stdout(
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp_kothar_zoom-1764583000002',
        status: 'in_progress',
        title: '{"id":3,"n":4}',
        content: [],
        locations: [],
        kind: 'other',
      }),
    )
    await tick()
    expect(events.find((e) => e.type === 'tool.started')).toMatchObject({
      name: 'mcp_kothar_zoom',
      kind: 'mcp',
      input: { id: 3, n: 4 },
    })
  })

  it('reports a used-up quota as a usage limit, ahead of the failed turn', async () => {
    const { fake, events, promptId } = await prompted()
    fake.stdout(line({ jsonrpc: '2.0', id: promptId, error: { code: 429, message: 'Rate limit exceeded. Try again later.' } }))
    await tick()
    expect(events.slice(-2)).toEqual([
      { type: 'limit.reached', message: 'Rate limit exceeded. Try again later.' },
      { type: 'turn.completed', error: 'Rate limit exceeded. Try again later.', errorKind: 'rate_limit' },
    ])
  })

  it("reads Gemini's quota wording as a usage limit", () => {
    expect(errorKindOf('You have exhausted your capacity on this model. Your quota will reset after 10m.', GEMINI_ERRORS)).toBe('rate_limit')
    expect(errorKindOf('You exceeded your current quota, please check your plan and billing details.', GEMINI_ERRORS)).toBe('rate_limit')
    expect(errorKindOf('Tool "replace" was canceled by the user.', GEMINI_ERRORS)).toBe('other')
  })

  it('reads the command out of a shell call title', () => {
    expect(commandOfTitle('npm test [in packages/core] (Run the tests)')).toBe('npm test')
    expect(commandOfTitle('echo "[x]" [current working directory /p]')).toBe('echo "[x]"')
    expect(commandOfTitle('git status')).toBe('git status')
  })
})

describe('Gemini CLI permission answers', () => {
  it('picks allow_once, never allow_always', async () => {
    const { fake, events, session } = await prompted()
    fake.stdout(
      line({
        jsonrpc: '2.0',
        id: 9,
        method: 'session/request_permission',
        params: {
          sessionId: 'ses-1',
          options: [
            { optionId: 'proceed_always', name: 'Always Allow npm', kind: 'allow_always' },
            { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
            { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
          ],
          toolCall: { toolCallId: 'run_shell_command-1764583000003', title: 'npm test [in .]', locations: [], kind: 'execute' },
        },
      }),
    )
    await tick()
    const asked = events.find((e) => e.type === 'permission.requested')
    expect(asked).toMatchObject({ kind: 'shell', command: 'npm test', summary: 'npm test' })
    if (asked?.type !== 'permission.requested') throw new Error('no request')
    session.respond(asked.requestId, true)
    expect(fake.sent().find((m) => m.id === 9 && m.result)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'proceed_once' } })
  })
})

describe('Gemini CLI detection', () => {
  const version = { 'gemini --version': { code: 0, stdout: '0.35.3\n', stderr: '' } }

  it('finds no engine when gemini is missing', async () => {
    expect(await adapter.detect(fakeMachine().machine)).toEqual({ installed: false, signedIn: false })
  })

  it("lists the models a throwaway session offers, Gemini's own pick first", async () => {
    const fake = fakeMachine(version)
    const detected = adapter.detect(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(CREATED)
    expect(await detected).toEqual({
      installed: true,
      signedIn: true,
      detail: '0.35.3',
      models: AVAILABLE,
      defaultModel: 'auto-gemini-3',
    })
    // No prompt, and the session is closed.
    expect(fake.sent().map((m) => m.method)).toEqual(['initialize', 'session/new'])
    expect(fake.state.killed).toBe(true)
  })

  it("says why it isn't signed in, in Gemini's words", async () => {
    const fake = fakeMachine(version)
    const detected = adapter.detect(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(line({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: INELIGIBLE } }))
    expect(await detected).toMatchObject({ installed: true, signedIn: false, models: GEMINI_MODELS })
    // Gemini's words, then what to do: an API key, or Antigravity for a personal Google account.
    expect((await detected).detail).toBe(`${INELIGIBLE} ${AUTH_HINT}`)
    expect(AUTH_HINT).toMatch(/aistudio\.google\.com.*Antigravity CLI/)
  })

  it('asks for a sign-in when Gemini gives no reason', async () => {
    const fake = fakeMachine(version)
    const detected = adapter.detect(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(line({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Authentication required.' } }))
    expect(await detected).toMatchObject({
      signedIn: false,
      detail: `Not signed in: run gemini in a terminal and sign in. ${AUTH_HINT}`,
    })
  })
})

describe('Gemini CLI API-key accounts', () => {
  const KEY = 'AIzaSy-test-key-0000'

  it('offers API keys only: Kothar runs no Google sign-in', () => {
    expect(adapter.accounts?.apiKeys).toBe(true)
    expect(adapter.accounts?.login).toBeUndefined()
  })

  it("signs a run in with the account's key: GEMINI_API_KEY, and gemini-api-key over ~/.gemini's own sign-in", () => {
    expect(API_KEY_AUTH).toBe('gemini-api-key')
    const { fake } = startSession({ apiKey: KEY, accountDir: '/garage/accounts/gemini/work' })
    const env = fake.spawned[0]?.env
    expect(env?.GEMINI_API_KEY).toBe(KEY)
    expect(settingsOf(env).security).toEqual({ auth: { selectedType: 'gemini-api-key' } })
    // On the environment only, never in `ps`.
    expect(fake.spawned[0]?.args.join(' ')).not.toContain(KEY)
  })

  it("leaves the user's own sign-in alone with no key account", () => {
    const { fake } = startSession()
    const env = fake.spawned[0]?.env
    expect(env?.GEMINI_API_KEY).toBeUndefined()
    expect(settingsOf(env).security).toBeUndefined()
  })

  it("makes one-shot replies with the account's key", async () => {
    const fake = fakeMachine({ '/bin/sh': { code: 0, stdout: '{"response":"ok"}', stderr: '' } })
    const options = { cwd: '/tmp', system: 's', prompt: 'p', model: 'gemini-2.5-flash-lite', timeoutMs: 1000 }
    expect(await adapter.complete!(fake.machine, { ...options, apiKey: KEY })).toBe('ok')
    expect(fake.ran[0]?.env?.GEMINI_API_KEY).toBe(KEY)
    expect(settingsOf(fake.ran[0]?.env).security.auth.selectedType).toBe('gemini-api-key')
  })

  it("says the Default account can't be used, and why, when Google refuses the sign-in", async () => {
    const fake = fakeMachine()
    const status = adapter.accounts!.status(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(line({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: INELIGIBLE } }))
    expect(await status).toEqual({ signedIn: false, note: `${INELIGIBLE} ${AUTH_HINT}` })
    // A key account's key is checked by the core, not by asking Gemini.
    expect(await adapter.accounts!.status(fakeMachine().machine, '/garage/accounts/gemini/work')).toEqual({ signedIn: false })
  })

  it('shares one probe between detection and the Default account', async () => {
    const fake = fakeMachine({ 'gemini --version': { code: 0, stdout: '0.35.3\n', stderr: '' } })
    const status = adapter.accounts!.status(fake.machine)
    const detected = adapter.detect(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(CREATED)
    expect(await status).toEqual({ signedIn: true })
    expect((await detected).signedIn).toBe(true)
    expect(fake.spawned).toHaveLength(1)
  })

  it('says what to do when a turn fails on the sign-in, and never reads it as a limit or the connection', async () => {
    const { fake, events, session } = startSession()
    session.prompt('hi')
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(line({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: INELIGIBLE } }))
    await tick()
    const ended = events.find((e) => e.type === 'turn.completed')
    expect(ended).toEqual({ type: 'turn.completed', error: `${INELIGIBLE} ${AUTH_HINT}`, errorKind: 'other' })
    expect(errorKindOf(INELIGIBLE, GEMINI_ERRORS)).toBe('other')
  })

  it('adds the hint to sign-in errors only, once', () => {
    expect(withAuthHint('API key not valid. Please pass a valid API key.')).toBe(
      `API key not valid. Please pass a valid API key. ${AUTH_HINT}`,
    )
    expect(withAuthHint('Gemini API key is missing or not configured.')).toContain(AUTH_HINT)
    expect(withAuthHint(withAuthHint('Authentication required.'))).toBe(`Authentication required. ${AUTH_HINT}`)
    expect(withAuthHint('Quota exceeded')).toBe('Quota exceeded')
  })

  it('throws a one-shot sign-in error with what to do', async () => {
    const stdout = '{"error":{"type":"Error","message":"API key not valid. Please pass a valid API key."}}'
    const fake = fakeMachine({ '/bin/sh': { code: 1, stdout, stderr: '' } })
    const options = { cwd: '/tmp', system: 's', prompt: 'p', model: 'gemini-2.5-flash-lite', timeoutMs: 1000 }
    await expect(adapter.complete!(fake.machine, options)).rejects.toThrow(/aistudio\.google\.com/)
  })
})

describe('Gemini CLI one-shot replies', () => {
  const output = (record: unknown) => ({ code: 0, stdout: JSON.stringify(record, null, 2), stderr: '' })
  it("replies with Gemini's response, with Kothar's system prompt in place of Gemini's and no tools", async () => {
    const fake = fakeMachine({ '/bin/sh': output({ session_id: 's', response: 'A summary.', stats: {} }) })
    const reply = await adapter.complete!(fake.machine, {
      cwd: '/tmp',
      system: 'Summarize.',
      prompt: 'Lots of text',
      model: 'gemini-2.5-flash-lite',
      timeoutMs: 1000,
    })
    expect(reply).toBe('A summary.')
    const [ran] = fake.ran
    expect(ran?.args.slice(2)).toEqual(['gemini', '--output-format', 'json', '--model', 'gemini-2.5-flash-lite'])
    expect(ran?.input).toBe('Lots of text')
    expect(ran?.env?.KOTHAR_GEMINI_SYSTEM).toBe('Summarize.')
    expect(settingsOf(ran?.env).tools.exclude).toContain('run_shell_command')
  })

  it("throws Gemini's error", async () => {
    const fake = fakeMachine({ '/bin/sh': { code: 1, stdout: '{"error":{"type":"Error","message":"Quota exceeded"}}', stderr: '' } })
    const options = { cwd: '/tmp', system: 's', prompt: 'p', model: 'gemini-2.5-flash-lite', timeoutMs: 1000 }
    await expect(adapter.complete!(fake.machine, options)).rejects.toThrow('Quota exceeded')
  })

  it('reads the JSON past anything printed before it', () => {
    expect(parseJsonOutput('Loaded cached credentials.\n{\n  "response": "hi"\n}')).toEqual({ response: 'hi' })
    expect(parseJsonOutput('nothing')).toEqual({})
  })
})

describe("Gemini CLI's own home", () => {
  const saved = { PATH: process.env.PATH, GEMINI_CLI_HOME: process.env.GEMINI_CLI_HOME }
  let root = ''
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive: true, force: true })
  })

  it("makes one per run with Kothar's settings, instructions and the user's login, and removes it", async () => {
    root = mkdtempSync(join(tmpdir(), 'kothar-gemini-test-'))
    const bin = join(root, 'bin')
    const home = join(root, 'home')
    const project = join(root, 'project')
    for (const dir of [bin, join(home, '.gemini'), project]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{}')
    writeFileSync(join(home, '.gemini', 'settings.json'), '{\n  "security": {\n    "auth": {\n      "selectedType": "oauth-personal"\n    }\n  },\n  "mcpServers": { "mine": {} }\n}')
    // A stand-in for Gemini: records the home it was given and what's in it.
    writeFileSync(
      join(bin, 'gemini'),
      '#!/bin/sh\nout=$PWD\necho "$GEMINI_CLI_HOME" > "$out/home"\n' +
        'cp "$GEMINI_CLI_HOME/.gemini/settings.json" "$out/user-settings.json"\n' +
        'cp "$GEMINI_CLI_SYSTEM_SETTINGS_PATH" "$out/system-settings.json"\n' +
        `cp "$GEMINI_CLI_HOME/.gemini/${CONTEXT_FILE}" "$out/instructions"\n` +
        'readlink "$GEMINI_CLI_HOME/.gemini/oauth_creds.json" > "$out/creds-link"\n' +
        '[ -e "$GEMINI_CLI_HOME/.gemini/google_accounts.json" ] && echo yes > "$out/accounts-link"\n' +
        'echo "${KOTHAR_GEMINI_SETTINGS-gone} $*" > "$out/args"\n',
    )
    chmodSync(join(bin, 'gemini'), 0o755)
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.GEMINI_CLI_HOME = home
    const ended = new Promise<EngineEvent>((resolve) =>
      gemini.start(localMachine, { cwd: project, instructions: 'Be kind.' }, (e) => e.type === 'session.ended' && resolve(e)),
    )
    expect(await ended).toEqual({ type: 'session.ended' })
    const read = (name: string) => readFileSync(join(project, name), 'utf8')
    expect(JSON.parse(read('user-settings.json'))).toEqual({ security: { auth: { selectedType: 'oauth-personal' } } })
    expect(JSON.parse(read('system-settings.json')).context.fileName).toBe(CONTEXT_FILE)
    expect(read('instructions')).toBe('Be kind.')
    expect(read('creds-link').trim()).toBe(join(home, '.gemini', 'oauth_creds.json'))
    expect(existsSync(join(project, 'accounts-link'))).toBe(false)
    expect(read('args').trim()).toMatch(/^gone --policy \S+kothar\.toml --acp$/)
    expect(existsSync(read('home').trim())).toBe(false)
  })

  it("signs a run in with an API-key account's key, over the user's own Google sign-in", async () => {
    root = mkdtempSync(join(tmpdir(), 'kothar-gemini-test-'))
    const bin = join(root, 'bin')
    const home = join(root, 'home')
    const project = join(root, 'project')
    for (const dir of [bin, join(home, '.gemini'), project]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(home, '.gemini', 'settings.json'), '{"security":{"auth":{"selectedType":"oauth-personal"}}}')
    // A stand-in for Gemini: records the key it was given and both settings files.
    writeFileSync(
      join(bin, 'gemini'),
      '#!/bin/sh\nout=$PWD\necho "$GEMINI_API_KEY" > "$out/key"\n' +
        'cp "$GEMINI_CLI_HOME/.gemini/settings.json" "$out/user-settings.json"\n' +
        'cp "$GEMINI_CLI_SYSTEM_SETTINGS_PATH" "$out/system-settings.json"\n',
    )
    chmodSync(join(bin, 'gemini'), 0o755)
    process.env.PATH = `${bin}:${process.env.PATH}`
    process.env.GEMINI_CLI_HOME = home
    const options = { cwd: project, instructions: '', apiKey: 'AIza-real-looking' }
    const ended = new Promise<EngineEvent>((resolve) =>
      gemini.start(localMachine, options, (e) => e.type === 'session.ended' && resolve(e)),
    )
    expect(await ended).toEqual({ type: 'session.ended' })
    const read = (name: string) => readFileSync(join(project, name), 'utf8')
    expect(read('key').trim()).toBe('AIza-real-looking')
    // The user's choice is still copied, but the system settings, which Gemini ranks above it, name the key.
    expect(JSON.parse(read('user-settings.json')).security.auth.selectedType).toBe('oauth-personal')
    expect(JSON.parse(read('system-settings.json')).security.auth.selectedType).toBe('gemini-api-key')
  })
})
