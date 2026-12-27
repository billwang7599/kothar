// Reading a local model server's models (Ollama, LM Studio, llama.cpp's server, vLLM), for an engine that runs them
// (Adapter.localModels). Kothar asks the server only when the user clicks Save or Check again (local-server.ts), never in
// the background, through `curl` on the Machine, whose localhost is the computer Kothar runs on. The address, key and
// body go in on curl's stdin, so none of them shows in `ps`, and curl is kept to that one server: no ~/.curlrc, no
// proxy, no redirects.
//
// Ollama is tried first (/api/tags, then /api/show per model for whether it can call tools and how long its context
// is), then LM Studio's own list (/api/v0/models), which says what its OpenAI-style one doesn't, then any OpenAI-style
// server (/v1/models).
import type { LocalModel, Machine } from './shared.ts'
import { messageOf } from './util.ts'

// The context Kothar tells the engine a model has when the server doesn't say less: Ollama's advice for agents and
// coding tools ("at least 64000 tokens"). Ollama's OpenAI-style API can't ask for a bigger window per request, so the
// server's own setting must be at least this (docs/decisions.md, Local models).
export const LOCAL_CONTEXT = 65_536

// A model Kothar suggests pulling: small enough for most Macs, and it calls tools.
const SUGGESTED = 'qwen3'

const CHECK_TIMEOUT_S = 10
const MAX_REPLY_BYTES = 20_000_000
// Requests about single models run at most this many at once.
const AT_ONCE = 8

/** What a server offered when it was read. ollama: it's Ollama, whose settings the user changes in its own app. */
export type ReadModels = { ollama: boolean; models: LocalModel[] }

/**
 * A local server address the way Kothar keeps it: a scheme, no trailing slash or /v1. Throws a plain reason. One with a
 * password or key in it is refused, as the address is shown and the key field's isn't.
 */
