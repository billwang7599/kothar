import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localMachine } from '../machine.ts'
import { type EngineEvent, type SessionOptions } from '../shared.ts'
import {
  ANTIGRAVITY_ERRORS,
  ANTIGRAVITY_MODELS,
  antigravity,
  antigravitySettings,
  antigravityToolOf,
  createAntigravity,
} from './antigravity.ts'
import { errorKindOf } from './error-kind.ts'
import { fakeMachine } from './test-machine.ts'

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const line = (record: unknown) => JSON.stringify(record) + '\n'
const user = { env: {}, home: '/Users/me' }
const adapter = createAntigravity(user)

// What agy 1.5.21 answered to initialize and session/new (a real handshake, signed in with Google), trimmed.
const AUTH_METHODS = [
  { id: 'oauth-personal', name: 'Log in with Google', description: 'Log in with your Google account' },
  { id: 'oauth-business', name: 'Log in with Gemini Enterprise', description: 'Log in with your Gemini Enterprise account' },
  { id: 'gemini-api-key', name: 'Gemini API key', description: 'Use an API key with Gemini Developer API' },
  { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform', description: 'Use Gemini Enterprise Agent Platform (formerly Vertex AI) with Application Default Credentials' },
]
const initialized = (id = 1) =>
  line({
    jsonrpc: '2.0',
    result: {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true },
        _meta: { antigravity: { tier: true, systemPrompt: { append: true } } },
      },
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.21' },
      authMethods: AUTH_METHODS,
    },
    id,
  })
const INITIALIZED = initialized()
const MODES = [
  { id: 'default', name: 'Default', description: 'Ask before edits and commands, per your permission settings.' },
  { id: 'accept-edits', name: 'Accept edits', description: 'Approve file edits in the workspace without asking.' },
  { id: 'auto', name: 'Auto', description: 'Approve edits and safe commands; ask before irreversible actions.' },
  { id: 'plan', name: 'Plan', description: 'Plan carefully before executing a task.' },
]
const created = (id = 2) =>
  line({
    jsonrpc: '2.0',
    result: {
      sessionId: 'ses-1',
      models: {
        availableModels: ['high', 'xhigh', 'medium', 'low'].map((level) => ({ modelId: `gemini-4-hydrogen-${level}`, name: `Gemini 4 Hydrogen (${level})` })),
        currentModelId: 'gemini-4-hydrogen-high',
      },
      modes: { currentModeId: 'default', availableModes: MODES },
      configOptions: [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-hydrogen', options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
        {
          id: 'thought_level',
          name: 'Thinking Level',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
            { value: 'xhigh', name: 'Extra' },
          ],
        },
        { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: MODES.map(({ id, name }) => ({ value: id, name })) },
      ],
    },
    id,
  })
