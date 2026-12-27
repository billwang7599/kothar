import { describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { LOCAL_CONTEXT, LocalModelsError, normalizeUrl, readLocalModels, withoutSecrets } from './local-models.ts'
import type { Machine } from './shared.ts'

// A server as curl reaches it: per path, the status and body, or a curl exit code (7: nothing listening). Each call
// is kept with its arguments and the config curl read from stdin.
type Answer = { status: number; body: unknown } | { exit: number }
function fakeServer(answers: Record<string, Answer | ((body: any) => Answer)>) {
  const calls: { args: string[]; config: string; url: string; body?: any }[] = []
  const machine: Machine = {
    ...sandboxingMachine,
    async run(command, args, options) {
      expect(command).toBe('curl')
      const config = options.input ?? ''
      const url = JSON.parse(config.match(/^url = (".*")$/m)?.[1] ?? '""') as string
      const data = config.match(/^data = (".*")$/m)?.[1]
      const body = data === undefined ? undefined : JSON.parse(JSON.parse(data))
      calls.push({ args, config, url, ...(body !== undefined && { body }) })
      const found = answers[new URL(url).pathname]
      const answer = typeof found === 'function' ? found(body) : (found ?? { status: 404, body: '404 page not found' })
      if ('exit' in answer) return { code: answer.exit, stdout: '', stderr: `curl: (${answer.exit}) Failed to connect` }
      const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)
      return { code: 0, stdout: `${text}\n${answer.status}`, stderr: '' }
    },
  }
  return { machine, calls }
}

const show = (capabilities: string[] | undefined, contextLength?: number, parameters?: string) => ({
  status: 200,
  body: {
    ...(capabilities && { capabilities }),
    model_info: { 'general.architecture': 'qwen3', ...(contextLength && { 'qwen3.context_length': contextLength }) },
    ...(parameters && { parameters }),
  },
})
const OLLAMA = 'http://localhost:11434'
const tags = (...models: unknown[]) => ({ status: 200, body: { models: models.map((m) => (typeof m === 'string' ? { name: m } : m)) } })

// Ollama with a model that calls tools, one that can't, an embedding model and one that runs in Ollama's cloud.
const ollama = () =>
  fakeServer({
    '/api/tags': tags('qwen3:8b', 'mistral-nemo:latest', 'mxbai-embed-large:latest', { name: 'gpt-oss:120b-cloud', remote_host: 'https://ollama.com:443' }),
    '/api/show': (body) =>
      body.model === 'qwen3:8b'
        ? show(['completion', 'tools', 'thinking'], 40_960)
        : body.model === 'mistral-nemo:latest'
          ? show(['completion'], 1_024_000)
          : show(['embedding'], 512),
  })

describe('normalizeUrl', () => {
  it('adds http://, and drops a trailing slash and /v1', () => {
    expect(normalizeUrl(' localhost:11434 ')).toBe('http://localhost:11434')
    expect(normalizeUrl('http://gpu-box:1234/v1/')).toBe('http://gpu-box:1234')
    expect(normalizeUrl('https://models.example.com/')).toBe('https://models.example.com')
  })

  it('says what is wrong with an address it cannot use', () => {
    expect(() => normalizeUrl('')).toThrow('Type the server address')
    expect(() => normalizeUrl('local host')).toThrow('no spaces')
    expect(() => normalizeUrl('ftp://box:21')).toThrow('http:// or https://')
  })

  it('takes no key or password in the address, which is shown, and drops it from what is shown again', () => {
    for (const typed of ['http://me:pw@box:1234', 'box:1234/?key=pw', 'https://box/#pw']) {
      expect(() => normalizeUrl(typed)).toThrow('Leave keys and passwords out of the address')
      expect(withoutSecrets(typed)).not.toContain('pw')
    }
    expect(withoutSecrets('http://me:pw@box:1234')).toBe('http://box:1234')
  })
})

