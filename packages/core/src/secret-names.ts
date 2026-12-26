import { join } from 'node:path'
import { escapeRegExp } from './util.ts'

// What counts as a login or a key, once. Two checks read it: whether a path is one (read-only.ts isSecret), and whether
// a command's text names one, for commands Kothar runs without parsing (namesSecret). They had a list each and
// disagreed. A script can still build a name out of pieces; the aim is that the two agree, not that text is a wall.

// In the user's home folder: a file, or a folder with everything in it.
const HOME_LOGINS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.config/gh',
  '.config/gcloud',
  '.azure',
  '.kube',
  '.docker/config.json',
  'Library/Keychains',
  '.netrc',
  '.git-credentials',
  '.npmrc',
  '.pypirc',
  '.claude/.credentials.json',
  '.pi/agent/auth.json',
]
// Engines' own logins that only ask. Never made read only like the others (lockedPathsOf): the engine's session, in the
// same sandbox, saves a refreshed login there, and a refresh that can't be saved signs the user out. pi's models.json is
// a settings file the user may want edited, but a provider's API key can be written in it.
const ENGINE_LOGINS = [
  '.codex/auth.json',
  '.local/share/opencode/auth.json',
  '.local/share/opencode/mcp-auth.json',
  '.gemini/oauth_creds.json',
  '.pi/agent/models.json',
]
// In Kothar's main folder: saved accounts; the CLI's token, by its folder and by the link to it (cli-access.ts); and
// sessions' keys. A sandboxed agent can't read the last three at all (kept-paths.ts); one outside a sandbox asks first.
const ACCOUNTS = 'accounts'
const MAIN_FOLDER_SECRETS = [ACCOUNTS, 'private', 'cli.json', 'session-keys']

/** Every login and key with a place of its own, as absolute paths: reading one asks. */
export const secretPathsOf = (home: string, garage: string) => [
  ...[...HOME_LOGINS, ...ENGINE_LOGINS].map((path) => join(home, path)),
  ...MAIN_FOLDER_SECRETS.map((name) => join(garage, name)),
]

/** Those a sandbox also keeps read only when a folder edited in place holds them (folder-modes.ts placeAccess). */
export const lockedPathsOf = (home: string, garage: string) => [...HOME_LOGINS.map((path) => join(home, path)), join(garage, ACCOUNTS)]

