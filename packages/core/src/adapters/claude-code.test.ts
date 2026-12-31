import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localMachine } from '../machine.ts'
import { type EngineEvent, type LoginEvent, type Machine, type SessionOptions } from '../shared.ts'
import { onStreamError } from '../stream-errors.ts'
import { claudeCode, createClaudeCode, MAX_IMAGE_BASE64_CHARS, MESSAGES_CACHE_TTL, planOf } from './claude-code.ts'
import { fakeMachine } from './test-machine.ts'
import { nameModels, openModels, type ModelSettings } from '../models.ts'

// Every claude Kothar starts marks its messages for the cache's five minutes (claude-code.ts MESSAGES_CACHE_TTL).
const CACHE_TTL = { CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL: MESSAGES_CACHE_TTL }

const fixture = (name: string) => readFileSync(new URL(`fixtures/claude-code/${name}.jsonl`, import.meta.url), 'utf8')
const DAY_MS = 24 * 60 * 60 * 1000

function startSession(instructions = '', extra: Partial<SessionOptions> = {}, adapter = claudeCode) {
  const fake = fakeMachine()
  const events: EngineEvent[] = []
  // The tool list each fixture's init carries is checked on its own (listed), not in every event list.
  const listed: string[][] = []
  const options = { cwd: '/tmp/project', instructions, ...extra }
  const session = adapter.start(fake.machine, options, (e) => (e.type === 'tools.listed' ? listed.push(e.names) : events.push(e)))
  return { fake, events, session, listed }
}

/** What ran claude itself; the user's settings.json is read too (claude-opt-outs.ts). */
const claudeRuns = (fake: ReturnType<typeof fakeMachine>) => fake.ran.filter((run) => run.command === 'claude')

const detected = {
  'claude --version': { code: 0, stdout: '2.1.319 (Claude Code)\n', stderr: '' },
  'claude auth status': { code: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}', stderr: '' },
}

// Claude Code 2.1.354's initialize reply, its models as it gave them (descriptions trimmed).
const row = (value: string, resolvedModel: string | undefined, extra: object = {}) => ({
  value,
  ...(resolvedModel && { resolvedModel }),
  displayName: value,
  description: '',
  supportsEffort: true,
  supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  ...extra,
})
const INIT_REPLY = {
  commands: [],
  models: [
    row('default', 'claude-opus-5-6'),
    row('opus', 'claude-opus-5-6'),
    row('fable', 'claude-fable-5-2'),
    row('sonnet', 'claude-sonnet-5-6'),
    row('haiku', 'claude-haiku-5-5'),
  ],
}

/**
 * Detects on a fake machine whose claude answers the models probe with `reply` (its initialize reply), or exits
 * without one ('exit'), or answers it with an error ('error').
 */
async function detectWith(reply: object | 'exit' | 'error' = INIT_REPLY, runs: Parameters<typeof fakeMachine>[0] = detected) {
  const fake = fakeMachine(runs)
  const status = claudeCode.detect(fake.machine)
  await vi.waitFor(() => expect(fake.spawned).toHaveLength(1))
  const request = fake.sent().find((m) => m.type === 'control_request')
  if (reply === 'exit') fake.exit(1, 'boom')
  else {
    const response = reply === 'error'
      ? { subtype: 'error', request_id: request.request_id, error: 'nope' }
      : { subtype: 'success', request_id: request.request_id, response: reply }
    fake.stdout(JSON.stringify({ type: 'control_response', response }) + '\n')
  }
  return { status: await status, fake }
}