export function normalizeUrl(typed: string): string {
  let text = typed.trim()
  if (!text) throw new Error('Type the server address, such as http://localhost:11434')
  if (/\s/.test(text)) throw new Error('A server address has no spaces')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error(`"${typed.trim()}" isn't a server address. Try http://localhost:11434`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The address starts with http:// or https://')
  if (url.username || url.password || url.search || url.hash) throw new Error('Leave keys and passwords out of the address. A key goes in its own field.')
  return url.href.replace(/\/+$/, '').replace(/\/v1$/, '')
}

/** An address that couldn't be used, to show again for fixing: without anything in it that could be a key. */
export const withoutSecrets = (typed: string) => typed.trim().replace(/[?#].*$/, '').replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/]*@/i, '$1')

/** How Settings names a server: "localhost:11434". */
export const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

// What a server is called in errors: Ollama on its own port, else "the server".
const serverName = (url: string) => (/:11434$/.test(hostOf(url)) ? 'Ollama' : 'the server')

// A string in curl's config syntax.
const quoted = (text: string) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

type Reply = { status: number; body: string }

/** The HTTP reply to one request, or the reason curl gives for reaching nothing (unreachable). */
async function request(machine: Machine, url: string, apiKey: string | undefined, body?: unknown): Promise<Reply | 'unreachable'> {
  const config = [
    `url = ${quoted(url)}`,
    ...(apiKey ? [`header = ${quoted(`Authorization: Bearer ${apiKey}`)}`] : []),
    ...(body === undefined ? [] : [`header = "Content-Type: application/json"`, `data = ${quoted(JSON.stringify(body))}`]),
    '',
  ].join('\n')
  // -q (first, or it's ignored): the user's ~/.curlrc could follow redirects, log or go through a proxy, which would
  // hand the key to another server. No -L for the same reason.
  const limits = ['--max-time', String(CHECK_TIMEOUT_S), '--max-filesize', String(MAX_REPLY_BYTES)]
  const args = ['-q', '-sS', '--noproxy', '*', ...limits, '-K', '-', '-w', '\\n%{http_code}']
  const result = await machine.run('curl', args, { cwd: '/', input: config, timeoutMs: (CHECK_TIMEOUT_S + 5) * 1000 })
  // 6: no such host, 7: nothing listening, 28: no answer in time.
  if (result.code === 6 || result.code === 7 || result.code === 28) return 'unreachable'
  if (result.code !== 0) {
    const why = result.stderr.trim().replace(/^curl: \(\d+\)\s*/, '') || `curl exited with code ${result.code}`
    throw new LocalModelsError(`Couldn't read the models at ${hostOf(url)}: ${why}`)
  }
  const end = result.stdout.lastIndexOf('\n')
  return { status: Number(result.stdout.slice(end + 1)), body: result.stdout.slice(0, Math.max(end, 0)) }
}

const json = (text: string): any => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Why a check failed, in words for Settings; needsKey when the server wants a key it wasn't given or refused one. */
export class LocalModelsError extends Error {
  readonly needsKey: boolean
  constructor(message: string, needsKey = false) {
    super(message)
    this.needsKey = needsKey
  }
}

const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined)

// A name fit for a picker and an engine's config. Braces are out: OpenCode swaps {file:…} and {env:…} in its config for
// what they name, so a server could otherwise ask for a file by calling a model that.
// oxlint-disable-next-line no-control-regex -- control characters are what it looks for
const isModelName = (id: unknown): id is string => typeof id === 'string' && id.trim() !== '' && !/[{}\x00-\x1f\x7f]/.test(id)

// What Kothar keeps of a model. context, what the engine is told: what the server gives the model if it said, else
// LOCAL_CONTEXT, never more than the model takes. gives: only when it's less than agents need and the model takes more.
function modelOf(id: string, tools: boolean, max: number | undefined, given: number | undefined): LocalModel {
  const wanted = Math.min(LOCAL_CONTEXT, max ?? LOCAL_CONTEXT)
  const context = Math.min(given ?? wanted, max ?? Infinity)
  return { id, context, tools, ...(context < wanted && { gives: context }) }
}

// One Ollama model from /api/show: undefined when it can't chat (an embedding model). An Ollama too old to list
// capabilities is taken at its word that it can call tools.
export function ollamaModel(id: string, show: any): LocalModel | undefined {
  const capabilities: unknown = show?.capabilities
  const listed = Array.isArray(capabilities) ? capabilities.filter((c): c is string => typeof c === 'string') : undefined
  if (listed && !listed.includes('completion')) return undefined
  const info = show?.model_info && typeof show.model_info === 'object' ? (show.model_info as Record<string, unknown>) : {}
  const max = positive(Object.entries(info).find(([key]) => key.endsWith('.context_length'))?.[1])
  const numCtx = positive(Number(String(show?.parameters ?? '').match(/(?:^|\n)\s*num_ctx\s+(\d+)/)?.[1]))
  const model = modelOf(id, listed ? listed.includes('tools') : true, max, numCtx)
  // The model's own num_ctx wins over Ollama's setting, so it's the model that has to change.
  return { ...model, ...(model.gives !== undefined && { ownLimit: true as const }) }
}

// One model from an OpenAI-style list: its context when the server says (LM Studio, vLLM and llama.cpp each name it their
// own way), tools assumed, since none of them says for sure. Undefined for an embedding model (LM Studio's type).
export function openAiModel(entry: any): LocalModel | undefined {
  if (!isModelName(entry?.id) || entry.type === 'embeddings') return undefined
  const first = (...values: unknown[]) => values.map(positive).find((n) => n !== undefined)
  const given = first(entry.loaded_context_length, entry.max_model_len, entry.meta?.n_ctx)
  return modelOf(entry.id, true, first(entry.max_context_length, entry.context_length, entry.meta?.n_ctx_train), given)
}

const refused = (reply: Reply, url: string, apiKey?: string) =>
  reply.status === 401 || reply.status === 403
    ? new LocalModelsError(
        apiKey ? `${hostOf(url)} turned down the key. Check it and save again.` : `${hostOf(url)} wants a key. Add it and save again.`,
        true,
      )
    : undefined

/**
 * Reads the models the server at url (normalizeUrl's) offers. Throws a LocalModelsError saying what to do when it can't be
 * reached, wants a key, has no models or none that can call tools.
 */
export async function readLocalModels(machine: Machine, url: string, apiKey?: string): Promise<ReadModels> {
  const get = async (path: string) => {
    const reply = await request(machine, `${url}${path}`, apiKey).catch((error) => {
      throw error instanceof LocalModelsError ? error : new LocalModelsError(`Couldn't read the models at ${hostOf(url)}: ${messageOf(error)}`)
    })
    if (reply === 'unreachable') throw new LocalModelsError(`Can't reach ${serverName(url)} at ${hostOf(url)}. Is it running?`)
    const no = refused(reply, url, apiKey)
    if (no) throw no
    return reply.status === 200 ? json(reply.body) : undefined
  }
  const tags = (await get('/api/tags'))?.models
  if (Array.isArray(tags)) return checked(url, { ollama: true, models: await ollamaModels(machine, url, tags, apiKey) })
  const own = (await get('/api/v0/models'))?.data
  const data = Array.isArray(own) ? own : (await get('/v1/models'))?.data
  if (!Array.isArray(data)) throw new LocalModelsError(`${hostOf(url)} answered, but not as Ollama or an OpenAI-style server. Check the address.`)
  return checked(url, { ollama: false, models: data.map(openAiModel).filter((m) => m !== undefined) })
}

async function ollamaModels(machine: Machine, url: string, tags: any[], apiKey?: string): Promise<LocalModel[]> {
  // One that Ollama passes on to its own cloud (remote_host) isn't local: chats with it would leave the computer.
  const ids = tags.flatMap((m) => (m?.remote_host || m?.remote_model ? [] : [m?.name ?? m?.model])).filter(isModelName)
  const models: LocalModel[] = []
  for (let at = 0; at < ids.length; at += AT_ONCE) {
    const read = ids.slice(at, at + AT_ONCE).map(async (id) => {
      const show = await request(machine, `${url}/api/show`, apiKey, { model: id }).catch(() => 'unreachable' as const)
      return show === 'unreachable' || show.status !== 200 ? modelOf(id, true, undefined, undefined) : ollamaModel(id, json(show.body))
    })
    models.push(...(await Promise.all(read)).filter((m) => m !== undefined))
  }
  const loaded = await loadedContexts(machine, url, apiKey)
  return models.map((model) => {
    const gives = loaded.get(model.id)
    // context stays: it's what the model gets once the setting is right, and Check again isn't needed for it then.
    return gives !== undefined && gives < model.context ? { ...model, gives } : model
  })
}

// The context Ollama gave each model it has loaded now (/api/ps): the only sign of Ollama's own setting (4k on most Macs),
// which its OpenAI-style API ignores any request to raise. Nothing loaded, or an older Ollama, says nothing.
async function loadedContexts(machine: Machine, url: string, apiKey?: string) {
  const ps = await request(machine, `${url}/api/ps`, apiKey).catch(() => 'unreachable' as const)
  const loaded: unknown = ps === 'unreachable' || ps.status !== 200 ? undefined : json(ps.body)?.models
  const contexts = new Map<string, number>()
  for (const m of Array.isArray(loaded) ? loaded : []) {
    const context = positive(m?.context_length)
    if (context) contexts.set(String(m?.name ?? m?.model), context)
  }
  return contexts
}

// A server with nothing Kothar's agents can run is an error, not a save: no models, or none that can call tools.
function checked(url: string, read: ReadModels): ReadModels {
  if (!read.models.length)
    throw new LocalModelsError(
      read.ollama
        ? `No models yet. Run \`ollama pull ${SUGGESTED}\` in a terminal, then save again.`
        : `${hostOf(url)} has no models. Load one, then save again.`,
    )
  if (!read.models.some((m) => m.tools)) {
    const [first, ...more] = read.models.map((m) => m.id)
    const names = more.length ? `${first} and ${more.length} more` : first
    const pull = read.ollama ? ` Run \`ollama pull ${SUGGESTED}\` for one that can.` : ''
    throw new LocalModelsError(`${names} can't call tools, which agents need to read and edit files.${pull}`)
  }
  return read
}
