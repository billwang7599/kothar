// Adding servers to the user's own, whichever way they come: a paste, another app's setup, the catalog. One place saves
// a new server with its secrets apart, and says whether the user has it already.
import { serverFromDraft, type Draft } from './paste.ts'
import type { ServerConfig, ServerSecrets, Store } from './store.ts'

// A server that's the same as one the user has: the same address, or the same command and arguments.
export const sameServer = (a: Pick<ServerConfig, 'url' | 'command' | 'args'>, b: Pick<ServerConfig, 'url' | 'command' | 'args'>) =>
  a.url ? a.url.replace(/\/$/, '') === b.url?.replace(/\/$/, '') : !!a.command && a.command === b.command && (a.args ?? []).join('\0') === (b.args ?? []).join('\0')

/** Saves a new server, and its secrets in their own file if it has any. */
export function saveNew(store: Store, made: { server: ServerConfig; secrets?: ServerSecrets }) {
  store.add(made.server, made.secrets?.env || made.secrets?.headers ? made.secrets : undefined)
}

/** Adds a server read from a paste or another app, off unless `change` says otherwise. unset: the keys it still needs. */
export function addDraft(store: Store, draft: Draft, now: Date, change: Partial<Pick<ServerConfig, 'enabled' | 'publisher'>> = {}) {
  const made = serverFromDraft(draft, store.servers().map((server) => server.id), now)
  const server: ServerConfig = { ...made.server, ...change }
  saveNew(store, { server, secrets: made.secrets })
  return { server, unset: made.unset }
}