describe('claudeCode adapter', () => {
  it('spawns claude with the clean flags in the project folder', () => {
    const { fake } = startSession()
    expect(fake.spawned).toEqual([
      {
        command: 'claude',
        cwd: '/tmp/project',
        env: CACHE_TTL,
        args: [
          '-p',
          '--input-format', 'stream-json',
          '--output-format', 'stream-json',
          '--verbose',
          '--include-partial-messages',
          '--permission-prompt-tool', 'stdio',
          '--no-session-persistence',
          '--setting-sources', '',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--settings', '{"autoMemoryEnabled":false,"attribution":false}',
          '--thinking-display', 'summarized',
          '--replay-user-messages',
          '--disallowedTools', 'Agent', 'Task',
        ],
      },
    ])
  })

  it('takes the edit tools away in a read-only turn; Bash still asks', () => {
    const args = startSession('', { readOnly: true }).fake.spawned[0]!.args
    const from = args.indexOf('--disallowedTools')
    expect(args.slice(from + 1, from + 7)).toEqual(['Agent', 'Task', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
  })

  it('turns off the tools Settings has off, and with every tool off keeps only ToolSearch next to the MCP tools', () => {
    const tools = { off: ['WebSearch', 'Agent', 'Task', 'CronCreate'], on: ['Bash'] }
    const args = startSession('', { tools }).fake.spawned[0]!.args
    expect(args.slice(args.indexOf('--disallowedTools') + 1)).toEqual(['WebSearch', 'Agent', 'Task', 'CronCreate'])
    expect(args).not.toContain('--tools')
    const kotharMcp = { url: 'http://127.0.0.1:4317/mcp', token: 't' }
    const none = startSession('', { noTools: true, tools: { off: [], on: [] }, kotharMcp }).fake.spawned[0]!.args
    expect(none.slice(none.indexOf('--tools'), none.indexOf('--tools') + 2)).toEqual(['--tools', 'ToolSearch'])
    expect(none).not.toContain('--disallowedTools')
    expect(none.slice(none.indexOf('--allowedTools') + 1)).toEqual(['mcp__kothar__*'])
    expect(none).toContain('--mcp-config')
  })

  it("adds a read-only turn's edit tools to the tools Settings has off, once each", () => {
    const args = startSession('', { readOnly: true, tools: { off: ['Edit', 'WebFetch'], on: [] } }).fake.spawned[0]!.args
    expect(args.slice(args.indexOf('--disallowedTools') + 1)).toEqual(['Edit', 'WebFetch', 'Write', 'MultiEdit', 'NotebookEdit'])
  })

  it('reports the built-in tools the session starts with, leaving out MCP tools', () => {
    const { fake, listed } = startSession()
    const init = { type: 'system', subtype: 'init', tools: ['Bash', 'Monitor', 'mcp__kothar__zoom', 'BrandNew'] }
    fake.stdout(JSON.stringify(init) + '\n')
    expect(listed).toEqual([['Bash', 'Monitor', 'BrandNew']])
  })

  it('knows the tools in the list Claude Code reports, each with a group', () => {
    const { fake, listed } = startSession()
    fake.stdout(fixture('text'))
    const known = new Set(claudeCode.tools!.map((tool) => tool.name))
    expect(listed[0]!.filter((name) => !known.has(name))).toEqual([])
  })

  it("connects Kothar's MCP server with the token in the env, and runs its tools without asking", () => {
    const fake = fakeMachine()
    const token = 'kothar-token-5678'
    const kotharMcp = { url: 'http://127.0.0.1:4317/mcp', token }
    claudeCode.start(fake.machine, { cwd: '/tmp/project', instructions: '', kotharMcp }, () => {})
    const args = fake.spawned[0]!.args
    expect(JSON.parse(args[args.indexOf('--mcp-config') + 1]!)).toEqual({
      mcpServers: {
        kothar: { type: 'http', url: kotharMcp.url, headers: { Authorization: 'Bearer ${KOTHAR_MCP_TOKEN}' }, timeout: DAY_MS },
      },
    })
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__kothar__*')
    expect(args.join(' ')).not.toContain(token)
    expect(fake.spawned[0]?.env).toEqual({ ...CACHE_TTL, KOTHAR_MCP_TOKEN: token, MCP_TOOL_TIMEOUT: String(DAY_MS) })
  })

  it("puts the token only in a config file in the session's own key folder, never in Claude Code's environment", () => {
    const dir = mkdtempSync(join(tmpdir(), 'kothar-claude-key-'))
    try {
      const fake = fakeMachine()
      const token = 'kothar-token-5678'
      const kotharMcp = { url: 'http://127.0.0.1:4317/mcp', token, dir }
      const mcpServers = [{ name: 'asks', command: 'asks-mcp' }]
      claudeCode.start(fake.machine, { cwd: '/tmp/project', instructions: '', kotharMcp, mcpServers }, () => {})
      const { args, env } = fake.spawned[0]!
      const file = args[args.indexOf('--mcp-config') + 1]!
      expect(file).toBe(join(dir, 'claude-mcp.json'))
      expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers).toEqual({
        kothar: { type: 'http', url: kotharMcp.url, headers: { Authorization: `Bearer ${token}` }, timeout: DAY_MS },
        asks: { type: 'stdio', command: 'asks-mcp', args: [], env: {}, timeout: DAY_MS },
      })
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(JSON.stringify(env)).not.toContain(token)
      expect(env).not.toHaveProperty('KOTHAR_MCP_TOKEN')
      expect(args.join(' ')).not.toContain(token)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("connects each extension's MCP server next to Kothar's, running without asking the tools of those that allow it", () => {
    const kotharMcp = { url: 'http://127.0.0.1:4317/mcp', token: 't' }
    const mcpServers = [
      { name: 'browser', command: '/bin/node', args: ['cli.js', '--headless'], env: { A: '1' }, allowTools: true },
      { name: 'asks', command: 'asks-mcp' },
    ]
    const args = startSession('', { kotharMcp, mcpServers, readFiles: ['/tmp/a.png'] }).fake.spawned[0]!.args
    expect(JSON.parse(args[args.indexOf('--mcp-config') + 1]!).mcpServers).toEqual({
      kothar: { type: 'http', url: kotharMcp.url, headers: { Authorization: 'Bearer ${KOTHAR_MCP_TOKEN}' }, timeout: DAY_MS },
      browser: { type: 'stdio', command: '/bin/node', args: ['cli.js', '--headless'], env: { A: '1' }, timeout: DAY_MS },
      asks: { type: 'stdio', command: 'asks-mcp', args: [], env: {}, timeout: DAY_MS },
    })
    expect(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--allowedTools') + 4)).toEqual([
      'mcp__kothar__*',
      'mcp__browser__*',
      'Read(//tmp/a.png)',
    ])
    const alone = startSession('', { mcpServers: mcpServers.slice(1) }).fake.spawned[0]!.args
    expect(Object.keys(JSON.parse(alone[alone.indexOf('--mcp-config') + 1]!).mcpServers)).toEqual(['asks'])
    expect(alone).not.toContain('--allowedTools')
  })

  // Claude Code cuts an HTTP MCP request off after 60 s by default, so deep_research and tools that wait on the user
  // came back as "The operation timed out." while the work went on.
  it('lets MCP tool calls run for a day, not the 60 s default, and leaves sessions without MCP servers alone', () => {
    const kotharMcp = { url: 'http://127.0.0.1:4317/mcp', token: 't' }
    const spawned = startSession('', { kotharMcp, mcpServers: [{ name: 'asks', command: 'asks-mcp' }] }).fake.spawned[0]!
    const { mcpServers } = JSON.parse(spawned.args[spawned.args.indexOf('--mcp-config') + 1]!)
    for (const server of Object.values<{ timeout: number }>(mcpServers)) expect(server.timeout).toBe(DAY_MS)
    expect(spawned.env?.MCP_TOOL_TIMEOUT).toBe(String(DAY_MS))
    const plain = startSession('', {}).fake.spawned[0]!
    expect(plain.args).not.toContain('--mcp-config')
    expect(plain.env?.MCP_TOOL_TIMEOUT).toBeUndefined()
  })

  it('passes the model and effort only when set', async () => {
    const { models = [], thinking = [] } = (await detectWith()).status
    const model = models.at(-1)!
    const { fake } = startSession('', { model, thinking: thinking[0] })
    const args = fake.spawned[0]?.args ?? []
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', model])
    expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', thinking[0]])
    expect(startSession().fake.spawned[0]?.args).not.toContain('--model')
    expect(startSession().fake.spawned[0]?.args).not.toContain('--effort')
  })

  it("never offers off, which Claude Code's --effort has no value for", async () => {
    const { thinking = [] } = (await detectWith()).status
    expect(thinking).not.toContain('off')
  })

  it('reports the effort levels each model takes where they differ from the full list', async () => {
    const { models = [], thinking = [], modelThinking = {} } = (await detectWith()).status
    expect(thinking).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(modelThinking['claude-haiku-4-5']).toEqual([])
    expect(modelThinking['claude-opus-4-6']).toEqual(['low', 'medium', 'high', 'max'])
    expect(modelThinking['claude-opus-5-5']).toBeUndefined()
    expect(Object.keys(modelThinking).every((id) => models.includes(id))).toBe(true)
  })

  it('gives Claude Code the other folders with --add-dir', () => {
    const args = startSession('', { extraDirs: ['/tmp/a', '/tmp/b'] }).fake.spawned[0]!.args
    expect(args.filter((_, i) => args[i - 1] === '--add-dir')).toEqual(['/tmp/a', '/tmp/b'])
    expect(startSession().fake.spawned[0]?.args).not.toContain('--add-dir')
  })

  it('lets Claude Code read the files it is given without asking, next to the Kothar tools', () => {
    const readFiles = ['/tmp/a b/shot [1], (2).png', '/tmp/doc.pdf']
    const rules = ['Read(//tmp/a b/shot \\[1\\], (2).png)', 'Read(//tmp/doc.pdf)']
    const allowed = (args: string[]) => args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--allowedTools') + 4)
    const args = startSession('Be brief.', { readFiles }).fake.spawned[0]!.args
    expect(allowed(args)).toEqual([...rules, '--append-system-prompt'])
    const kotharMcp = { url: 'http://127.0.0.1:4317/mcp', token: 't' }
    const both = startSession('', { readFiles, kotharMcp }).fake.spawned[0]!.args
    expect(allowed(both)).toEqual(['mcp__kothar__*', ...rules])
    expect(both.filter((arg) => arg === '--allowedTools')).toHaveLength(1)
    expect(startSession('', { readFiles: [] }).fake.spawned[0]?.args).not.toContain('--allowedTools')
  })

  it('appends instructions to the system prompt when given', () => {
    const { fake } = startSession('Be brief.')
    expect(fake.spawned[0]?.args.slice(-2)).toEqual(['--append-system-prompt', 'Be brief.'])
  })

  it('writes the prompt as a user message and streams text', () => {
    const { fake, events, session } = startSession()
    session.prompt('Reply with exactly: Hello there')
    expect(fake.sent()).toEqual([
      { type: 'user', message: { role: 'user', content: 'Reply with exactly: Hello there' } },
    ])
    fake.stdout(fixture('text'))
    expect(events).toEqual([
      { type: 'turn.started' },
      { type: 'text.delta', text: 'Hello there' },
      { type: 'text.completed', text: 'Hello there' },
      { type: 'turn.completed' },
    ])
  })

  it('sends images as base64 image blocks after the text, and says it takes image input', () => {
    const { fake, session } = startSession()
    session.prompt('What is this?', [{ mimeType: 'image/png', base64: 'aGk=' }])
    expect(fake.sent()).toEqual([
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'What is this?' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } },
          ],
        },
      },
    ])
    expect(claudeCode.imageInput).toBe(true)
  })

  it('leaves out images over the API limit, which the prompt already names by path', () => {
    const { fake, session } = startSession()
    const fits = 'a'.repeat(MAX_IMAGE_BASE64_CHARS)
    session.prompt('Look', [
      { mimeType: 'image/png', base64: fits },
      { mimeType: 'image/jpeg', base64: `${fits}a` },
    ])
    expect(fake.sent()).toEqual([
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'Look' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: fits } },
          ],
        },
      },
    ])
  })

  it("streams thinking text but not a subagent's", () => {
    const { fake, events } = startSession()
    const thinking = (text: string, parent: string | null = null) =>
      JSON.stringify({
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } },
        parent_tool_use_id: parent,
      }) + '\n'
    fake.stdout(thinking('Let me ') + thinking('check.') + thinking('inner', 'toolu_1'))
    expect(events).toEqual([
      { type: 'thinking.delta', text: 'Let me ' },
      { type: 'thinking.delta', text: 'check.' },
    ])
  })

  it('streams the thinking summary Claude Code sends with summarized display', () => {
    const { fake, events, session } = startSession()
    session.prompt('Think briefly, then answer: is 391 prime? One word.')
    fake.stdout(fixture('thinking-summarized'))
    const thinking = events.flatMap((e) => (e.type === 'thinking.delta' ? [e.text] : [])).join('')
    expect(thinking).toBe("I'm checking the factorization: 17 times 23 does come to 391, so that holds.\n\n")
    expect(events.at(-2)).toEqual({ type: 'text.completed', text: 'No.' })
  })

  it('shows nothing for thinking that arrives as a signature only', () => {
    const { fake, events, session } = startSession()
    session.prompt('Think hard: is 91 prime? Answer in one short sentence.')
    fake.stdout(fixture('thinking-redacted'))
    expect(events.map((e) => e.type)).not.toContain('thinking.delta')
    expect(events.at(-2)).toEqual({ type: 'text.completed', text: "No, 91 isn't prime, because 91 = 7 × 13." })
  })

  it('asks permission for a tool call and passes the input back on allow', () => {
    const { fake, events, session } = startSession()
    session.prompt('Run the shell command: echo hi > a.txt. Then say done.')
    fake.stdout(fixture('tool-allowed'))
    const input = { command: 'echo hi > a.txt', description: 'Write "hi" into a.txt' }
    const toolId = 'toolu_011eNwvXLH1mQVZbDCmJvRyH'
    const requestId = 'de66ecb3-0e29-4144-ade3-d72a3112773f'
    expect(events).toEqual([
      { type: 'turn.started' },
      { type: 'tool.started', toolId, name: 'Bash', kind: 'shell', summary: 'echo hi > a.txt', input },
      {
        type: 'permission.requested',
        requestId,
        toolId,
        name: 'Bash',
        kind: 'shell',
        summary: 'echo hi > a.txt',
        command: input.command,
        input,
      },
      { type: 'tool.completed', toolId, output: '(Bash completed with no output)', isError: false },
      { type: 'text.delta', text: 'Done' },
      { type: 'text.delta', text: '.' },
      { type: 'text.completed', text: 'Done.' },
      { type: 'turn.completed' },
    ])
    session.respond(requestId, true)
    expect(fake.sent().at(-1)).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response: { behavior: 'allow', updatedInput: input } },
    })
  })

  it("treats Monitor as a shell command, passing on its command so it's answered like Bash", () => {
    const { fake, events } = startSession()
    fake.stdout(fixture('monitor'))
    const command = 'while ! gh pr checks 382 --watch; do sleep 30; done'
    const input = { description: 'CI on PR #382', timeout_ms: 1800000, command }
    const toolId = 'toolu_01MonitorFixture0000000001'
    expect(events.slice(0, 2)).toEqual([
      { type: 'tool.started', toolId, name: 'Monitor', kind: 'shell', summary: command, input },
      {
        type: 'permission.requested',
        requestId: '3b1f0c55-6d0e-4f7c-9a51-2f5c0e7d9a10',
        toolId,
        name: 'Monitor',
        kind: 'shell',
        summary: command,
        command,
        input,
      },
    ])
  })

  it('sends the exact deny response', () => {
    const { fake, events, session } = startSession()
    session.prompt('Run the shell command: echo hi > b.txt. Then say done.')
    fake.stdout(fixture('tool-denied'))
    const requestId = '90671749-5320-4008-a994-bd916c58b9ee'
    session.respond(requestId, false)
    expect(fake.sent().length).toBe(2)
    expect(JSON.stringify(fake.sent()[1])).toBe(
      `{"type":"control_response","response":{"subtype":"success","request_id":"${requestId}",` +
        `"response":{"behavior":"deny","message":"The user denied this tool call."}}}`,
    )
    expect(events).toContainEqual({
      type: 'tool.completed',
      toolId: 'toolu_01BVnYUbWcQQhcTNKFWDHfa8',
      output: 'The user denied this tool call.',
      isError: true,
    })
    expect(events.at(-1)).toEqual({ type: 'turn.completed' })
  })

  it('asks the user its questions instead of asking permission, and sends the answers back', () => {
    const { fake, events, session } = startSession()
    session.prompt('Ask me how to format the output and which sections to include.')
    fake.stdout(fixture('question'))
    const requestId = 'ba7cc265-dc80-434a-81c3-62b4c86dd2e1'
    const toolId = 'toolu_01BqhmLWj3AJEKttR9LsogLH'
    const format = 'How should I format the output?'
    const sections = 'Which sections should I include?'
    const questions = [
      {
        header: 'Format',
        question: format,
        options: [
          { label: 'Summary', description: 'A brief, condensed output' },
          { label: 'Detailed', description: 'A fuller, more thorough output' },
        ],
        multiSelect: false,
      },
      {
        header: 'Sections',
        question: sections,
        options: [
          { label: 'Introduction', description: 'Opening section that sets up the content' },
          { label: 'Body', description: 'Main content section' },
          { label: 'Conclusion', description: 'Closing section that wraps up the content' },
        ],
        multiSelect: true,
      },
    ]
    expect(events.map((e) => e.type)).not.toContain('permission.requested')
    expect(events).toContainEqual({ type: 'question.asked', requestId, toolId, questions })
    expect(events.at(-3)).toEqual({ type: 'text.completed', text: 'Format: Detailed\nSections: Introduction, Body' })
    // The result's usage since the last result, for its one model.
    expect(events.at(-2)).toEqual({
      type: 'turn.usage',
      usage: { model: 'claude-haiku-5-5', inputTokens: 4, outputTokens: 272, cacheReadTokens: 43485, cacheWriteTokens: 2455, costUsd: 0.0010622499999999998 },
    })

    session.answer!(requestId, { [format]: ['Detailed'], [sections]: ['Introduction', 'Body'] })
    const input = JSON.parse(fixture('question').split('\n').find((l) => l.includes('control_request'))!).request.input
    expect(fake.sent().at(-1)).toEqual({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: {
          behavior: 'allow',
          updatedInput: { questions: input.questions, answers: { [format]: 'Detailed', [sections]: 'Introduction, Body' } },
        },
      },
    })
    session.answer!(requestId, { [format]: ['Summary'] })
    expect(fake.sent()).toHaveLength(2)
  })

  it('tells Claude Code the user declined to answer when they skip', () => {
    const { fake, session } = startSession()
    fake.stdout(fixture('question'))
    session.answer!('ba7cc265-dc80-434a-81c3-62b4c86dd2e1')
    const response = fake.sent().at(-1).response.response
    expect(response).toEqual({ behavior: 'deny', message: expect.stringContaining('declined to answer') })
  })

  it('passes on only the fields every engine shares, sending typed text as it was typed', () => {
    const { fake, events, session } = startSession()
    const question = { question: 'Color?', header: 'Color', options: [{ label: 'Red', preview: '<b>' }] }
    const request = { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [question] } }
    fake.stdout(JSON.stringify({ type: 'control_request', request_id: 'q1', request }) + '\n')
    expect(events).toEqual([
      {
        type: 'question.asked',
        requestId: 'q1',
        questions: [{ header: 'Color', question: 'Color?', options: [{ label: 'Red', description: '' }], multiSelect: false }],
      },
    ])
    session.answer!('q1', { 'Color?': ['Purple with green stripes'] })
    expect(fake.sent().at(-1).response.response.updatedInput.answers).toEqual({ 'Color?': 'Purple with green stripes' })
  })

  it('reports an API error once, as the error and not as reply text, and a nonzero exit with the stderr tail', () => {
    const { fake, events, session } = startSession()
    session.prompt('hi')
    fake.stdout(fixture('error-result'))
    fake.exit(1, 'starting\n[claude-code:unrecognized_model] {"model":"claude-nonexistent-9"}\n')
    const message =
      "There's an issue with the selected model (claude-nonexistent-9). It may not exist or you may not have access " +
      'to it. Run --model to pick a different model.'
    expect(events).toEqual([
      { type: 'turn.started' },
      { type: 'turn.completed', error: message, errorKind: 'other' },
      {
        type: 'session.ended',
        error: 'starting\n[claude-code:unrecognized_model] {"model":"claude-nonexistent-9"}',
        errorKind: 'other',
      },
    ])
  })

  describe('usage limits', () => {
    const rateLimit = (info: Record<string, unknown>) =>
      JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info }) + '\n'
    const result = (text: string) =>
      JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: text }) + '\n'

    it('reports a rejected rate limit once a turn, named and with its reset, and ignores the rest', () => {
      const { fake, events, session } = startSession()
      session.prompt('hi')
      fake.stdout(rateLimit({ status: 'allowed_warning', resetsAt: 1_900_000_000, rateLimitType: 'five_hour' }))
      fake.stdout(rateLimit({ status: 'rejected', rateLimitType: 'seven_day', isUsingOverage: true }))
      fake.stdout(rateLimit({ status: 'rejected', resetsAt: 1_900_000_000, rateLimitType: 'five_hour' }))
      fake.stdout(result("You've hit your 5-hour limit · resets 3pm"))
      const limit = {
        type: 'limit.reached',
        message: "The account's 5-hour usage limit is reached",
        resetsAt: '2030-03-17T17:46:40.000Z',
      }
      const ended = { type: 'turn.completed', error: "You've hit your 5-hour limit · resets 3pm", errorKind: 'rate_limit' }
      expect(events.slice(1).filter((e) => e.type !== 'usage.updated')).toEqual([limit, ended])

      session.prompt('again')
      fake.stdout(rateLimit({ status: 'rejected' }))
      expect(events.at(-1)).toEqual({ type: 'limit.reached', message: "The account's usage limit is reached" })
    })

    it('reports every rate-limit window it hears of as usage, with its status and reset, and no percentage', () => {
      const { fake, events, session } = startSession()
      session.prompt('hi')
      fake.stdout(fixture('rate-limits'))
      const usage = events.filter((e) => e.type === 'usage.updated')
      expect(usage).toEqual([
        { type: 'usage.updated', windows: [{ kind: 'short', status: 'ok', resetsAt: '2026-11-10T10:00:00.000Z' }] },
        { type: 'usage.updated', windows: [{ kind: 'weekly', status: 'warning', resetsAt: '2026-11-14T23:46:40.000Z' }] },
        { type: 'usage.updated', windows: [{ kind: 'short', status: 'reached', resetsAt: '2026-11-10T10:00:00.000Z' }] },
      ])
      // The limit itself is still reported once, as before.
      expect(events.filter((e) => e.type === 'limit.reached')).toHaveLength(1)
    })

    const usageOf = (...infos: Record<string, unknown>[]) => {
      const { fake, events, session } = startSession()
      session.prompt('hi')
      for (const info of infos) fake.stdout(rateLimit(info))
      return events.flatMap((e) => (e.type === 'usage.updated' ? [e.windows] : []))
    }

    it('reads how much of every window is used, as 2.1.354 reports them, while the turn runs', () => {
      const { fake, events, session } = startSession()
      session.prompt('hi')
      fake.stdout(fixture('rate-limits-percent'))
      expect(events).toEqual([
        { type: 'turn.started' },
        {
          type: 'usage.updated',
          windows: [
            { kind: 'short', usedFraction: 0.04, status: 'ok', resetsAt: '2026-12-26T21:20:00.000Z' },
            { kind: 'weekly', usedFraction: 0.92, status: 'warning', resetsAt: '2026-12-30T06:00:00.000Z' },
          ],
        },
      ])
    })

    it('reads the percentage on the event itself when it lists no windows, and ignores one that is no number', () => {
      expect(usageOf({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.81 })).toEqual([[{ kind: 'weekly', usedFraction: 0.81, status: 'warning' }]])
      expect(usageOf({ status: 'allowed', rateLimitType: 'five_hour', utilization: null, unifiedWindows: null })).toEqual([[{ kind: 'short', status: 'ok' }]])
    })

    it('takes use past the cap as all used, a model’s own weekly limit, and leaves out windows that say nothing or it doesn’t know', () => {
      const unifiedWindows = {
        five_hour: { utilization: 1.07, status: 'rejected' },
        seven_day: {},
        seven_day_overage_included: { utilization: 0.5 },
        something_new: { utilization: 0.4 },
        constructor: { utilization: 0.4 },
      }
      expect(usageOf({ status: 'allowed', rateLimitType: 'overage', unifiedWindows })).toEqual([
        [
          { kind: 'short', usedFraction: 1, status: 'reached' },
          { kind: 'weeklyModel', usedFraction: 0.5 },
        ],
      ])
    })

    it('counts a refused limit as reached even where its window reads as close', () => {
      const unifiedWindows = { five_hour: { utilization: 0.99, status: 'allowed_warning' } }
      expect(usageOf({ status: 'rejected', rateLimitType: 'five_hour', unifiedWindows })).toEqual([[{ kind: 'short', usedFraction: 0.99, status: 'reached' }]])
    })

    it('reads a limit from the error result alone, with the reset older versions add after a bar', () => {
      const { fake, events, session } = startSession()
      session.prompt('hi')
      fake.stdout(result('Claude AI usage limit reached|1900000000'))
      expect(events.slice(1, 2)).toEqual([
        { type: 'limit.reached', message: 'Claude AI usage limit reached', resetsAt: '2030-03-17T17:46:40.000Z' },
      ])
      session.prompt('hi')
      fake.stdout(result('API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}'))
      expect(events.at(-2)).toMatchObject({ type: 'limit.reached' })
      session.prompt('hi')
      fake.stdout(result('Something else broke'))
      expect(events.at(-2)).toEqual({ type: 'turn.started' })
    })
  })

  it('ends the session cleanly on exit 0', () => {
    const { fake, events } = startSession()
    fake.exit(0)
    expect(events).toEqual([{ type: 'session.ended' }])
  })

  it('names the exit code when stderr is empty', () => {
    const { fake, events } = startSession()
    fake.exit(1)
    expect(events).toEqual([{ type: 'session.ended', error: 'Claude Code stopped unexpectedly (exit code 1).', errorKind: 'other' }])
  })

  it('says in plain words when something outside Kothar killed it mid-reply, never "code null"', () => {
    for (const code of [null, 137, 143]) {
      const { fake, events } = startSession()
      fake.exit(code)
      expect(events).toEqual([
        {
          type: 'session.ended',
          error: 'Claude Code stopped before it finished: something outside Kothar ended it, such as macOS running low on memory.',
          errorKind: 'other',
        },
      ])
    }
  })

  it('sends an interrupt and reports the turn as interrupted', () => {
    const { fake, events, session } = startSession()
    session.prompt('Count from 1 to 200, one number per line.')
    session.interrupt()
    expect(fake.sent()[1]).toMatchObject({ type: 'control_request', request: { subtype: 'interrupt' } })
    fake.stdout(fixture('interrupted'))
    expect(events.at(-1)).toEqual({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })
  })

  it('writes a steered message with a uuid and reports where the turn took it in', () => {
    const { fake, events, session } = startSession()
    session.prompt('Fix it')
    session.steer!('s1', 'Use y instead', [{ mimeType: 'image/png', base64: 'aGk=' }])
    session.steer!('s2', 'And z')
    const [, first, second] = fake.sent()
    expect(first).toMatchObject({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Use y instead' }, { type: 'image' }] },
    })
    expect(first.uuid).toMatch(/^[0-9a-f-]{36}$/)
    const line = (msg: object) => fake.stdout(JSON.stringify(msg) + '\n')
    line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } })
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a' }] } })
    line({ type: 'command_lifecycle', command_uuid: first.uuid, state: 'queued' })
    line({ type: 'command_lifecycle', command_uuid: first.uuid, state: 'started' })
    // The replay of a message already landed, and of one Kothar never steered, change nothing.
    line({ type: 'user', isReplay: true, uuid: first.uuid, message: { role: 'user', content: 'Use y instead' } })
    line({ type: 'user', isReplay: true, uuid: 'not-ours', message: { role: 'user', content: 'Fix it' } })
    line({ type: 'user', isReplay: true, uuid: second.uuid, message: { role: 'user', content: 'And z' } })
    expect(events.slice(1)).toEqual([
      expect.objectContaining({ type: 'tool.started', toolId: 't1' }),
      { type: 'tool.completed', toolId: 't1', output: 'a', isError: false },
      { type: 'steer.landed', id: 's1' },
      { type: 'steer.landed', id: 's2' },
    ])
  })

  it("hands back a steer the turn didn't take in, withdrawing it so Claude Code starts no turn for it", () => {
    const { fake, events, session } = startSession()
    session.prompt('Say hi')
    session.steer!('s1', 'Also bye')
    const uuid = fake.sent()[1].uuid
    fake.stdout(fixture('text'))
    expect(events.slice(-2)).toEqual([{ type: 'steer.returned', id: 's1' }, { type: 'turn.completed' }])
    expect(fake.sent().at(-1)).toMatchObject({
      type: 'control_request',
      request: { subtype: 'cancel_async_message', message_uuid: uuid },
    })
  })

  const cancelAnswer = (request_id: string, cancelled: boolean) =>
    JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: { cancelled } } }) + '\n'

  it('takes back a waiting steer by cancelling it, once Claude Code says it withdrew it', () => {
    const { fake, events, session } = startSession()
    session.prompt('Fix it')
    session.steer!('s1', 'Use y instead')
    const uuid = fake.sent()[1].uuid
    session.unsteer!('s1')
    // Asked again before the answer: one request is enough.
    session.unsteer!('s1')
    expect(fake.sent()).toHaveLength(3)
    const cancel = fake.sent()[2]
    expect(cancel).toMatchObject({ request: { subtype: 'cancel_async_message', message_uuid: uuid } })
    expect(events.some((e) => e.type === 'steer.returned')).toBe(false)
    fake.stdout(cancelAnswer(cancel.request_id, true))
    expect(events.at(-1)).toEqual({ type: 'steer.returned', id: 's1' })
    // The same message steered again, edited, is one of its own to Claude Code.
    session.steer!('s1', 'Use z instead')
    expect(fake.sent()[3].uuid).not.toBe(uuid)
    fake.stdout(JSON.stringify({ type: 'command_lifecycle', command_uuid: fake.sent()[3].uuid, state: 'started' }) + '\n')
    expect(events.at(-1)).toEqual({ type: 'steer.landed', id: 's1' })
  })

  it('a steer Claude Code took in before the cancel reached it is never returned, only landed', () => {
    const { fake, events, session } = startSession()
    session.prompt('Fix it')
    session.steer!('s1', 'Use y instead')
    const uuid = fake.sent()[1].uuid
    session.unsteer!('s1')
    fake.stdout(cancelAnswer(fake.sent()[2].request_id, false))
    expect(events.at(-1)).toEqual({ type: 'turn.started' })
    fake.stdout(JSON.stringify({ type: 'command_lifecycle', command_uuid: uuid, state: 'started' }) + '\n')
    expect(events.at(-1)).toEqual({ type: 'steer.landed', id: 's1' })
    expect(events.some((e) => e.type === 'steer.returned')).toBe(false)
  })

  it('a cancel the turn ends before answering returns the steer once, and one steered as it ends comes straight back', () => {
    const { fake, events, session } = startSession()
    const push = events.push.bind(events)
    events.push = (event) => {
      const length = push(event)
      if (event.type === 'steer.returned' && event.id === 's1') session.steer!('s2', 'Too late')
      return length
    }
    session.prompt('Fix it')
    session.steer!('s1', 'Use y instead')
    session.unsteer!('s1')
    const { request_id } = fake.sent()[2]
    fake.stdout(fixture('text'))
    fake.stdout(cancelAnswer(request_id, true))
    expect(events.filter((e) => e.type === 'steer.returned')).toEqual([{ type: 'steer.returned', id: 's1' }, { type: 'steer.returned', id: 's2' }])
    expect(fake.sent().filter((m) => m.type === 'user')).toHaveLength(2)
  })

  it('says its sessions can steer', () => {
    expect(claudeCode.steering).toBe(true)
    expect(startSession().session.steer).toBeTypeOf('function')
  })

  it('joins a line split across chunks', () => {
    const { fake, events } = startSession()
    const text = fixture('text')
    for (let i = 0; i < text.length; i += 7) fake.stdout(text.slice(i, i + 7))
    expect(events.map((e) => e.type)).toEqual(['text.delta', 'text.completed', 'turn.completed'])
  })

  it('keeps U+2028 and U+2029 inside a JSON string', () => {
    const { fake, events } = startSession()
    const text = 'one\u2028two\u2029three'
    const line = JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      parent_tool_use_id: null,
    })
    expect(line).toContain('\u2028')
    fake.stdout(line + '\n')
    expect(events).toEqual([{ type: 'text.delta', text }])
  })

  it('maps tool names to kinds', () => {
    const { fake, events } = startSession()
    const names = ['Bash', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'mcp__x__y', 'Task']
    const content = names.map((name, i) => ({ type: 'tool_use', id: `t${i}`, name, input: {} }))
    fake.stdout(JSON.stringify({ type: 'assistant', message: { content }, parent_tool_use_id: null }) + '\n')
    expect(events.map((e) => e.type === 'tool.started' && e.kind)).toEqual([
      'shell', 'edit', 'edit', 'edit', 'read', 'search', 'search', 'fetch', 'fetch', 'mcp', 'other',
    ])
  })

  it('summarizes tool inputs in one line', () => {
    const { fake, events } = startSession()
    const tools: [string, unknown][] = [
      ['Bash', { command: 'ls\n  -la', description: 'List' }],
      ['Edit', { file_path: '/a.ts', old_string: 'x', new_string: 'y' }],
      ['NotebookEdit', { notebook_path: '/n.ipynb' }],
      ['Read', { file_path: '/b.ts' }],
      ['Grep', { pattern: 'foo', path: '/src' }],
      ['WebFetch', { url: 'https://x.dev', prompt: 'p' }],
      ['WebSearch', { query: 'kothar' }],
      ['mcp__x__y', { a: 1, b: 'two  words\nmore' }],
      ['Bash', {}],
    ]
    const content = tools.map(([name, input], i) => ({ type: 'tool_use', id: `t${i}`, name, input }))
    fake.stdout(JSON.stringify({ type: 'assistant', message: { content }, parent_tool_use_id: null }) + '\n')
    expect(events.map((e) => e.type === 'tool.started' && e.summary)).toEqual([
      'ls -la',
      '/a.ts',
      '/n.ipynb',
      '/b.ts',
      'foo',
      'https://x.dev',
      'kothar',
      '{"a":1,"b":"two words\\nmore"}',
      '{}',
    ])
  })

  it('summarizes a permission request, with the path an edit writes and the command a shell runs', () => {
    const { fake, events } = startSession()
    const request = { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/c.ts', content: 'x' } }
    const notebook = { subtype: 'can_use_tool', tool_name: 'NotebookEdit', input: { notebook_path: '/n.ipynb' } }
    const shell = { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls /c.ts' } }
    for (const [id, req] of [['r1', request], ['r2', notebook], ['r3', shell]] as const) {
      fake.stdout(JSON.stringify({ type: 'control_request', request_id: id, request: req }) + '\n')
    }
    expect(events).toEqual([
      { type: 'permission.requested', requestId: 'r1', name: 'Write', kind: 'edit', summary: '/c.ts', path: '/c.ts', input: request.input },
      {
        type: 'permission.requested',
        requestId: 'r2',
        name: 'NotebookEdit',
        kind: 'edit',
        summary: '/n.ipynb',
        path: '/n.ipynb',
        input: notebook.input,
      },
      {
        type: 'permission.requested',
        requestId: 'r3',
        name: 'Bash',
        kind: 'shell',
        summary: 'ls /c.ts',
        command: 'ls /c.ts',
        input: shell.input,
      },
    ])
  })

  it('gives a read its file and a search its folder joined with its file filter', () => {
    const { fake, events } = startSession()
    const requests = [
      { tool_name: 'Read', input: { file_path: '/a/b.ts' } },
      { tool_name: 'Grep', input: { pattern: 'x', path: '/a', glob: '.env*' } },
      { tool_name: 'Grep', input: { pattern: 'x' } },
      { tool_name: 'Glob', input: { pattern: '**/*.ts', path: '/a' } },
    ]
    for (const [i, request] of requests.entries()) {
      const message = { type: 'control_request', request_id: `r${i}`, request: { subtype: 'can_use_tool', ...request } }
      fake.stdout(JSON.stringify(message) + '\n')
    }
    expect(events.map((e) => (e.type === 'permission.requested' ? [e.kind, e.path] : []))).toEqual([
      ['read', '/a/b.ts'],
      ['search', '/a/.env*'],
      ['search', undefined],
      ['search', '/a'],
    ])
  })

  it("tells Claude Code why a call was denied when given a reason", () => {
    const { fake, session } = startSession()
    const request = { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: '/c.ts', content: 'x' } }
    fake.stdout(JSON.stringify({ type: 'control_request', request_id: 'r1', request }) + '\n')
    session.respond('r1', false, 'Edit only inside /work.')
    expect(fake.sent().at(-1)).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'r1', response: { behavior: 'deny', message: 'Edit only inside /work.' } },
    })
  })

  it('closes stdin and kills the process', () => {
    const { fake, events, session } = startSession()
    session.close()
    expect(fake.state).toEqual({ stdinClosed: true, killed: true })
    fake.exit(null)
    expect(events).toEqual([{ type: 'session.ended' }])
  })

  it('kills on close even after the engine exited, to reach what it started', () => {
    const { fake, session } = startSession()
    fake.exit(0)
    session.close()
    expect(fake.state.killed).toBe(true)
  })
})

