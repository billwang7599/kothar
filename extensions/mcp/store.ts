// The user's MCP servers and their secrets, in the extension's own storage (<garage>/extensions/mcp/):
// - servers.json: each server's settings, with no secret in it;
// - secrets.json: API keys, tokens and sign-ins, by server, readable by the user only (0600), never logged, never
//   shown in full, and never passed to an engine: Kothar is the only MCP client, so they go to the server alone;
// - tools/<id>.json: the tools each server listed when Kothar last connected, so a session's tool list is ready at
//   once without starting every server.
// A servers or keys file that's damaged is moved aside and the user told, never written over (saved-files.ts).
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { oauthSecretValues } from './oauth.ts'
import { moveAside, openDamagedNotes, savedFile, writeWhole } from './saved-files.ts'
import { isRecord, readJson } from './util.ts'

export type Transport = 'stdio' | 'http' | 'sse'
// Who may call a server's tools without asking: nobody (ask each time), its read-only tools, or all of them.
export type Approval = 'ask' | 'reads' | 'all'
export type AuthKind = 'none' | 'token' | 'oauth'

export type ServerConfig = {
  // Letters, digits, - and _; the start of its tools' names (github__create_issue). Fixed once added.
  id: string
  name: string
  enabled: boolean
  transport: Transport
  // stdio: what to run, and plain environment variables. Secret ones are in secrets.json (secretEnv names them).
  command?: string
  args?: string[]
  env?: Record<string, string>
  secretEnv?: string[]
  // http and sse: where, and plain headers. Secret ones are in secrets.json (secretHeaders names them).
  url?: string
  headers?: Record<string, string>
  secretHeaders?: string[]
  approval: Approval
  // false: its MCP Apps pages don't show in chats (the call's text still does).
  apps?: boolean
  // On in every space, or only in these (space ids).
  spaces: 'all' | string[]
  // While on in every space: the spaces it was on in one by one, which it's on in again when every space goes off.
  picked?: string[]
  auth?: AuthKind
  // From the catalog, if picked there.
  catalogId?: string
  publisher?: string
  official?: boolean
  addedAt: string
}

export type ServerSecrets = { env?: Record<string, string>; headers?: Record<string, string>; oauth?: Record<string, unknown> }

export type CachedTool = {
  name: string
  description?: string
  inputSchema: { type: 'object'; [keyword: string]: unknown }
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string }
  // MCP Apps: the ui:// page its results show in, and who may call it ("model", the agent; "app", a page of its server).
  ui?: { resourceUri?: string; visibility?: ('model' | 'app')[] }
}

export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,19}$/

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

const strings = (value: unknown) =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
const stringList = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined)