const CREATED = created()
// What session/new said before the user had signed in.
const AUTH_REQUIRED = (id = 2) => line({ jsonrpc: '2.0', error: { code: -32000, message: 'Authentication required' }, id })
const update = (update: unknown) => line({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses-1', update } })

// The one real prompt, recorded ("Run the shell command `echo hi` once, then reply with just: ok"): a command call,
// its permission request, its output, the reply, and the turn's tokens.
const CALL = {
  toolCallId: 'call_5632106895083875955',
  name: 'run_command',
  args: { CommandLine: 'echo hi', WaitMsBeforeAsync: 5000, toolSummary: 'Run echo hi' },
  kind: 'execute',
  title: 'echo hi',
  rawInput: { CommandLine: 'echo hi', WaitMsBeforeAsync: 5000, toolSummary: 'Run echo hi' },
}
const OUTPUT =
  'Created At: 2026-12-01T10:35:41-05:00\nCompleted At: 2026-12-01T10:35:41-05:00\nCommand exited with code 0.\n\nCommand output:\nhi\r\n'
const recordedTurn = (promptId: number) => [
  update({ sessionUpdate: 'usage_update', used: 0, size: 1048576 }),
  update({ sessionUpdate: 'session_info_update', title: 'Run Shell Command Echo Hi' }),
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Running the command.\n\n' } }),
  update({ sessionUpdate: 'tool_call', ...CALL, status: 'in_progress' }),
  update({ sessionUpdate: 'tool_call_update', ...CALL, status: 'pending' }),
  line({
    id: 'jetski-acp-front:2',
    jsonrpc: '2.0',
    method: 'session/request_permission',
    params: {
      sessionId: 'ses-1',
      toolCall: { sessionUpdate: 'tool_call', ...CALL, status: 'pending' },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ],
    },
  }),
  update({ sessionUpdate: 'tool_call_update', ...CALL, status: 'in_progress' }),
  update({
    sessionUpdate: 'tool_call_update',
    ...CALL,
    status: 'completed',
    rawOutput: { output: OUTPUT, exit_code: 0 },
    content: [{ type: 'content', content: { type: 'text', text: OUTPUT } }],
  }),
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } }),
  update({ sessionUpdate: 'usage_update', used: 10440, size: 1048576 }),
  line({
    jsonrpc: '2.0',
    result: {
      stopReason: 'end_turn',
      usage: { inputTokens: 12418, outputTokens: 282, cachedReadTokens: 8015, cachedWriteTokens: 0, thoughtTokens: 235, totalTokens: 20715 },
    },
    id: promptId,
  }),
]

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
  const newId = started.fake.sent().find((m) => m.method === 'session/new')?.id
  started.fake.stdout(created(newId))
  await tick()
  return started
}

async function prompted(extra: Partial<SessionOptions> = {}) {
  const started = await readySession(extra)
  started.session.prompt('Run echo hi')
  await tick()
  await tick()
  const prompt = started.fake.sent().find((m) => m.method === 'session/prompt')
  return { ...started, promptId: prompt.id as number }
}

const settingsOf = (env?: Record<string, string>) => JSON.parse(env?.KOTHAR_AGY_SETTINGS ?? '{}')