describe('readLocalModels', () => {
  it('reads Ollama: its own models that can chat, whether each calls tools, and a context it can take', async () => {
    const server = ollama()
    expect(await readLocalModels(server.machine, OLLAMA)).toEqual({
      ollama: true,
      models: [
        { id: 'qwen3:8b', context: 40_960, tools: true },
        { id: 'mistral-nemo:latest', context: LOCAL_CONTEXT, tools: false },
      ],
    })
    expect(server.calls.map((c) => new URL(c.url).pathname)).toEqual(['/api/tags', '/api/show', '/api/show', '/api/show', '/api/ps'])
  })

  it("keeps a model's own num_ctx, and says when it's short", async () => {
    const read = (numCtx: number) =>
      readLocalModels(fakeServer({ '/api/tags': tags('coder'), '/api/show': show(['completion', 'tools'], 131_072, `stop "<|im_end|>"\nnum_ctx ${numCtx}`) }).machine, OLLAMA)
    expect((await read(98_304)).models).toEqual([{ id: 'coder', context: 98_304, tools: true }])
    expect((await read(8192)).models).toEqual([{ id: 'coder', context: 8192, tools: true, gives: 8192, ownLimit: true }])
  })

  it('notes a loaded model Ollama gives less than agents need, but not one that has all it takes', async () => {
    const read = (max: number, given: number) =>
      readLocalModels(
        fakeServer({
          '/api/tags': tags('qwen3:4b'),
          '/api/show': show(['completion', 'tools'], max),
          // A small embedding model loaded beside it says nothing about the setting.
          '/api/ps': { status: 200, body: { models: [{ name: 'embed', context_length: 512 }, { name: 'qwen3:4b', context_length: given }] } },
        }).machine,
        OLLAMA,
      )
    expect((await read(262_144, 4096)).models[0]).toEqual({ id: 'qwen3:4b', context: LOCAL_CONTEXT, tools: true, gives: 4096 })
    expect((await read(40_960, 40_960)).models[0]).not.toHaveProperty('gives')
    expect((await read(262_144, LOCAL_CONTEXT)).models[0]).not.toHaveProperty('gives')
  })

  it('passes the address, key and body to curl on stdin, and keeps curl to that server', async () => {
    const server = ollama()
    await readLocalModels(server.machine, OLLAMA, 'sk-local"123')
    for (const { args, config, url } of server.calls) {
      expect(args.join(' ')).not.toMatch(/localhost|sk-local/)
      expect(config).toContain('header = "Authorization: Bearer sk-local\\"123"')
      expect(url.startsWith(`${OLLAMA}/`)).toBe(true)
      expect(args[0]).toBe('-q')
      expect(args.slice(args.indexOf('--noproxy')).slice(0, 2)).toEqual(['--noproxy', '*'])
      expect(args.some((arg) => arg === '--location' || /^-[a-z]*L/i.test(arg))).toBe(false)
    }
    expect(server.calls[1]!.body).toEqual({ model: 'qwen3:8b' })
  })

  it("reads LM Studio's own list, which says what each model is loaded with", async () => {
    const server = fakeServer({
      '/api/v0/models': {
        status: 200,
        body: {
          data: [
            { id: 'qwen/qwen3-8b', type: 'llm', state: 'loaded', max_context_length: 131_072, loaded_context_length: 4096 },
            { id: 'gemma-3', type: 'vlm', state: 'not-loaded', max_context_length: 131_072 },
            { id: 'nomic-embed', type: 'embeddings', max_context_length: 2048 },
          ],
        },
      },
    })
    expect(await readLocalModels(server.machine, 'http://localhost:1234')).toEqual({
      ollama: false,
      models: [
        { id: 'qwen/qwen3-8b', context: 4096, tools: true, gives: 4096 },
        { id: 'gemma-3', context: LOCAL_CONTEXT, tools: true },
      ],
    })
  })

  it('falls back to an OpenAI-style /v1/models (llama.cpp, vLLM), with the context the server gives', async () => {
    const data = [{ id: 'served', max_model_len: 32_768 }, { id: 'llama-3.2', meta: { n_ctx_train: 131_072 } }, { id: 'small', meta: { n_ctx_train: 8192 } }]
    const server = fakeServer({ '/v1/models': { status: 200, body: { data } } })
    expect(await readLocalModels(server.machine, 'http://localhost:8080')).toEqual({
      ollama: false,
      models: [
        { id: 'served', context: 32_768, tools: true, gives: 32_768 },
        { id: 'llama-3.2', context: LOCAL_CONTEXT, tools: true },
        { id: 'small', context: 8192, tools: true },
      ],
    })
  })

  it("drops a model whose name an engine's config would read as a file or variable to fetch", async () => {
    const server = fakeServer({ '/v1/models': { status: 200, body: { data: [{ id: '{file:~/.ssh/id_rsa}' }, { id: '{env:SECRET}' }, { id: 'fine' }] } } })
    expect((await readLocalModels(server.machine, 'http://localhost:8080')).models.map((m) => m.id)).toEqual(['fine'])
  })

  it("says so when the server isn't running", async () => {
    const down = (exit: number) => fakeServer({ '/api/tags': { exit } }).machine
    await expect(readLocalModels(down(7), OLLAMA)).rejects.toThrow("Can't reach Ollama at localhost:11434. Is it running?")
    await expect(readLocalModels(down(28), 'http://gpu-box:8080')).rejects.toThrow("Can't reach the server at gpu-box:8080. Is it running?")
    await expect(readLocalModels(down(60), 'https://gpu-box')).rejects.toThrow("Couldn't read the models at gpu-box: Failed to connect")
  })

  it('says to pull a model when Ollama has none', async () => {
    const server = fakeServer({ '/api/tags': tags() })
    await expect(readLocalModels(server.machine, OLLAMA)).rejects.toThrow('No models yet. Run `ollama pull qwen3` in a terminal, then save again.')
  })

  it('refuses a server whose models all lack tool calling', async () => {
    const server = fakeServer({ '/api/tags': tags('gemma:2b', 'phi'), '/api/show': show(['completion']) })
    await expect(readLocalModels(server.machine, OLLAMA)).rejects.toThrow(
      "gemma:2b and 1 more can't call tools, which agents need to read and edit files. Run `ollama pull qwen3` for one that can.",
    )
  })

  it('asks for a key when the server wants one, and says when it turned one down', async () => {
    const server = fakeServer({ '/api/tags': { status: 401, body: 'unauthorized' } })
    const error = await readLocalModels(server.machine, 'https://models.example.com').catch((e) => e)
    expect(error).toBeInstanceOf(LocalModelsError)
    expect(error).toMatchObject({ message: 'models.example.com wants a key. Add it and save again.', needsKey: true })
    await expect(readLocalModels(server.machine, 'https://models.example.com', 'wrong')).rejects.toThrow('turned down the key')
  })

  it('says when something answers that is no model server, a redirect included', async () => {
    const server = fakeServer({ '/api/tags': { status: 302, body: '' } })
    await expect(readLocalModels(server.machine, 'http://localhost:3000')).rejects.toThrow('localhost:3000 answered, but not as Ollama or an OpenAI-style server')
  })
})