describe('claudeCode.complete', () => {
  const request = {
    cwd: '/tmp/home',
    system: 'Summarize.',
    prompt: 'the items',
    schema: { type: 'object' },
    model: 'claude-haiku-5-5',
    timeoutMs: 1234,
  }
  const reply = (fields: Record<string, unknown>, code = 0) => ({
    claude: { code, stdout: JSON.stringify({ type: 'result', is_error: false, result: '', ...fields }), stderr: '' },
  })

  it('runs one clean prompt with no tools, the system prompt and the schema, prompt on stdin', async () => {
    const fake = fakeMachine(reply({ structured_output: { summaries: [] } }))
    expect(await claudeCode.complete!(fake.machine, request)).toBe('{"summaries":[]}')
    expect(claudeRuns(fake)).toEqual([
      {
        command: 'claude',
        args: [
          '-p',
          '--no-session-persistence',
          '--setting-sources', '',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--settings', '{"autoMemoryEnabled":false,"attribution":false}',
          '--tools', '',
          '--output-format', 'json',
          '--model', 'claude-haiku-5-5',
          '--system-prompt', 'Summarize.',
          '--json-schema', '{"type":"object"}',
        ],
        env: CACHE_TTL,
        input: 'the items',
        timeoutMs: request.timeoutMs,
      },
    ])
  })

  it('returns the text without a schema, and uses the account', async () => {
    const fake = fakeMachine(reply({ result: 'plain text' }))
    const { schema, ...plain } = request
    expect(await claudeCode.complete!(fake.machine, { ...plain, accountDir: '/acct', apiKey: 'k' })).toBe('plain text')
    expect(claudeRuns(fake)[0]?.args).not.toContain('--json-schema')
    expect(claudeRuns(fake)[0]?.env).toEqual({ ...CACHE_TTL, CLAUDE_CONFIG_DIR: '/acct', ANTHROPIC_API_KEY: 'k' })
  })

  it('fails with what Claude Code said, such as a usage limit', async () => {
    const limited = reply({ is_error: true, result: "You've hit your 5-hour limit" }, 1)
    await expect(claudeCode.complete!(fakeMachine(limited).machine, request)).rejects.toThrow('5-hour limit')
    const crashed = { claude: { code: 1, stdout: '', stderr: 'boom' } }
    await expect(claudeCode.complete!(fakeMachine(crashed).machine, request)).rejects.toThrow('boom')
  })
})