describe('Antigravity CLI adapter', () => {
  it("runs `agy acp` through a launch script, in the project folder, with Kothar's settings", () => {
    const { fake } = startSession()
    const [spawned] = fake.spawned
    expect(spawned).toMatchObject({ command: '/bin/sh', cwd: '/tmp/project' })
    expect(spawned?.args.slice(2)).toEqual(['agy'])
    expect(spawned?.args[1]).toContain('agy acp --gemini-dir "$dir" --disable-telemetry --process-per-session "$@"')
    expect(settingsOf(spawned?.env)).toEqual({
      agentMode: 'default',
      toolPermission: 'request-review',
      notifications: false,
      showTips: false,
      showFeedbackSurvey: false,
      permissions: { allow: [], ask: [], deny: [] },
    })
    // The Google sign-in is the keychain's: no key unless an API key account is active.
    expect(spawned?.env?.GEMINI_API_KEY).toBeUndefined()
  })

  it("puts Kothar's instructions at the end of agy's system prompt, not ahead of the prompt", async () => {
    const { fake } = await prompted()
    const created = fake.sent().find((m) => m.method === 'session/new')
    expect(created.params._meta).toEqual({ antigravity: { systemPrompt: { append: 'Be kind.' } } })
    expect(fake.sent().find((m) => m.method === 'session/prompt')?.params.prompt).toEqual([{ type: 'text', text: 'Run echo hi' }])
    expect(fake.sent().some((m) => m.method === 'authenticate')).toBe(false)
  })

  it('adds the extra folders to the workspace', () => {
    const { fake } = startSession({ extraDirs: ['/a', '/b'] })
    expect(fake.spawned[0]?.args.slice(2)).toEqual(['agy', '--add-dir', '/a', '--add-dir', '/b'])
  })

  it('denies edits on a read-only turn, and every built-in tool with the master switch off', () => {
    expect(settingsOf(startSession({ readOnly: true }).fake.spawned[0]?.env).permissions.deny).toEqual(['write_file(*)'])
    const deny = settingsOf(startSession({ noTools: true }).fake.spawned[0]?.env).permissions.deny
    expect(deny).toContain('command(*)')
    expect(deny).toContain('read_file(*)')
    expect(deny).not.toContain('mcp(*)')
    expect(antigravitySettings({ nothing: true }).permissions.deny).toContain('mcp(*)')
  })

  it("gives Kothar's MCP servers in session/new; Kothar's run freely, an extension's ask unless let", async () => {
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
    const { permissions } = settingsOf(fake.spawned[0]?.env)
    expect(permissions.allow).toEqual(['mcp(kothar/*)', 'mcp(notes/*)'])
    expect(permissions.ask).toEqual(['mcp(browser/*)'])
    // The token never goes in the arguments or the environment.
    expect(fake.spawned[0]?.args.join(' ')).not.toContain('tok')
    expect(fake.spawned[0]?.env?.KOTHAR_AGY_SETTINGS).not.toContain('tok')
  })

  it('signs a session in with the API key account, through ACP authenticate', async () => {
    const { fake } = startSession({ apiKey: 'AIza-key\n' })
    expect(fake.spawned[0]?.env?.GEMINI_API_KEY).toBe('AIza-key')
    expect(settingsOf(fake.spawned[0]?.env).modelProvider).toBe('gemini')
    fake.stdout(INITIALIZED)
    await tick()
    const auth = fake.sent().find((m) => m.method === 'authenticate')
    expect(auth.params).toEqual({ methodId: 'gemini-api-key' })
    expect(fake.sent().some((m) => m.method === 'session/new')).toBe(false)
    fake.stdout(line({ jsonrpc: '2.0', result: {}, id: auth.id }))
    await tick()
    expect(fake.sent().some((m) => m.method === 'session/new')).toBe(true)
  })

  it('lets agy refresh its sign-in in the keychain from the sandbox', () => {
    const sandbox = { writable: ['/work'], tmpDir: '/tmp/k' }
    const { fake } = startSession({ sandbox })
    expect(fake.spawned[0]?.sandbox?.writable).toEqual(['/work', '/Users/me/Library/Keychains/login.keychain-db*'])
  })

  it('picks the model and thinking level through config options', async () => {
    const { fake } = await readySession({ model: 'gemini-4-hydrogen', thinking: 'xhigh' })
    await tick()
    const sets = fake.sent().filter((m) => m.method === 'session/set_config_option')
    // The model is already the current one; only the level changes.
    expect(sets.map((m) => m.params)).toEqual([{ sessionId: 'ses-1', configId: 'thought_level', value: 'xhigh' }])
  })

  it('reads on past lines that are valid JSON but not ACP messages, and still finishes the turn', async () => {
    const clean = await prompted()
    const odd = await prompted()
    const turn = (promptId: number) => recordedTurn(promptId).filter((chunk) => !chunk.includes('request_permission'))
    for (const chunk of turn(clean.promptId)) clean.fake.stdout(chunk)
    const ODD = ['null\n', '[null]\n', update(null), line({ jsonrpc: '2.0', method: 'session/update' }), line({ jsonrpc: '2.0', id: 'x' })]
    for (const chunk of [...ODD, ...turn(odd.promptId)]) expect(() => odd.fake.stdout(chunk)).not.toThrow()
    await tick()
    expect(odd.events).toEqual(clean.events)
    expect(odd.events.at(-1)).toEqual({ type: 'turn.completed' })
  })

  it("plays back the recorded turn: the command, its permission request, its output, the reply and tokens", async () => {
    const { fake, events, session, promptId } = await prompted()
    for (const chunk of recordedTurn(promptId).slice(0, 6)) fake.stdout(chunk)
    await tick()
    const asked = events.find((e) => e.type === 'permission.requested')
    expect(asked).toEqual({
      type: 'permission.requested',
      requestId: 'acp-jetski-acp-front:2',
      toolId: CALL.toolCallId,
      name: 'run_command',
      kind: 'shell',
      summary: 'echo hi',
      command: 'echo hi',
      input: CALL.rawInput,
    })
    session.respond('acp-jetski-acp-front:2', true)
    expect(fake.sent().find((m) => m.id === 'jetski-acp-front:2')).toEqual({
      jsonrpc: '2.0',
      id: 'jetski-acp-front:2',
      result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    })
    for (const chunk of recordedTurn(promptId).slice(6)) fake.stdout(chunk)
    await tick()
    expect(events.filter((e) => e.type !== 'permission.requested')).toEqual([
      { type: 'turn.started' },
      { type: 'thinking.delta', text: 'Running the command.\n\n' },
      { type: 'tool.started', toolId: CALL.toolCallId, name: 'run_command', kind: 'shell', summary: 'echo hi', input: CALL.rawInput },
      { type: 'tool.completed', toolId: CALL.toolCallId, output: OUTPUT, isError: false },
      { type: 'text.delta', text: 'ok' },
      { type: 'text.completed', text: 'ok' },
      { type: 'turn.usage', usage: { inputTokens: 12418, outputTokens: 517, cacheReadTokens: 8015 } },
      { type: 'turn.completed' },
    ])
  })

  it('names and classes calls by their tool, with the file or command from the input', () => {
    const call = (name: string, rawInput: object, kind = 'other') => ({ id: 'c', name, rawInput, kind, locations: [] })
    expect(antigravityToolOf(call('view_file', { AbsolutePath: '/p/a.ts' }, 'read'))).toMatchObject({ kind: 'read', path: '/p/a.ts' })
    expect(antigravityToolOf(call('replace_file_content', { TargetFile: '/p/b.ts' }, 'edit'))).toMatchObject({ kind: 'edit', path: '/p/b.ts' })
    expect(antigravityToolOf(call('grep_search', { SearchPath: '/p' }))).toMatchObject({ kind: 'search', path: '/p' })
    expect(antigravityToolOf(call('mcp_kothar_zoom', { id: 1 }))).toMatchObject({ kind: 'mcp', name: 'mcp_kothar_zoom' })
    // A tool Kothar doesn't know falls back to its ACP kind.
    expect(antigravityToolOf(call('new_tool', {}, 'fetch'))).toMatchObject({ kind: 'fetch', name: 'new_tool' })
  })

  it('reports a used-up quota as a usage limit, ahead of the failed turn', async () => {
    const { fake, events, promptId } = await prompted()
    fake.stdout(line({ jsonrpc: '2.0', id: promptId, error: { code: -32603, message: 'You have exhausted your capacity on this model.' } }))
    await tick()
    expect(events.slice(-2).map((e) => e.type)).toEqual(['limit.reached', 'turn.completed'])
    expect(events.at(-1)).toMatchObject({ errorKind: 'rate_limit' })
  })

  it("reads Google's quota wording as a usage limit", () => {
    expect(errorKindOf('You exceeded your current quota', ANTIGRAVITY_ERRORS)).toBe('rate_limit')
    expect(errorKindOf('RESOURCE_EXHAUSTED', ANTIGRAVITY_ERRORS)).toBe('rate_limit')
    expect(errorKindOf("Your organization's prepaid balance is insufficient.", ANTIGRAVITY_ERRORS)).toBe('rate_limit')
    expect(errorKindOf('Something else broke', ANTIGRAVITY_ERRORS)).toBe('other')
  })
})

