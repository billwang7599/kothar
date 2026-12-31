import { join } from 'node:path'
import { type Adapter, type EngineToolSpec, type Sandbox, type SessionOptions, type ThinkingLevel, type ToolKind, type Usage } from '../shared.ts'
import { usageByModel } from '../usage.ts'
import { onJsonLines, unreadableEnd } from './jsonl.ts'
import { recentFoldersIn } from './history.ts'
import { openLaunchFiles, PUT } from './launch-files.ts'
import { MCP_CALL_TIMEOUT_S, withFolders } from './session-inputs.ts'
import { jsonOf, readSetupFiles, serversFromMap } from './setup.ts'
import { processUserEnv, type UserEnv } from './user-env.ts'
import { type EngineErrors, withKind } from './error-kind.ts'
import { withImages } from './tool-images.ts'
import { engineEnded, engineStopped } from './exit-words.ts'

// pi's own wording (pi-ai 1.1): a provider stream cut off ("Anthropic stream ended before message_stop").
export const PI_ERRORS: EngineErrors = { network: /stream ended (?:without|before)/i, auth: /no api key found/i }

const KINDS: Record<string, ToolKind> = {
  bash: 'shell',
  powershell: 'shell',
  edit: 'edit',
  write: 'edit',
  read: 'read',
  ls: 'read',
  grep: 'search',
  find: 'search',
}

// pi's built-in tools (pi 1.5). It starts with read, bash, edit and write; the rest only when named (on: false).
const PI_TOOLS: EngineToolSpec[] = [
  { name: 'bash', capability: 'shell', group: 'core' },
  { name: 'powershell', capability: 'shell', group: 'core', on: false },
  { name: 'read', capability: 'read', group: 'core' },
  { name: 'ls', capability: 'read', group: 'core', on: false },
  { name: 'edit', capability: 'edit', group: 'core' },
  { name: 'write', capability: 'edit', group: 'core' },
  { name: 'grep', capability: 'search', group: 'core', on: false },
  { name: 'find', capability: 'search', group: 'core', on: false },
]

const startsOff = new Set(PI_TOOLS.filter((tool) => tool.on === false).map((tool) => tool.name))
const known = new Set(PI_TOOLS.map((tool) => tool.name))

// pi's tool flags for a session: --no-builtin-tools with every tool off, which keeps extension tools, MCP's among them
// (--no-tools would take those too); else +name for a tool pi leaves out and -name for one it starts with. pi takes
// only exact built-in names there, so names it may not know are left out.
function piToolArgs({ tools, noTools }: Pick<SessionOptions, 'tools' | 'noTools'>): string[] {
  if (noTools) return ['--no-builtin-tools']
  const changes = [
    ...(tools?.on ?? []).filter((name) => startsOff.has(name)).map((name) => `+${name}`),
    ...(tools?.off ?? []).filter((name) => known.has(name) && !startsOff.has(name)).map((name) => `-${name}`),
  ]
  return changes.length ? ['--tools', changes.join(',')] : []
}

const SUMMARY_FIELDS: Partial<Record<ToolKind, string[]>> = {
  shell: ['command'],
  edit: ['path'],
  read: ['path'],
  search: ['pattern'],
}

// The thinking levels pi takes, passed as --thinking as they are. pi also has `minimal`, which Kothar doesn't offer;
// read back from pi, it counts as low.
const THINKING: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max']
const levelFrom = (native: unknown) => (native === 'minimal' ? 'low' : THINKING.find((level) => level === native))

// The levels one of pi's models takes, as pi works it out (getSupportedThinkingLevels in pi-ai 1.5): none for a model
// without reasoning; xhigh and max only where its thinkingLevelMap names them; any level it maps to null, never.
// Undefined when pi doesn't say whether the model reasons, so the engine's list applies.
function levelsOfModel({ reasoning, thinkingLevelMap: map }: { reasoning?: unknown; thinkingLevelMap?: any }) {
  if (reasoning === undefined) return undefined
  if (!reasoning) return []
  return THINKING.filter((level) => {
    const mapped = map?.[level]
    return mapped !== null && (level === 'xhigh' || level === 'max' ? mapped !== undefined : true)
  })
}

const CLEAN_ARGS = [
  '--no-session',
  '--no-extensions',
  '--no-skills',
  '--no-prompt-templates',
  '--no-context-files',
  '--no-approve',
]

const RPC_ARGS = ['--mode', 'rpc', ...CLEAN_ARGS]

// One assistant message's usage in pi's words (input without the cache, cacheRead, cacheWrite, cost.total in dollars).
const piUsage = (u: any): Usage => ({
  inputTokens: u?.input,
  outputTokens: u?.output,
  cacheReadTokens: u?.cacheRead,
  cacheWriteTokens: u?.cacheWrite,
  costUsd: u?.cost?.total,
})