describe('claudeCode.detect', () => {
  it('reports installed and signed in, with the effort levels from claude --help', async () => {
    const status = (await detectWith()).status
    expect(status).toMatchObject({
      installed: true,
      signedIn: true,
      detail: '2.1.319 (Claude Code)',
      thinking: ['low', 'medium', 'high', 'xhigh', 'max'],
    })
    expect(status).not.toHaveProperty('cheapModel')
  })

  it('offers the full model ids Claude Code accepts, previous versions included', async () => {
    const { models = [] } = (await detectWith()).status
    expect(models).toEqual(expect.arrayContaining(['claude-opus-5-5', 'claude-opus-4-8', 'claude-haiku-4-5']))
    expect(models.every((id) => typeof id === 'string' && id.startsWith('claude-'))).toBe(true)
  })

  it('names the model and effort Claude Code starts on with no flags, both of them offered', async () => {
    const { models = [], thinking = [], defaultModel, defaultThinking } = (await detectWith()).status
    expect(models).toContain(defaultModel)
    expect(thinking).toContain(defaultThinking)
  })

  it('reports signed out', async () => {
    const { status } = await detectWith(INIT_REPLY, {
      'claude --version': { code: 0, stdout: '2.1.319 (Claude Code)\n', stderr: '' },
      'claude auth status': { code: 1, stdout: '{"loggedIn":false}', stderr: '' },
    })
    expect(status).toMatchObject({ installed: true, signedIn: false })
  })

  it('reports not installed', async () => {
    const { machine } = fakeMachine()
    expect(await claudeCode.detect(machine)).toEqual({ installed: false, signedIn: false })
  })
})