describe('Antigravity CLI detection and accounts', () => {
  const agy = { 'agy --version': { code: 0, stdout: '1.5.21\n', stderr: '' } }

  it('finds no engine when agy is missing', async () => {
    expect(await adapter.detect(fakeMachine().machine)).toEqual({ installed: false, signedIn: false })
  })

  it('lists the model and thinking levels a throwaway session offers', async () => {
    const fake = fakeMachine(agy)
    const detected = adapter.detect(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(CREATED)
    expect(await detected).toEqual({
      installed: true,
      signedIn: true,
      detail: 'agy 1.5.21',
      models: ['gemini-4-hydrogen'],
      defaultModel: 'gemini-4-hydrogen',
      thinking: ['low', 'medium', 'high', 'xhigh'],
    })
    expect(fake.state.killed).toBe(true)
  })

  it('asks for a sign-in or an API key before agy has one', async () => {
    const fake = fakeMachine(agy)
    const detected = adapter.detect(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(AUTH_REQUIRED())
    expect(await detected).toMatchObject({
      installed: true,
      signedIn: false,
      models: ANTIGRAVITY_MODELS,
      detail: 'Run agy in a terminal and sign in, or add an API key',
    })
  })

  it("names the Default account's sign-in when a session can start on it", async () => {
    const fake = fakeMachine(agy)
    const status = adapter.accounts!.status(fake.machine)
    await tick()
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(CREATED)
    expect(await status).toEqual({ signedIn: true, label: 'Google sign-in' })
  })

  it("takes API keys, and can't keep a second Google sign-in", () => {
    expect(adapter.accounts?.apiKeys).toBe(true)
    expect(adapter.accounts?.login).toBeUndefined()
  })
})

describe('Antigravity CLI one-shot replies', () => {
  it("replies with the model's text, with Kothar's system prompt appended and every tool denied", async () => {
    const fake = fakeMachine()
    const reply = adapter.complete!(fake.machine, { cwd: '/tmp', system: 'Summarise.', prompt: 'A long chat', model: 'gemini-4-hydrogen', timeoutMs: 5000 })
    fake.stdout(INITIALIZED)
    await tick()
    expect(fake.sent().find((m) => m.method === 'session/new').params._meta.antigravity.systemPrompt.append).toBe('Summarise.')
    expect(settingsOf(fake.spawned[0]?.env).permissions.deny).toContain('mcp(*)')
    fake.stdout(CREATED)
    await tick()
    await tick()
    const prompt = fake.sent().find((m) => m.method === 'session/prompt')
    expect(prompt.params.prompt).toEqual([{ type: 'text', text: 'A long chat' }])
    fake.stdout(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'A summary.' } }))
    fake.stdout(line({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } }))
    expect(await reply).toBe('A summary.')
    expect(fake.state.killed).toBe(true)
  })

  it("throws agy's error", async () => {
    const fake = fakeMachine()
    const reply = adapter.complete!(fake.machine, { cwd: '/tmp', system: 'S', prompt: 'P', model: 'm', timeoutMs: 5000 })
    fake.stdout(INITIALIZED)
    await tick()
    fake.stdout(AUTH_REQUIRED())
    await expect(reply).rejects.toThrow('Authentication required')
  })
})