// A server as saved, checked; one that can't be used is dropped.
export function checkedServer(value: unknown): ServerConfig | undefined {
  if (!isRecord(value)) return undefined
  const { id, name, transport } = value
  if (typeof id !== 'string' || !ID_PATTERN.test(id) || typeof name !== 'string') return undefined
  if (transport !== 'stdio' && transport !== 'http' && transport !== 'sse') return undefined
  if (transport === 'stdio' && (typeof value.command !== 'string' || !value.command.trim())) return undefined
  if (transport !== 'stdio' && (typeof value.url !== 'string' || !/^https?:\/\//.test(value.url))) return undefined
  const approval = value.approval === 'reads' || value.approval === 'all' ? value.approval : 'ask'
  const spaces = Array.isArray(value.spaces) ? (stringList(value.spaces) ?? []) : 'all'
  const auth = value.auth === 'token' || value.auth === 'oauth' ? value.auth : value.auth === 'none' ? 'none' : undefined
  return {
    id,
    name,
    enabled: value.enabled === true,
    transport,
    ...(transport === 'stdio'
      ? {
          command: value.command as string,
          args: stringList(value.args) ?? [],
          env: strings(value.env) ?? {},
          secretEnv: stringList(value.secretEnv) ?? [],
        }
      : { url: value.url as string, headers: strings(value.headers) ?? {}, secretHeaders: stringList(value.secretHeaders) ?? [] }),
    approval,
    spaces,
    ...(spaces === 'all' && Array.isArray(value.picked) && { picked: stringList(value.picked) ?? [] }),
    ...(auth && { auth }),
    ...(typeof value.catalogId === 'string' && { catalogId: value.catalogId }),
    ...(typeof value.publisher === 'string' && { publisher: value.publisher }),
    ...(typeof value.official === 'boolean' && { official: value.official }),
    ...(value.apps === false && { apps: false }),
    addedAt: typeof value.addedAt === 'string' ? value.addedAt : new Date(0).toISOString(),
  }
}

// Turning on in every space keeps the spaces picked one by one, and turning it off brings them back.
export function everySpace(server: ServerConfig): ServerConfig {
  if (server.spaces === 'all') return server
  return { ...server, spaces: 'all', ...(server.spaces.length && { picked: server.spaces }) }
}
export function pickedSpaces(server: ServerConfig): ServerConfig {
  const { picked, ...rest } = server
  return server.spaces === 'all' ? { ...rest, spaces: picked ?? [] } : rest
}

// Every secret value in the keys file.
const valuesIn = (saved: Record<string, unknown>) =>
  Object.values(saved)
    .filter(isRecord)
    .flatMap((one) => [
      ...Object.values(strings(one.env) ?? {}),
      // A Bearer token on its own too: a server may repeat it without the word.
      ...Object.values(strings(one.headers) ?? {}).flatMap((value) => [value, value.replace(/^Bearer\s+/i, '')]),
      ...oauthSecretValues(one.oauth),
    ])

export function openStore(dir: string) {
  const serversFile = join(dir, 'servers.json')
  const secretsFile = join(dir, 'secrets.json')
  const toolsFile = (id: string) => join(dir, 'tools', `${id}.json`)

  const notes = openDamagedNotes(dir)
  // The secrets of a keys file moved aside: a server already running may still say them, so they stay masked.
  const oldSecrets: string[] = []

  const serversSaved = savedFile(
    serversFile,
    'your MCP servers',
    (saved) => Array.isArray(saved.servers) || !Object.keys(saved).length,
    () => {
      // The keys go with their servers: they're no use without them, and a new server that got an old one's id would
      // be sent its keys.
      oldSecrets.push(...secretValues())
      const aside = moveAside(serversFile)
      if (!aside) return false
      const keys = existsSync(secretsFile) ? moveAside(secretsFile) : undefined
      notes.add(
        `Your list of MCP servers was damaged, so it's empty now. Add them again in Settings → MCP servers. The old list is kept as ${aside}${keys ? `, and its keys as ${keys}` : ''}.`,
      )
      return true
    },
  )
  const secretsSaved = savedFile(
    secretsFile,
    'your MCP servers’ keys',
    () => true,
    () => {
      oldSecrets.push(...valuesIn(secretsSaved.held()))
      const aside = moveAside(secretsFile)
      if (!aside) return false
      notes.add(`Your MCP servers’ keys and sign-ins were damaged, so your servers need them again, in Settings → MCP servers. The old file is kept as ${aside}, readable only by you.`)
      return true
    },
  )

  const serversIn = (saved: Record<string, unknown>): ServerConfig[] => {
    const list = Array.isArray(saved.servers) ? saved.servers : []
    const seen = new Set<string>()
    return list.flatMap((value) => {
      const server = checkedServer(value)
      if (!server || seen.has(server.id)) return []
      seen.add(server.id)
      return [server]
    })
  }
  const servers = () => serversIn(serversSaved.read())
  const saveServers = (list: ServerConfig[]) => writeWhole(serversFile, json({ servers: list }), { flush: true })

  const secrets = (id: string): ServerSecrets => {
    const saved = secretsSaved.read()[id]
    if (!isRecord(saved)) return {}
    return {
      ...(strings(saved.env) && { env: strings(saved.env) }),
      ...(strings(saved.headers) && { headers: strings(saved.headers) }),
      ...(isRecord(saved.oauth) && { oauth: saved.oauth }),
    }
  }
  const saveSecrets = (all: Record<string, unknown>) => writeWhole(secretsFile, json(all), { mode: 0o600, flush: true })
  const setSecrets = (id: string, change: ServerSecrets) => {
    const all = secretsSaved.change()
    saveSecrets({ ...all, [id]: { ...(isRecord(all[id]) && all[id]), ...change } })
  }
  // Saves the list and the one server's keys it goes with, all of them (none: any it had go), or neither. The keys go
  // first, so no server is ever in the list without its own; if the list can't be saved after them, the old ones go back.
  const saveWithKeys = (list: ServerConfig[], id: string, keys?: ServerSecrets) => {
    const before = secretsSaved.change()
    const { [id]: old, ...others } = before
    const changes = old !== undefined || keys !== undefined
    if (changes) saveSecrets(keys ? { ...others, [id]: keys } : others)
    try {
      saveServers(list)
    } catch (error) {
      try {
        if (changes) saveSecrets(before)
      } catch {
        // The disk takes nothing now. Keys left without a server are never used: add replaces them.
      }
      throw error
    }
  }
  const secretValues = () => [...valuesIn(secretsSaved.read()), ...oldSecrets]

  return {
    dir,
    servers,
    server: (id: string) => servers().find((server) => server.id === id),
    // Adds the server, or replaces the one with its id.
    put(server: ServerConfig) {
      const list = serversIn(serversSaved.change())
      const at = list.findIndex((s) => s.id === server.id)
      if (at === -1) list.push(server)
      else list[at] = server
      saveServers(list)
    },
    // Adds a new server with its keys, and only those: any left under its id were another server's.
    add(server: ServerConfig, keys?: ServerSecrets) {
      const list = serversIn(serversSaved.change())
      if (list.some((s) => s.id === server.id)) throw new Error(`There's already a server with the id ${server.id}, so nothing was changed. Try again.`)
      saveWithKeys([...list, server], server.id, keys)
    },
    remove(id: string) {
      saveWithKeys(serversIn(serversSaved.change()).filter((server) => server.id !== id), id)
    },
    secrets,
    setSecrets,
    // Every secret value, for masking anything shown or recorded.
    secretValues,
    // What to tell the user about files moved aside.
    damaged: notes,
    // Reads both files, so a damaged one is found; whether either can't be read just now.
    unreadable: () => [serversSaved, secretsSaved].map((saved) => saved.unreadable()).some(Boolean),
    tools(id: string): { at: string; tools: CachedTool[] } | undefined {
      const saved = readJson(toolsFile(id))
      if (!isRecord(saved) || !Array.isArray(saved.tools) || typeof saved.at !== 'string') return undefined
      return { at: saved.at, tools: saved.tools.filter(isTool) }
    },
    setTools: (id: string, tools: CachedTool[], at: string) => writeWhole(toolsFile(id), json({ at, tools }), { flush: false }),
  }
}

export type Store = ReturnType<typeof openStore>

const isTool = (value: unknown): value is CachedTool =>
  isRecord(value) && typeof value.name === 'string' && isRecord(value.inputSchema) && value.inputSchema.type === 'object'

// Any secret in text, replaced by [secret]. Short values (under 4 characters) aren't secrets worth the false matches.
export function masked(text: string, secrets: string[]) {
  let out = text
  for (const secret of [...new Set(secrets)].filter((s) => s.length >= 4).sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[secret]')
  }
  return out
}

// A secret as the Settings page shows it: its last 4 characters at most.
export const hint = (secret: string | undefined) => (!secret ? '' : secret.length <= 8 ? '••••' : `••••${secret.slice(-4)}`)