describe("claudeCode.detect: Claude Code's own model list", () => {
  afterEach(() => void vi.useRealTimers())

  it('asks a headless claude for its initialize reply, sends nothing else, and closes it at once', async () => {
    const { fake } = await detectWith()
    const probe = fake.spawned[0]!
    expect(probe.command).toBe('claude')
    expect(probe.args).toEqual(expect.arrayContaining(['-p', '--input-format', 'stream-json', '--no-session-persistence', '--strict-mcp-config']))
    expect(probe.args.slice(probe.args.indexOf('--tools'), probe.args.indexOf('--tools') + 2)).toEqual(['--tools', ''])
    expect(probe.args).not.toContain('--mcp-config')
    expect(probe.env).toEqual({ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
    // One control request, initialize; never a user message, so no prompt and no model call.
    expect(fake.sent()).toEqual([{ type: 'control_request', request_id: expect.any(String), request: { subtype: 'initialize' } }])
    expect(fake.state).toEqual({ stdinClosed: true, killed: true })
  })

  it('offers the models the reply lists, by full id, with its default model', async () => {
    const { status } = await detectWith()
    expect(status.models?.slice(0, 4)).toEqual(['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-haiku-5-5'])
    expect(status.models).not.toContain('default')
    expect(status.models).not.toContain('opus')
    expect(status.defaultModel).toBe('claude-opus-5-6')
    expect(status.thinking).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  })

  it("takes each model's thinking levels from the reply", async () => {
    const reply = {
      models: [
        row('opus', 'claude-opus-5-6'),
        row('sonnet', 'claude-sonnet-5-6', { supportedEffortLevels: ['low', 'medium', 'high', 'turbo'] }),
        row('haiku', 'claude-haiku-5-5', { supportsEffort: false, supportedEffortLevels: undefined }),
      ],
    }
    const { modelThinking = {} } = (await detectWith(reply)).status
    expect(modelThinking['claude-opus-5-6']).toBeUndefined()
    expect(modelThinking['claude-sonnet-5-6']).toEqual(['low', 'medium', 'high'])
    expect(modelThinking['claude-haiku-5-5']).toEqual([])
    // An older model the reply doesn't name keeps the levels Kothar knows for it.
    expect(modelThinking['claude-opus-4-6']).toEqual(['low', 'medium', 'high', 'max'])
  })

  it('shows a model Claude Code lists that Kothar has never heard of, named like the rest', async () => {
    const reply = { models: [row('default', 'claude-opus-6'), row('opus', 'claude-opus-6'), row('sonnet', 'claude-sonnet-5-6')] }
    const { status } = await detectWith(reply)
    expect(status.models).toContain('claude-opus-6')
    expect(status.defaultModel).toBe('claude-opus-6')
    const named = nameModels(status)
    expect(named.models?.find((m) => m.id === 'claude-opus-6')).toEqual({ id: 'claude-opus-6', label: 'Opus 6' })
    // Newest of its family first.
    expect(named.models?.filter((m) => m.label.startsWith('Opus'))[0]?.id).toBe('claude-opus-6')
    expect(named.defaultModel).toBe('claude-opus-6')
  })

  it('falls back to the fixed list, newest models included, when claude exits, refuses or never answers', async () => {
    const fixed = ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-haiku-4-5']
    for (const reply of ['exit', 'error', { models: [] }, { commands: [] }] as const) {
      const { status, fake } = await detectWith(reply)
      expect(status.models).toEqual(expect.arrayContaining(fixed))
      expect(status).toMatchObject({ installed: true, signedIn: true, defaultModel: 'claude-opus-5-6', defaultThinking: 'medium' })
      expect(status.modelThinking?.['claude-haiku-4-5']).toEqual([])
      expect(fake.state.killed).toBe(true)
    }

    vi.useFakeTimers()
    const fake = fakeMachine(detected)
    const pending = claudeCode.detect(fake.machine)
    await vi.waitFor(() => expect(fake.spawned).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(15_000)
    expect((await pending).models).toEqual(expect.arrayContaining(fixed))
    expect(fake.state.killed).toBe(true)
  })

  it("keeps older models Claude Code's list leaves out, so a saved pick on one still runs", async () => {
    const { status } = await detectWith()
    // The old default, which the reply no longer names.
    expect(status.models).toEqual(expect.arrayContaining(['claude-opus-5-5', 'claude-opus-4-8', 'claude-haiku-4-5']))
    expect(new Set(status.models).size).toBe(status.models!.length)

    const engines = () => [{ id: 'claude-code', name: 'Claude Code', enabled: true, ...nameModels(status) }]
    const settings: ModelSettings = {
      engines: { 'claude-code': true },
      models: { chat: [{ engine: 'claude-code', model: 'claude-opus-5-5', thinking: 'high' }], plan: [{ engine: 'claude-code', model: 'claude-retired-1' }] },
    }
    const models = openModels({ settings, save: () => {}, engines, defaultEngine: 'claude-code', broadcast: () => {} })
    models.settle()
    expect(models.runOf({ engine: 'claude-code' })).toEqual({ engine: 'claude-code', model: 'claude-opus-5-5', thinking: 'high' })
    expect(models.runOf({ engine: 'claude-code', model: 'claude-opus-5-5' })?.model).toBe('claude-opus-5-5')
    // A model no list knows any more stays in its role list, skipped, and a chat pinned to it is told to pick again.
    expect(models.lists().plan).toEqual([{ engine: 'claude-code', model: 'claude-retired-1' }])
    expect(models.runOf({ engine: 'claude-code', model: 'claude-retired-1' })).toBeUndefined()
    expect(models.whyNot({ engine: 'claude-code', model: 'claude-retired-1' })).toMatch(/no longer offers "claude-retired-1"/)
  })
})

describe('claudeCode accounts', () => {
  const dir = '/garage/accounts/claude-code/work'
  const url = 'https://claude.com/cai/oauth/authorize?code=true&state=abc'
  const loginOutput = `Opening browser to sign in…\nIf the browser didn't open, visit: \x1b]8;;${url}\x07${url}\x1b]8;;\x07\nPaste code here if prompted > `

  function startLogin() {
    const fake = fakeMachine()
    const events: LoginEvent[] = []
    const flow = claudeCode.accounts!.login!(fake.machine, dir, (e) => events.push(e))
    return { fake, events, flow }
  }

  it('starts sessions in the account config folder', () => {
    const fake = fakeMachine()
    claudeCode.start(fake.machine, { cwd: '/tmp/project', instructions: '', accountDir: dir }, () => {})
    expect(fake.spawned[0]?.env).toEqual({ ...CACHE_TTL, CLAUDE_CONFIG_DIR: dir })
  })

  it("passes an API-key account's key in the spawn env, never in the arguments", () => {
    const fake = fakeMachine()
    const apiKey = 'sk-ant-test-1234abcd'
    claudeCode.start(fake.machine, { cwd: '/tmp/project', instructions: '', accountDir: dir, apiKey }, () => {})
    expect(claudeCode.accounts?.apiKeys).toBe(true)
    expect(fake.spawned[0]?.env).toEqual({ ...CACHE_TTL, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: apiKey })
    expect(fake.spawned[0]?.args.join(' ')).not.toContain(apiKey)
  })

  it('reads the account status and email from its config folder', async () => {
    const fake = fakeMachine({
      'claude auth status': { code: 0, stdout: '{"loggedIn":true,"email":"me@work.test"}', stderr: '' },
    })
    expect(await claudeCode.accounts!.status(fake.machine, dir)).toEqual({ signedIn: true, label: 'me@work.test' })
    expect(claudeRuns(fake)).toEqual([{ command: 'claude', args: ['auth', 'status'], env: { CLAUDE_CONFIG_DIR: dir } }])
  })

  it('logs in with the account config folder, passes on the sign-in link and a pasted code', () => {
    const { fake, events } = startLogin()
    expect(fake.spawned).toEqual([
      { command: 'claude', args: ['auth', 'login', '--claudeai'], cwd: dir, env: { CLAUDE_CONFIG_DIR: dir } },
    ])
    fake.stdout(loginOutput.slice(0, 90))
    expect(events).toEqual([])
    fake.stdout(loginOutput.slice(90))
    expect(events).toEqual([{ type: 'url', url }])
    fake.exit(0)
    expect(events.at(-1)).toEqual({ type: 'done' })
  })

  it('writes the pasted code to the login prompt', () => {
    const { fake, flow } = startLogin()
    flow.submitCode(' the-code#state \n')
    expect(fake.written()).toBe('the-code#state\n')
  })

  it('reports why a login failed', () => {
    const { fake, events } = startLogin()
    fake.stdout(loginOutput + "Login failed: That code wasn't accepted. Sign in again to get a new code.\n")
    fake.exit(1)
    expect(events.at(-1)).toEqual({
      type: 'failed',
      error: "Login failed: That code wasn't accepted. Sign in again to get a new code.",
    })
  })

  it('stops the login when cancelled', () => {
    const { fake, flow } = startLogin()
    flow.cancel()
    expect(fake.state.killed).toBe(true)
  })

  it('logs out of the account config folder only', async () => {
    const fake = fakeMachine({ 'claude auth logout': { code: 0, stdout: '', stderr: '' } })
    await claudeCode.accounts!.logout(fake.machine, dir)
    expect(claudeRuns(fake)).toEqual([{ command: 'claude', args: ['auth', 'logout'], env: { CLAUDE_CONFIG_DIR: dir } }])
  })
})

describe('claudeCode in a sandbox', () => {
  const sandbox = { writable: ['/work/space'], tmpDir: '/work/space/.tmp' }
  // The user's own environment, without CLAUDE_CONFIG_DIR.
  const adapter = createClaudeCode({ env: {}, home: '/Users/me' })
  const keychain = '/Users/me/Library/Keychains/login.keychain-db*'
  const defaultDir = '/Users/me/.claude'
  const locks = [join(defaultDir, '.oauth_refresh.lock*'), join(defaultDir, '.storage-write.lock')]
  const defaultWritable = ['/work/space', join(defaultDir, 'shell-snapshots'), ...locks, keychain]

  it('also lets it write its shell snapshots, login locks and the keychain, with its temp folder in the sandbox', () => {
    const { fake } = startSession('', { sandbox }, adapter)
    expect(fake.spawned[0]?.sandbox).toEqual({ writable: defaultWritable, tmpDir: sandbox.tmpDir })
    expect(fake.spawned[0]?.env).toEqual({ ...CACHE_TTL, CLAUDE_CODE_TMPDIR: sandbox.tmpDir })
  })

  it('on Linux also lets it rewrite its login file, which is where Claude Code keeps it there', () => {
    const linux = createClaudeCode({ env: {}, home: '/home/me', platform: 'linux' })
    const writable = startSession('', { sandbox }, linux).fake.spawned[0]?.sandbox?.writable
    expect(writable).toContain('/home/me/.claude/.credentials.json*')
    expect(startSession('', { sandbox }, adapter).fake.spawned[0]?.sandbox?.writable).not.toContain('/Users/me/.claude/.credentials.json*')
  })

  it('lets it take the locks a login refresh needs, and keeps what can run code read-only', () => {
    const accountDir = '/garage/accounts/claude-code/work'
    const writable = startSession('', { sandbox, accountDir }).fake.spawned[0]?.sandbox?.writable ?? []
    const canWrite = (path: string) =>
      writable.some((w) => (w.endsWith('*') ? path.startsWith(w.slice(0, -1)) : path === w || path.startsWith(`${w}/`)))
    const refreshLocks = ['.oauth_refresh.lock', '.oauth_refresh.lock.owner', '.oauth_refresh.lock.owner.tmp.0a1b2c3d']
    for (const lock of [...refreshLocks, '.storage-write.lock']) expect(canWrite(join(accountDir, lock))).toBe(true)
    const codeRunning = ['settings.json', 'settings.local.json', 'CLAUDE.md', '.claude.json', 'hooks/a.sh', 'agents/a.md',
      'commands/a.md', 'output-styles/a.md', 'plugins/installed_plugins.json', 'skills/a/SKILL.md']
    for (const path of ['', ...codeRunning]) expect(canWrite(join(accountDir, path))).toBe(false)
  })

  it("puts the shell snapshots in the config folder it runs with: the account's, else CLAUDE_CONFIG_DIR", () => {
    const withConfigDir = createClaudeCode({ env: { CLAUDE_CONFIG_DIR: '/cfg' }, home: '/Users/me' })
    expect(startSession('', { sandbox }, withConfigDir).fake.spawned[0]?.sandbox?.writable).toContain('/cfg/shell-snapshots')
    const accountDir = '/garage/accounts/claude-code/work'
    const inAccount = startSession('', { sandbox, accountDir }, withConfigDir).fake.spawned[0]
    expect(inAccount?.sandbox?.writable).toContain(`${accountDir}/shell-snapshots`)
    expect(inAccount?.env).toEqual({ ...CACHE_TTL, CLAUDE_CONFIG_DIR: accountDir, CLAUDE_CODE_TMPDIR: sandbox.tmpDir })
  })

  it('sandboxes a one-shot completion the same way', async () => {
    const stdout = JSON.stringify({ type: 'result', is_error: false, result: 'ok' })
    const fake = fakeMachine({ claude: { code: 0, stdout, stderr: '' } })
    const request = { cwd: '/work/home', system: 's', prompt: 'p', model: 'm', timeoutMs: 1, sandbox }
    await adapter.complete!(fake.machine, request)
    expect(claudeRuns(fake)[0]?.sandbox?.writable).toEqual(defaultWritable)
    expect(claudeRuns(fake)[0]?.env).toEqual({ ...CACHE_TTL, CLAUDE_CODE_TMPDIR: sandbox.tmpDir })
  })
})

describe('the plan an account is on', () => {
  it("names a claude.ai login's plan in Anthropic's words, and nothing for an API key or an odd value", () => {
    expect(planOf({ authMethod: 'claude.ai', subscriptionType: 'max' })).toBe('Claude Max')
    expect(planOf({ authMethod: 'claude.ai', subscriptionType: 'team' })).toBe('Claude Team')
    expect(planOf({ authMethod: 'api_key', subscriptionType: 'max' })).toBeUndefined()
    expect(planOf({ authMethod: 'claude.ai' })).toBeUndefined()
    expect(planOf({ authMethod: 'claude.ai', subscriptionType: 'max <b>' })).toBeUndefined()
  })
})

describe('claudeCode with lines it can\'t read', () => {
  let reports: string[] = []
  let stop = () => {}
  beforeEach(() => {
    reports = []
    stop = onStreamError((message) => reports.push(message))
  })
  afterEach(() => stop())

  // Valid JSON, but not what Claude Code sends: a bare null, a null content block, a tool call with no input to read.
  const ODD = ['null', '{"type":"assistant","message":{"content":[null]}}', '{"type":"user","message":{"content":[null]}}']
  const UNREADABLE_RESULT = '{"type":"result","is_error":true,"result":"","errors":{}}'

  it('loses only the odd lines: the rest of the turn reads as it would without them, and ends well', () => {
    const clean = startSession()
    clean.session.prompt('hi')
    clean.fake.stdout(fixture('text'))
    const odd = startSession()
    odd.session.prompt('hi')
    const lines = fixture('text').split('\n')
    const withOdd = [...lines.slice(0, 3), ...ODD, ...lines.slice(3)].join('\n')
    expect(() => odd.fake.stdout(withOdd)).not.toThrow()
    expect(odd.events).toEqual(clean.events)
    expect(odd.events.at(-1)).toEqual({ type: 'turn.completed' })
    expect(reports.length).toBe(2)
  })

  it("ends the turn with a short error when the result it can't read was the line that ends it", () => {
    const { fake, events, session } = startSession()
    session.prompt('hi')
    const lines = fixture('text').split('\n').filter(Boolean)
    expect(() => fake.stdout([...lines.slice(0, -1), UNREADABLE_RESULT, ''].join('\n'))).not.toThrow()
    expect(events.at(-1)).toEqual({ type: 'turn.completed', error: "Claude Code sent something Kothar couldn't read, so the turn stopped" })
  })

  it("answers a control request it can't read with an error, so Claude Code doesn't wait on it", () => {
    const { fake, session } = startSession()
    session.prompt('hi')
    const request = { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: 5 } }
    fake.stdout(JSON.stringify({ type: 'control_request', request_id: 'r1', request }) + '\n')
    expect(fake.sent().at(-1)).toEqual({
      type: 'control_response',
      response: { subtype: 'error', request_id: 'r1', error: "Kothar couldn't read this request" },
    })
  })

  it('stays up on the real local machine, with a shell printing the odd lines in place of Claude Code', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'kothar-odd-lines-'))
    try {
      const printed = [...ODD, UNREADABLE_RESULT].join('\\n')
      const machine: Machine = { ...localMachine, spawn: (_command, _args, options) => localMachine.spawn('/bin/sh', ['-c', `printf '${printed}\\n'`], options) }
      const events: EngineEvent[] = []
      const ended = new Promise<void>((resolve) =>
        claudeCode.start(machine, { cwd, instructions: '' }, (event) => {
          events.push(event)
          if (event.type === 'session.ended') resolve()
        }),
      )
      await ended
      expect(events).toEqual([
        { type: 'turn.completed', error: "Claude Code sent something Kothar couldn't read, so the turn stopped" },
        { type: 'session.ended' },
      ])
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
