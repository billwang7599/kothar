// Share: a server the user added themselves, as a server.json anyone can add (the format Kothar's core checks in
// server-file.ts, and the Marketplace lists). Nothing secret goes in it: saved keys and tokens, environment values and
// headers that look secret, arguments that carry a key, and folders and files on this Mac (under the home folder or a
// temporary one) are left out, and a command written as a full path becomes its name alone. One key becomes the
// file's sign-in field, so whoever adds the server types their own. Making the file sends nothing anywhere; the user
// saves or copies it.
import { secretName } from './paste.ts'
import type { ServerConfig, ServerSecrets } from './store.ts'

export type SharedFile = {
  id: string
  name: string
  version: string
  author: string
  description: string
  server: { command: string; args?: string[]; env?: Record<string, string>; folders?: true } | { url: string; transport?: 'sse' }
  signIn: { kind: 'none' } | { kind: 'oauth' } | { kind: 'apiKey'; label: string; env?: string; header?: string; prefix?: string }
}

export type Shared = {
  file: SharedFile
  // The key that became the sign-in field, by name.
  key?: string
  // Anything else left out, in plain words ("OTHER_TOKEN", "2 folders on your Mac").
  left: string[]
}

// Values that are keys whatever they're called: known token shapes, or a long run of letters and digits mixed.
const KNOWN_TOKEN = /^(?:Bearer\s+)?(?:sk-|sk_|pk_|rk_|ghp_|gho_|ghs_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza|ya29\.|npm_|hf_|lin_api_)/
export function looksSecret(value: string) {
  const bare = value.trim().replace(/^Bearer\s+/i, '')
  if (KNOWN_TOKEN.test(value.trim()) || KNOWN_TOKEN.test(bare)) return true
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bare)) return true
  if (bare.length < 24 || /^[./~]|:\/\//.test(bare)) return false
  // Words joined by dashes (server-memory-2-preview) are a name, not a key.
  if (/^[a-z0-9-]+$/.test(bare) && bare.includes('-') && bare.split('-').every((part) => part.length < 16)) return false
  return /^[A-Za-z0-9_\-+/=.]+$/.test(bare) && /\d/.test(bare) && /[A-Za-z]/.test(bare)
}

// A flag whose value is a key: --api-key, --token, --password, -k is too short to guess.
const secretFlag = (arg: string) => /^--?[\w-]*(?:key|token|secret|password|passwd|auth|credential)[\w-]*$/i.test(arg)

// What the sign-in field asks for, from the variable or header it fills.
export function keyLabel(name: string) {
  if (/token|authorization/i.test(name)) return 'Access token'
  if (/password|passwd/i.test(name)) return 'Password'
  if (/key/i.test(name)) return 'API key'
  return 'Key'
}

// The key's name inside a sentence: "your API key", "your access token".
export const keyWords = (label: string) => (/^[A-Z]{2,}/.test(label) ? label : label.toLowerCase())