// The same logins and keys as an engine's own run reaches them: through the folder its launch script makes in the temp
// folder (adapters/*.ts LAUNCH: kothar-opencode.Ab12Cd), which links them in, or through a variable that names a folder
// of keys and that the commands an agent runs inherit. Written from that folder; a new link in one goes here too.
const RUN = '<run>'
const RUN_LOGINS = [
  // OpenCode. local-key: a local model server's.
  `${RUN}/data/opencode/auth.json`,
  `${RUN}/data/opencode/mcp-auth.json`,
  `${RUN}/config/opencode/local-key`,
  // Codex and pi; models.json is pi's.
  `${RUN}/auth.json`,
  `${RUN}/models.json`,
]
// Codex's and pi's folder is made in the session's key folder, so Kothar's own token is in and beside it.
const VARIABLE_LOGINS = [
  '<codex>/auth.json',
  '<codex>/config.toml',
  '<codex>/../token',
  '<pi>/auth.json',
  '<pi>/models.json',
  '<pi>/mcp.json',
  '<pi>/../token',
  '<claude>/api-key',
  '<claude>/.claude.json',
  '<claude>/.credentials.json',
]
// The XDG ones too: OpenCode's run has them point into its folder, and OpenCode's login is there wherever they point.
const RUN_VARIABLES = new Map([
  ['kothar_opencode_dir', RUN],
  ['xdg_data_home', `${RUN}/data`],
  ['xdg_config_home', `${RUN}/config`],
  ['codex_home', '<codex>'],
  ['pi_coding_agent_dir', '<pi>'],
  ['claude_config_dir', '<claude>'],
])
// $NAME, ${NAME} or ${NAME:-default} before a slash.
const VARIABLE = /\$(?:(\w+)|\{(\w+)(?::?-(?:[^\s{}]|\{[^\s{}]*\})*)?\})(?=\/)/g
const RUN_NAMES = ['kothar-opencode.', 'kothar-codex.', 'kothar-pi.']
const RUN_FOLDER = /^(?:.*\/)?kothar-(?:opencode|codex|pi)\.[a-z0-9]{6}(?=\/|$)/
// A run folder in a command, by its name or by a wildcard that could match one (kothar-opencode.*, kothar-o*).
const RUN_IN_TEXT = /(?<![\w.-])(kothar-[\w.]*)([*?[][^\s/]{0,64})?(?=\/)/g
const isRunName = (start: string, wild: string | undefined) =>
  wild === undefined ? RUN_FOLDER.test(start) : RUN_NAMES.some((name) => name.startsWith(start) || start.startsWith(name))

/** The logins in the run folder this path is in, or is, as absolute paths; none for any other path. Folded, both ways. */
export const runLoginsAt = (path: string) => {
  const folder = RUN_FOLDER.exec(path)?.[0]
  return folder === undefined ? [] : RUN_LOGINS.map((login) => folder + login.slice(RUN.length))
}

// Whether a command's text, folded and without its quotes, names one of those, whole or up to a wildcard.
const namesRunLogin = (text: string) => {
  const written = text
    .replace(VARIABLE, (whole, bare?: string, braced?: string) => RUN_VARIABLES.get(bare ?? braced ?? '') ?? whole)
    .replace(RUN_IN_TEXT, (whole, start: string, wild?: string) => (isRunName(start, wild) ? RUN : whole))
  const logins = [...RUN_LOGINS, ...VARIABLE_LOGINS]
  // Not auth.json.lock, but a sentence's full stop may follow.
  return logins.some((login) => new RegExp(`${escapeRegExp(login)}(?![\\w-]|\\.\\w)`).test(written)) || globStartsSecret(written, logins)
}

const SSH_KEYS = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519']
/** Files with these names ask wherever they are, and always. */
export const KEY_NAMES = [...SSH_KEYS.flatMap((name) => [name, `${name}_sk`]), '.credentials.json']
// How much of a key's name a wildcard has to follow to ask: id_rsa* does, id* is too ordinary.
const KEY_STARTS = [...SSH_KEYS, '.credentials']
// .env files are kept apart: the "Let commands use .env files without asking" switch (envFiles) lets them through.
const ENV_NAME = /^\.env(?:\..+)?$/
const NOT_SECRET_NAME = /^\.env\.(?:example|sample|template|dist)$/

// Mac disks usually ignore capitals, so names are compared folded. Upper case first: it folds letters such as ß too.
export const fold = (text: string) => text.toUpperCase().toLowerCase()

/** Whether a file or folder of this name is a key or, unless envFiles lets those through, a .env file. */
export const isSecretName = (name: string, envFiles = false) =>
  KEY_NAMES.includes(fold(name)) || (!envFiles && ENV_NAME.test(fold(name)) && !NOT_SECRET_NAME.test(name))

/**
 * Whether a name with a wildcard points at a key or, unless envFiles lets those through, a .env file: by the text before
 * its first wildcard alone, so `.env*` and `id_rsa*` do, and `.e*`, `id*`, `.envrc*` and `id_rsa.pub*` don't.
 */
export const globNamesSecret = (name: string, envFiles = false) => {
  const wild = name.search(/[*?[]/)
  if (wild < 0) return false
  const start = fold(name.slice(0, wild)).replace(/\.$/, '')
  if (!envFiles && (start === '.env' || start.startsWith('.env.'))) return true
  return KEY_STARTS.some((key) => start.startsWith(key)) && KEY_NAMES.some((key) => key.startsWith(start))
}

/**
 * Whether a wildcard in a path or a command's text follows the start of a login's own path: `~/.codex/auth*`,
 * `~/.docker/c*`. It takes a letter of the path's last name, so `~/.codex/*`, `~/*` and `~/.*` don't count. All folded,
 * with home written out.
 */
export const globStartsSecret = (text: string, secrets: string[]) =>
  secrets.some((secret) => {
    const cut = secret.lastIndexOf('/') + 1
    const name = secret.slice(cut)
    return text.split(secret.slice(0, cut)).slice(1).some((after) => {
      const start = /^([^*?[]*)[*?[]/.exec(after)?.[1]
      return !!start && start !== '.' && name.startsWith(start)
    })
  })

// The names a command's text holds: what follows a space, a quote or a sign that can stand before a path (`<.env`,
// `@.env`, `HEAD:.env`, `{.env,x}`), up to one that ends it. Not after `)`, `]` or `}`, where .env is a property in code.
const NAMES = /(?<=^|[\s'"`=/<>:@{,])[^\s'"`=/<>:@{,;|&()}]+/g

/** Whether a command's text names a login or key: one of `secrets` (secretPathsOf) or RUN_LOGINS, whole or up to a wildcard, or a file isSecretName or globNamesSecret names. */
export function namesSecret(command: string, { home, secrets, envFiles }: { home: string; secrets: string[]; envFiles?: boolean }): boolean {
  // A space in a path may be written escaped (Library/Application\ Support).
  const text = command.replaceAll('\\ ', ' ')
  // A sentence's full stop isn't part of the name.
  if (text.match(NAMES)?.some((name) => isSecretName(name.replace(/\.$/, ''), envFiles) || globNamesSecret(name, envFiles))) return true
  const folded = fold(text)
  const places = secrets.map(fold)
  if (places.some((secret) => folded.includes(secret))) return true
  // Quotes may end anywhere before a wildcard ("$HOME/.codex/auth"*), so they're dropped.
  const unquoted = folded.replace(/['"]/g, '')
  if (namesRunLogin(unquoted)) return true
  const written = unquoted.replace(/(?:~|\$home|\$\{home\})(?=\/)/g, () => fold(home))
  if (globStartsSecret(written, places)) return true
  // The same places from home, as a shell writes it: ~/x, $HOME/x, ${HOME}/x, "$HOME"/x.
  const inHome = secrets.flatMap((secret) => (secret.startsWith(`${home}/`) ? [escapeRegExp(fold(secret.slice(home.length + 1)))] : []))
  return inHome.length > 0 && new RegExp(`(?:~|\\$home|\\$\\{home\\})["']?/["']?(?:${inHome.join('|')})(?![\\w.-])`).test(folded)
}
