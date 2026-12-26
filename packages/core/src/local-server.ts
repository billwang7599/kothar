// The local model server the user added for an engine (Settings → Engines → Accounts → Local models), one per engine: what
// was read from it when they clicked Save or Check again (local-models.ts), kept in the engine's accounts folder.
//
// local-models.json has the address and models, never the key: that's in a file of its own beside it (0600), which agents
// ask before reading like the rest of accounts/ (secret-names.ts). The engine is handed that file's path, so the key is
// in no process's environment or arguments. Each key gets a new file, named in the JSON: the JSON's rename changes
// address and key together, and a crash in between can't pair a key with another server.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSavedJson, removeSaved, saveJson } from './damaged-file.ts'
import { LocalModelsError, normalizeUrl, readLocalModels, withoutSecrets, type ReadModels } from './local-models.ts'
import type { LocalModel, LocalModels, LocalModelsState, Machine } from './shared.ts'
import { isRecord, messageOf } from './util.ts'

const FILE = 'local-models.json'
const KEY_FILE = /^local-key-[0-9a-f]+$/

type Saved = ReadModels & { url: string; key?: string }

const count = (value: unknown) => (typeof value === 'number' && value > 0 ? value : undefined)

const modelsIn = (list: unknown[]): LocalModel[] =>
  list.filter(isRecord).flatMap((m) => {
    const context = count(m.context)
    const gives = count(m.gives)
    if (typeof m.id !== 'string' || !m.id || !context) return []
    return [{ id: m.id, context, tools: m.tools !== false, ...(gives && { gives }), ...(m.ownLimit === true && { ownLimit: true as const }) }]
  })

const savedOf = (value: unknown): Saved | undefined => {
  if (!isRecord(value) || typeof value.url !== 'string' || !Array.isArray(value.models)) return undefined
  const key = typeof value.key === 'string' && KEY_FILE.test(value.key) && { key: value.key }
  return { url: value.url, ollama: value.ollama === true, models: modelsIn(value.models), ...key }
}

/** What Settings shows of a saved server: that it has a key, never the key. */
function stateOf(saved: Saved | undefined): LocalModelsState {
  if (!saved) return { models: [] }
  const usable = saved.models.filter((m) => m.tools)
  const noTools = saved.models.filter((m) => !m.tools).map((m) => m.id)
  const [short] = usable.filter((m) => m.gives !== undefined).sort((a, b) => a.gives! - b.gives!)
  return {
    url: saved.url,
    saved: true,
    ...(saved.ollama && { ollama: true as const }),
    models: usable.map((m) => m.id),
    ...(noTools.length && { noTools }),
    ...(saved.key && { key: true as const }),
    ...(short && { short: { model: short.id, tokens: short.gives!, ...(short.ownLimit && { ownLimit: true as const }) } }),
  }
}

/** dir: the engine's accounts folder. changed: what Settings shows changed; models: whether the engine's models did too. */
export function openLocalServer({ dir, machine, changed }: { dir: string; machine: Machine; changed: (state: LocalModelsState, models: boolean) => void }) {
  const file = join(dir, FILE)
  const read = readSavedJson(file, savedOf)
  let saved = read.is === 'read' ? read.value : undefined
  let state: LocalModelsState =
    read.is === 'damaged' || read.is === 'unreadable' ? { models: [], error: "Kothar couldn't read the saved server. Add it again." } : stateOf(saved)
  // The check running now, if any: a newer one, or Remove, wins.
  let check: object | undefined

  const show = (next: LocalModelsState, models = false) => {
    state = next
    changed(next, models)
  }
  const keyPath = (of = saved) => (of?.key && existsSync(join(dir, of.key)) ? join(dir, of.key) : undefined)
  const dropKeys = (except?: string) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) if (KEY_FILE.test(name) && name !== except) rmSync(join(dir, name), { force: true })
  }
  const keep = (url: string, models: ReadModels, apiKey?: string) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const now = keyPath()
    const same = apiKey !== undefined && now !== undefined && readFileSync(now, 'utf8') === apiKey
    const key = apiKey === undefined ? undefined : same ? saved!.key : `local-key-${randomBytes(6).toString('hex')}`
    try {
      if (key && !same) writeFileSync(join(dir, key), apiKey!, { mode: 0o600 })
      const next: Saved = { url, ...models, ...(key && { key }) }
      saveJson(file, next)
      saved = next
    } finally {
      dropKeys(saved?.key)
    }
  }

  return {
    state: () => state,
    /** What a session gets (SessionOptions.localModels). */
    session(): LocalModels | undefined {
      const keyFile = keyPath()
      return saved && { url: saved.url, models: saved.models, ...(keyFile && { keyFile }) }
    },
    /**
     * Reads the server at the typed address now and saves it if it has models agents can run; until then, and if it fails,
     * what was saved stays. No key typed: the saved one, but only for the very address it was saved with.
     */
    save(typedUrl: string, typedKey?: string) {
      const fail = (error: unknown, url: string) => {
        const needsKey = error instanceof LocalModelsError && error.needsKey && { needsKey: true as const }
        show({ ...stateOf(saved), ...(!saved && { url }), error: messageOf(error), ...needsKey })
      }
      check = undefined
      let url: string
      const typed = typedKey?.trim()
      try {
        url = normalizeUrl(typedUrl)
        if (typed && /\s/.test(typed)) throw new LocalModelsError('A key has no spaces or line breaks', true)
      } catch (error) {
        return fail(error, withoutSecrets(typedUrl))
      }
      const savedKey = saved?.url === url ? keyPath() : undefined
      const apiKey = typed || (savedKey && readFileSync(savedKey, 'utf8'))
      const mine = {}
      check = mine
      // What the last check said stays on screen until this one is done.
      show({ ...state, url, checking: true })
      void readLocalModels(machine, url, apiKey)
        .then((models) => {
          if (check !== mine) return
          keep(url, models, apiKey)
          show(stateOf(saved), true)
        })
        .catch((error) => {
          if (check === mine) fail(error, url)
        })
    },
    remove() {
      check = undefined
      removeSaved(file)
      const had = saved !== undefined
      saved = undefined
      dropKeys()
      show(stateOf(undefined), had)
    },
  }
}

export type LocalServer = ReturnType<typeof openLocalServer>