// Marketplace ids are lowercase letters, digits and dashes, starting and ending with a letter or digit.
const fileId = (id: string) => id.toLowerCase().replace(/_/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+|-+$/g, '') || 'server'
// A name of 40 characters at most, cut between words.
function fileName(name: string) {
  const clean = name.trim().replace(/\s+/g, ' ')
  if (clean.length <= 40) return clean
  const cut = clean.slice(0, 41).replace(/\s+\S*$/, '')
  return cut || clean.slice(0, 40)
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

// Temporary folders: one at the start of a value, or inside one (--script=/tmp/x.mjs).
const TEMP = /^(?:\/private)?\/(?:tmp|var\/folders)(?:\/|$)/
const TEMP_INSIDE = /(?:^|[=:,\s])(?:\/private)?\/(?:tmp|var\/folders)\//
// A path to a file rather than a folder: its last part has an extension (server.mjs, main.py).
const isFile = (path: string) => /\.[A-Za-z0-9]{1,8}$/.test(path.replace(/\/+$/, '').split('/').pop() ?? '')
const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path

export function shareFile(
  server: ServerConfig,
  given: { description: string; author: string; secrets: ServerSecrets; home: string },
): Shared {
  const left: string[] = []
  // A path on this Mac: under the home folder, written with ~, or in a temporary folder (/tmp, /var/folders), none of
  // which anyone else has. With no home folder known, only ~ and the temporary folders count.
  const home = given.home.replace(/\/+$/, '')
  const onThisMac = (value: string) =>
    value === '~' || value.startsWith('~/') || TEMP.test(value) || (!!home && (value === home || value.startsWith(`${home}/`)))
  const mentionsHome = (value: string) => (!!home && value.includes(home)) || TEMP_INSIDE.test(value)
  const base = {
    id: fileId(server.id),
    name: fileName(server.name),
    version: '1.0.0',
    author: given.author.trim(),
    description: given.description.trim().replace(/\s+/g, ' '),
  }
  if (server.transport === 'stdio') {
    // Keys: the ones Kothar keeps secret, and any plain one that's named or shaped like a key.
    const plain: Record<string, string> = {}
    const keys = [...(server.secretEnv ?? [])]
    for (const [name, value] of Object.entries(server.env ?? {})) {
      if (secretName(name) || looksSecret(value)) keys.push(name)
      else if (mentionsHome(value)) left.push(name)
      else plain[name] = value
    }
    // Arguments: a key, or a flag's value that is one, folders on this Mac (whoever adds it picks their own), and files
    // on this Mac, which nobody else has (named in what's left out, so the user sees the file won't run as it is).
    const args: string[] = []
    const files: string[] = []
    let folders = 0
    let keyArgs = 0
    const raw = server.args ?? []
    for (let i = 0; i < raw.length; i++) {
      const arg = raw[i]!
      const [flag, inline] = arg.startsWith('-') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined]
      if (secretFlag(flag) && (inline !== undefined || (raw[i + 1] !== undefined && !raw[i + 1]!.startsWith('-')))) {
        if (inline === undefined) i++
        keyArgs++
      } else if (looksSecret(arg)) keyArgs++
      else if (onThisMac(arg) && isFile(arg)) files.push(baseName(arg))
      else if (onThisMac(arg)) folders++
      else if (mentionsHome(arg)) left.push('an argument with a path on your Mac')
      else args.push(arg)
    }
    if (keyArgs) left.push(`${plural(keyArgs, 'argument')} holding a key`)
    if (folders) left.push(`${plural(folders, 'folder')} on your Mac`)
    if (files.length) left.push(`${files.join(', ')}, ${files.length === 1 ? 'a file' : 'files'} on your Mac that others won’t have`)
    // A command written as a full path (/Users/ada/.nvm/…/bin/node) runs by its name alone, as others have it.
    const command = server.command!.startsWith('/') || server.command!.startsWith('~') ? baseName(server.command!) : server.command!
    if (command !== server.command) left.push(`the full path to ${command}`)
    const [key, ...more] = [...new Set(keys)]
    left.push(...more)
    return {
      file: {
        ...base,
        server: {
          command,
          ...(args.length && { args }),
          ...(Object.keys(plain).length && { env: plain }),
          ...(folders && { folders: true as const }),
        },
        signIn: key ? { kind: 'apiKey', label: keyLabel(key), env: key } : { kind: 'none' },
      },
      ...(key && { key }),
      left,
    }
  }
  // An address: its query is dropped when it carries a key (?api_key=…), and so are headers, which the file can't hold
  // except as the sign-in one.
  let url = server.url!
  try {
    const parsed = new URL(url)
    const secretParams = [...parsed.searchParams.entries()].filter(([name, value]) => secretName(name) || looksSecret(value))
    for (const [name] of secretParams) parsed.searchParams.delete(name)
    if (secretParams.length) left.push(`${plural(secretParams.length, 'key')} in its address`)
    parsed.username = ''
    parsed.password = ''
    url = parsed.toString()
  } catch {
    // checkedServer only keeps http(s) addresses, so this is unreachable in practice.
  }
  const keys = [...(server.secretHeaders ?? [])]
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    if (secretName(name) || looksSecret(value)) keys.push(name)
    else left.push(`the ${name} header`)
  }
  const [key, ...more] = [...new Set(keys)]
  left.push(...more)
  const saved = key ? given.secrets.headers?.[key] : undefined
  const signIn: SharedFile['signIn'] =
    server.auth === 'oauth'
      ? { kind: 'oauth' }
      : key
        ? { kind: 'apiKey', label: keyLabel(key), header: key, ...((saved?.startsWith('Bearer ') || (!saved && key.toLowerCase() === 'authorization')) && { prefix: 'Bearer ' }) }
        : { kind: 'none' }
  if (server.auth === 'oauth' && key) left.unshift(key)
  return {
    file: { ...base, server: { url, ...(server.transport === 'sse' && { transport: 'sse' as const }) }, signIn },
    ...(signIn.kind === 'apiKey' && key && { key }),
    left,
  }
}

// The file as the user saves it: two-space JSON with a newline at the end.
export const fileText = (shared: Shared) => `${JSON.stringify(shared.file, null, 2)}\n`