// The provider's error once pi has stopped retrying: a usage cap, a rate limit or an exhausted quota.
const LIMIT_ERROR = /usage limit|rate[_ ]limit|\b429\b|too many requests|quota|resource[_ ]exhausted/i

// pi reads MCP servers only from <agent dir>/mcp.json, so each session gets its own agent dir with only pi's login
// and model lists linked in. The launched process makes it, so it is on the machine that runs pi.
// With the session's own key folder (KOTHAR_KEY_DIR, SessionOptions.kotharMcp.dir), pi's folder is made in it and
// Kothar's token goes into mcp.json there in place of TOKEN_SLOT, read from the folder's file by the shell itself (cat
// and printf take it on no command line and in no environment, both of which other processes can read).
const TOKEN_SLOT = '@KOTHAR_MCP_TOKEN@'
const LAUNCH = `${PUT}
dir=$(mktemp -d "\${KOTHAR_KEY_DIR:-\${TMPDIR:-/tmp}}/kothar-pi.XXXXXX") || exit
trap 'rm -rf "$dir"' EXIT
trap 'exit 143' HUP INT TERM
for file in auth.json models.json models-store.json; do ln -s "$KOTHAR_PI_LOGIN/$file" "$dir/$file"; done
mcp=$(put "$KOTHAR_PI_MCP" "$KOTHAR_PI_MCP_FILE") || exit
if [ -n "$KOTHAR_KEY_DIR" ]; then key=$(cat "$KOTHAR_KEY_DIR/token") || exit; mcp="\${mcp%%${TOKEN_SLOT}*}$key\${mcp#*${TOKEN_SLOT}}"; unset key; fi
printf %s "$mcp" > "$dir/mcp.json"
unset mcp KOTHAR_PI_MCP KOTHAR_PI_MCP_FILE KOTHAR_KEY_DIR
PI_CODING_AGENT_DIR=$dir pi "$@"`

// pi's --system-prompt and --append-system-prompt take text or a file's path (its docs/cli.md).
const PROMPT_FILE = 'pi-prompt.txt'

// pi fails with its login read-only, and needs nothing else of its state folder.
const STATE_FILES = ['auth.json*', 'settings.json.lock*', 'models-store.json*', 'install/update.lock*']

const stateDir = (user: UserEnv) => user.env.PI_CODING_AGENT_DIR ?? join(user.home, '.pi', 'agent')

function jailed(user: UserEnv, sandbox: Sandbox) {
  return { ...sandbox, writable: [...sandbox.writable, ...STATE_FILES.map((file) => join(stateDir(user), file))] }
}

const kindOf = (name: string): ToolKind => (name.startsWith('mcp__') ? 'mcp' : (KINDS[name] ?? 'other'))

function summarize(kind: ToolKind, input: any): string {
  const picked = SUMMARY_FIELDS[kind]?.map((key) => input?.[key]).find((value) => typeof value === 'string')
  return (picked ?? JSON.stringify(input) ?? '').replace(/\s+/g, ' ').trim()
}