describe('Antigravity CLI launch script', () => {
  let root = ''
  const saved = { PATH: process.env.PATH }
  afterEach(() => {
    process.env.PATH = saved.PATH
    rmSync(root, { recursive: true, force: true })
  })

  it("makes a --gemini-dir per run with Kothar's settings, and removes it", async () => {
    root = mkdtempSync(join(tmpdir(), 'kothar-agy-test-'))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    for (const dir of [bin, project]) mkdirSync(dir, { recursive: true })
    // A stand-in for agy: records its arguments, the folder it was given and the settings in it.
    writeFileSync(
      join(bin, 'agy'),
      '#!/bin/sh\nout=$PWD\necho "${KOTHAR_AGY_SETTINGS-gone} $AGY_CLI_DISABLE_AUTO_UPDATE $*" > "$out/args"\n' +
        'echo "$3" > "$out/dir"\ncp "$3/antigravity-cli/settings.json" "$out/settings.json"\n',
    )
    chmodSync(join(bin, 'agy'), 0o755)
    process.env.PATH = `${bin}:${process.env.PATH}`
    const ended = new Promise<EngineEvent>((resolve) =>
      antigravity.start(localMachine, { cwd: project, instructions: 'Be kind.', extraDirs: ['/x'] }, (e) => e.type === 'session.ended' && resolve(e)),
    )
    expect(await ended).toEqual({ type: 'session.ended' })
    const read = (name: string) => readFileSync(join(project, name), 'utf8')
    expect(JSON.parse(read('settings.json'))).toMatchObject({ agentMode: 'default' })
    expect(read('args').trim()).toMatch(/^gone true acp --gemini-dir \S+kothar-agy\.\w+ --disable-telemetry --process-per-session --add-dir \/x$/)
    expect(existsSync(read('dir').trim())).toBe(false)
  })
})