const textOf = (content: any): string =>
  (Array.isArray(content) ? content : []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n')

export function createPi(user: UserEnv = processUserEnv()): Adapter {
  return {
    id: 'pi',
    name: 'pi',
    install: 'npm install -g @mariozechner/pi-coding-agent',
    imageInput: true,
    kotharMcp: true,
    steering: true,
    tools: PI_TOOLS,

    // Its history, MCP servers (its agent folder's mcp.json), skills folder and global AGENTS.md.
    userSetup: async (machine) => {
      const dir = stateDir(user)
      const config = join(dir, 'mcp.json')
      const [recentFolders, files] = await Promise.all([
        recentFoldersIn(machine, { kind: 'perProject', root: join(dir, 'sessions') }),
        readSetupFiles(machine, { configs: [config], instructions: [join(dir, 'AGENTS.md')], skills: [join(dir, 'skills')] }),
      ])
      const json = jsonOf(files.configs.get(config))
      const mcpServers = serversFromMap(json && typeof json === 'object' && 'mcpServers' in json ? json.mcpServers : undefined, config)
      return { recentFolders, mcpServers, skills: files.skills, instructions: files.instructions }
    },

    async detect(machine) {
      const options = { cwd: '/' }
      const version = await machine.run('pi', ['--version'], options).catch(() => null)
      if (version?.code !== 0) return { installed: false, signedIn: false }
      const input = ['get_available_models', 'get_state'].map((type) => JSON.stringify({ type }) + '\n').join('')
      const rpc = await machine.run('pi', [...RPC_ARGS, '--no-mcp', '--offline'], { ...options, input }).catch(() => null)
      const answers: Record<string, any> = {}
      for (const line of rpc?.stdout.split('\n') ?? []) {
        try {
          const msg = JSON.parse(line)
          if (msg.type === 'response' && msg.success) answers[msg.command] = msg.data
        } catch {}
      }
      const listed = ((answers.get_available_models?.models ?? []) as any[]).filter(({ provider, id }) => provider && id)
      const models = listed.map(({ provider, id }) => `${provider}/${id}`)
      const modelThinking = Object.fromEntries(
        listed.flatMap((model) => {
          const levels = levelsOfModel(model)
          return levels && levels.join() !== THINKING.join() ? [[`${model.provider}/${model.id}`, levels]] : []
        }),
      )
      const { model: started, thinkingLevel } = answers.get_state ?? {}
      const startedId = `${started?.provider}/${started?.id}`
      const defaultThinking = levelFrom(thinkingLevel)
      const defaultModel = models.includes(startedId) ? startedId : undefined
      return {
        installed: true,
        signedIn: models.length > 0,
        detail: version.stdout.trim(),
        models,
        thinking: THINKING,
        ...(Object.keys(modelThinking).length && { modelThinking }),
        ...(defaultModel && { defaultModel }),
        ...(defaultThinking && { defaultThinking }),
      }
    },

    async complete(machine, { cwd, system, prompt, model, timeoutMs, sandbox }) {
      const args = ['-p', ...CLEAN_ARGS, '--no-mcp', '--no-tools', '--offline', '--model', model, '--thinking', 'off']
      const files = openLaunchFiles()
      args.push(...files.option('--system-prompt', '--system-prompt', PROMPT_FILE, system))
      const options = { cwd, input: prompt, timeoutMs, ...(sandbox && { sandbox: jailed(user, sandbox) }) }
      const { code, stdout, stderr } = await files.run(machine, 'pi', args, options)
      if (code !== 0) throw new Error(stderr.trim() || engineEnded('pi', code))
      return stdout
    },

    start(machine, options, emit) {
      const { cwd, instructions, kotharMcp, mcpServers = [], extraDirs = [], model, thinking, sandbox } = options
      const args = [...RPC_ARGS, '-e', 'builtin:mcp', ...piToolArgs(options)]
      if (model) args.push('--model', model)
      if (thinking) args.push('--thinking', thinking)
      const systemPrompt = withFolders(instructions, extraDirs)
      const files = openLaunchFiles(kotharMcp?.dir)
      if (systemPrompt) args.push(...files.option('--append-system-prompt', '--append-system-prompt', PROMPT_FILE, systemPrompt))
      // Without a timeout, pi ends a call after 60 s.
      const direct = { exposure: 'direct', timeout: MCP_CALL_TIMEOUT_S }
      const servers: Record<string, object> = {}
      // Kothar's own server goes first: LAUNCH fills in the first TOKEN_SLOT. Without the session's own key folder, pi
      // expands ${VAR} in headers, so the token at least stays out of mcp.json and pi's arguments.
      if (kotharMcp) {
        const authorization = `Bearer ${kotharMcp.dir ? TOKEN_SLOT : '${KOTHAR_MCP_TOKEN}'}`
        servers.kothar = { url: kotharMcp.url, headers: { Authorization: authorization }, ...direct }
      }
      for (const server of mcpServers) {
        servers[server.name] = { command: server.command, args: server.args ?? [], env: server.env ?? {}, ...direct }
      }
      const env = {
        KOTHAR_PI_LOGIN: stateDir(user),
        ...files.env('KOTHAR_PI_MCP', JSON.stringify({ mcpServers: servers })),
        ...(kotharMcp && (kotharMcp.dir ? { KOTHAR_KEY_DIR: kotharMcp.dir } : { KOTHAR_MCP_TOKEN: kotharMcp.token })),
      }
      const proc = files.spawn(machine, '/bin/sh', ['-c', LAUNCH, 'pi', ...args], {
        cwd,
        env,
        ...(sandbox && { sandbox: jailed(user, sandbox) }),
      })
      const send = (command: unknown) => proc.write(JSON.stringify(command) + '\n')
      // Each steer command's request id, to match a refusal to its message.
      const steerIds = new Map<string, string>()
      let turnError: string | undefined
      let closed = false
      // Steered messages not yet taken in, oldest first. pi's user messages carry no id, and it delivers steers in order,
      // so each user message after the prompt's is the oldest waiting steer.
      let steers: string[] = []
      let promptSeen = false
      let steeredBefore = false
      const settleSteer = (type: 'steer.landed' | 'steer.returned', id = steers[0]) => {
        if (id === undefined || !steers.includes(id)) return
        steers = steers.filter((s) => s !== id)
        emit({ type, id })
      }

      // Each of the turn's model calls (its assistant messages): the model and what pi says it used.
      let used: [string | undefined, any][] = []
      const endTurn = (error?: string) => {
        turnError = undefined
        for (const usage of usageByModel(used, piUsage)) emit({ type: 'turn.usage', usage })
        used = []
        for (const id of steers) emit({ type: 'steer.returned', id })
        steers = []
        if (error && error !== 'Interrupted' && LIMIT_ERROR.test(error)) emit({ type: 'limit.reached', message: error })
        emit({ type: 'turn.completed', ...withKind(error, PI_ERRORS) })
      }

      const handle = (msg: any) => {
        switch (msg.type) {
          case 'message_update': {
            const { type, delta } = msg.assistantMessageEvent ?? {}
            if (!delta) return
            if (type === 'text_delta') emit({ type: 'text.delta', text: delta })
            if (type === 'thinking_delta') emit({ type: 'thinking.delta', text: delta })
            return
          }
          case 'message_end': {
            const message = msg.message ?? {}
            if (message.role === 'user') {
              if (promptSeen) settleSteer('steer.landed')
              promptSeen = true
              return
            }
            if (message.role !== 'assistant') return
            if (message.usage) used.push([typeof message.model === 'string' ? message.model : undefined, message.usage])
            for (const block of message.content ?? []) {
              if (block.type === 'text' && block.text) emit({ type: 'text.completed', text: block.text })
            }
            turnError = message.stopReason === 'error' ? message.errorMessage || 'pi failed' : undefined
            return
          }
          case 'tool_execution_start': {
            const kind = kindOf(msg.toolName)
            const summary = summarize(kind, msg.args)
            const path = kind === 'edit' || kind === 'read' ? msg.args?.path : undefined
            const { toolCallId: toolId, toolName: name, args: input } = msg
            emit({ type: 'tool.started', toolId, name, kind, summary, input, ...(typeof path === 'string' && { path }) })
            return
          }
          case 'tool_execution_end':
            emit({ type: 'tool.completed', toolId: msg.toolCallId, output: textOf(msg.result?.content), isError: msg.isError === true, ...withImages(msg.result?.content) })
            return
          case 'agent_settled':
            // An abort during a tool call ends the next message with stopReason "error", so `aborted` wins.
            endTurn(msg.aborted ? 'Interrupted' : turnError)
            return
          case 'response':
            if (msg.command === 'steer' && !msg.success) return settleSteer('steer.returned', steerIds.get(msg.id))
            if (msg.command !== 'prompt') return
            if (!msg.success) endTurn(msg.error || 'pi rejected the prompt')
            else if (msg.data?.disposition === 'handled') endTurn()
        }
      }

      // A line that couldn't be handled is lost (jsonl.ts reports it) and the turn goes on, unless it was the one that
      // ends the turn: then the turn ends with an error, never left replying.
      const failed = (msg: any) => {
        const ends = msg.type === 'agent_settled' || (msg.type === 'response' && msg.command === 'prompt' && msg.success !== true)
        if (ends) emit({ type: 'turn.completed', error: unreadableEnd('pi') })
      }
      const lines = onJsonLines(proc, handle, undefined, failed)
      proc.onExit((code, stderrTail) => {
        lines.flush()
        if (code === 0 || closed) return emit({ type: 'session.ended' })
        emit({ type: 'session.ended', ...withKind(stderrTail.trim() || engineStopped('pi', code), PI_ERRORS) })
      })

      return {
        prompt(text, images = []) {
          const attached = images.map(({ mimeType, base64 }) => ({ type: 'image', data: base64, mimeType }))
          promptSeen = false
          send({ type: 'prompt', message: text, ...(attached.length && { images: attached }) })
          emit({ type: 'turn.started' })
        },
        steer(id, text, images = []) {
          const attached = images.map(({ mimeType, base64 }) => ({ type: 'image', data: base64, mimeType }))
          // Every waiting steer at the next tool boundary, not one per model call.
          if (!steeredBefore) send({ type: 'set_steering_mode', mode: 'all' })
          steeredBefore = true
          steers.push(id)
          steerIds.set(`steer-${id}`, id)
          send({ type: 'steer', id: `steer-${id}`, message: text, ...(attached.length && { images: attached }) })
        },
        interrupt() {
          // Otherwise pi runs waiting steers after the abort; they go back to Kothar's queue at the turn's end.
          if (steers.length) send({ type: 'clear_queue' })
          send({ type: 'abort' })
        },
        respond() {},
        close() {
          closed = true
          proc.closeStdin()
          proc.kill()
        },
      }
    },
  }
}

export const pi = createPi()
