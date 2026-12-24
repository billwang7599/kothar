// Which actions only read, for the "Read anywhere without asking" switch. Kept on its own so the permission policy can
// move into an extension later. Everything here is conservative: anything it can't prove is a plain read returns false,
// and the chat asks the user as before.
import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { escapeRegExp, within } from './util.ts'

// Reads change nothing, but these hold logins and keys, so reading them still asks.
const HOME_SECRETS = [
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
// Files with these names ask wherever they are. .env files are kept apart: the "Let commands use .env files without
// asking" switch (ReadContext.envFiles) lets them through, never keys.
const KEY_NAMES = [...['rsa', 'dsa', 'ecdsa', 'ed25519'].flatMap((kind) => [`id_${kind}`, `id_${kind}_sk`]), '.credentials.json']
const ENV_NAME = /^\.env(?:\..+)?$/
const NOT_SECRET_NAME = /^\.env\.(?:example|sample|template|dist)$/

export type ReadContext = {
  // Where relative paths start.
  cwd: string
  home: string
  // Absolute paths that ask: a home secret, the garage's accounts folder.
  secrets: string[]
  // True: .env files don't count as secrets (the autoEnvCommands switch). Keys, home secrets and accounts still do.
  envFiles?: boolean
}

export const secretPathsOf = (home: string, garage: string) => [
  ...HOME_SECRETS.map((path) => join(home, path)),
  join(garage, 'accounts'),
]

const realOf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    // A path that doesn't exist yet: resolve the folder it would be in.
    const parent = dirname(path)
    return parent === path ? path : join(realOf(parent), basename(path))
  }
}

// Mac disks usually ignore capitals, so names are compared folded. Upper case first: it folds letters such as ß too.
const fold = (text: string) => text.toUpperCase().toLowerCase()

const envName = (name: string) => ENV_NAME.test(fold(name)) && !NOT_SECRET_NAME.test(name)
const secretName = (name: string, context: ReadContext) => KEY_NAMES.includes(fold(name)) || (!context.envFiles && envName(name))

// Where the system finds a path: unlike resolve, it follows a link before a .. after it. Undefined if nothing is there.
const foundAt = (path: string, cwd: string) => {
  try {
    return realpathSync.native(isAbsolute(path) ? path : `${cwd}/${path}`)
  } catch {
    return undefined
  }
}

// Every place a path could mean: as written, with its links followed, and as the system finds it.
const placesOf = (path: string, context: ReadContext) => {
  const written = expandHome(path, context.home)
  const absolute = resolve(context.cwd, written)
  return [...new Set([absolute, realOf(absolute), foundAt(written, context.cwd) ?? absolute])]
}

// The secret paths and where their links lead, folded. A caller with many paths to check works them out once.
const secretsIn = (context: ReadContext) => [...new Set(context.secrets.flatMap((secret) => [fold(secret), fold(realOf(secret))]))]

// True if reading this file could read a login or key.
export const isSecret = (path: string, context: ReadContext, secrets = secretsIn(context)) =>
  placesOf(path, context).some(
    (p) => secrets.some((secret) => within(fold(p), secret)) || p.split(sep).some((segment) => secretName(segment, context)),
  )

// True if searching under this folder could read a login or key: it is one, or one lies inside it. A path may end in
// a glob (a search's file filter); a wildcard part starting with a dot, which could match .env, asks.
export const searchReachesSecret = (path: string, context: ReadContext, secrets = secretsIn(context)): boolean => {
  const segments = path.split('/')
  const wild = segments.findIndex((segment) => /[*?[{]/.test(segment))
  if (wild >= 0) {
    // A dot wildcard could match a key too, unless it can only match .env files and those are let through.
    const dotted = (segment: string) => segment.startsWith('.') && !(context.envFiles && segment.startsWith('.env'))
    if (segments.slice(wild).some((segment) => dotted(segment) || secretName(segment, context))) return true
    return searchReachesSecret(segments.slice(0, wild).join('/') || (path.startsWith('/') ? '/' : '.'), context, secrets)
  }
  return isSecret(path, context, secrets) || placesOf(path, context).some((p) => secrets.some((secret) => within(secret, fold(p))))
}

export const expandHome = (path: string, home: string) => path.replace(/^~(?=$|\/)/, home)

// Rough checks for commands Kothar runs without parsing (sandboxed auto-run): does the text name a secret? A key, home
// secret or saved account always counts; a .env file counts unless context.envFiles lets it through.
const mentionsKey = (written: string, context: ReadContext) => {
  const command = fold(written)
  const names = HOME_SECRETS.map((path) => escapeRegExp(fold(path)))
  const home = new RegExp(`(?:~|\\$home|\\$\\{home\\}|${escapeRegExp(fold(context.home))})/(?:${names.join('|')})(?=$|[/\\s'"])`)
  const named = /(?:^|[\s'"=/])(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|\.credentials\.json)(?=$|[\s'"/;|&)])/
  return home.test(command) || named.test(command) || context.secrets.some((secret) => command.includes(fold(secret)))
}

const mentionsEnvFile = (command: string) =>
  /(?:^|[\s'"=/])\.[eE][nN][vV](?!\.(?:example|sample|template|dist)\b)(?:\.[\w-]+)?(?=$|[\s'"/;|&)])/.test(command)

export const mentionsSecret = (command: string, context: ReadContext) =>
  mentionsKey(command, context) || (!context.envFiles && mentionsEnvFile(command))

// --- Shell parsing ---

// A word's pieces, for expanding variables (vars mode): literal text, quoted or not, and $NAME or ${NAME}.
type Part = { text: string; quoted: boolean } | { name: string; quoted: boolean }
export type Word = { text: string; globbed: boolean; tilde: boolean; parts: Part[] }
export type Token = { op: string } | { word: Word }

const NAME = /^[A-Za-z_][A-Za-z0-9_]*/

// Splits a command line into words and operators. Undefined for anything it doesn't fully understand: expansions,
// substitutions, here-docs, unbalanced quotes. With vars, plain $NAME and ${NAME} are kept as parts of their word
// (their text is left as written) for the caller to expand; every other expansion is still not understood.
export const tokenize = (command: string, vars = false): Token[] | undefined => {
  const tokens: Token[] = []
  let word: Word | undefined
  const push = () => {
    if (word) tokens.push({ word })
    word = undefined
  }
  const add = (text: string, globbable = false, quoted = !globbable) => {
    word ??= { text: '', globbed: false, tilde: false, parts: [] }
    word.text += text
    if (globbable && /[*?[]/.test(text)) word.globbed = true
    const last = word.parts.at(-1)
    if (last && 'text' in last && last.quoted === quoted) last.text += text
    else word.parts.push({ text, quoted })
  }
  // $NAME or ${NAME} at i: its name and length, if vars mode understands it.
  const variable = (i: number) => {
    if (!vars) return
    const braced = command[i + 1] === '{'
    const name = NAME.exec(command.slice(i + (braced ? 2 : 1)))?.[0]
    if (!name) return
    if (braced && command[i + 2 + name.length] !== '}') return
    return { name, length: 1 + name.length + (braced ? 2 : 0) }
  }
  const addVariable = (name: string, written: string, quoted: boolean) => {
    word ??= { text: '', globbed: false, tilde: false, parts: [] }
    word.text += written
    word.parts.push({ name, quoted })
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === ' ' || c === '\t') {
      push()
      continue
    }
    if (c === '\n') {
      push()
      tokens.push({ op: ';' })
      continue
    }
    if (c === "'") {
      const end = command.indexOf("'", i + 1)
      if (end < 0) return
      add(command.slice(i + 1, end))
      i = end
      continue
    }
    if (c === '"') {
      let j = i + 1
      let text = ''
      // Even "" makes a word.
      add('')
      for (; j < command.length && command[j] !== '"'; j++) {
        const d = command[j]!
        if (d === '$') {
          const found = variable(j)
          if (!found) return
          add(text)
          text = ''
          addVariable(found.name, command.slice(j, j + found.length), true)
          j += found.length - 1
          continue
        }
        if (d === '`') return
        if (d === '\\') {
          const next = command[j + 1]
          if (next === undefined) return
          text += '"\\$`\n'.includes(next) ? next : d + next
          j++
          continue
        }
        text += d
      }
      if (j >= command.length) return
      add(text)
      i = j
      continue
    }
    if (c === '\\') {
      const next = command[i + 1]
      if (next === undefined || next === '\n') return
      add(next)
      i++
      continue
    }
    if (c === '$') {
      const found = variable(i)
      if (!found) return
      addVariable(found.name, command.slice(i, i + found.length), false)
      i += found.length - 1
      continue
    }
    if (c === '`' || c === '{' || c === '}' || c === '(' || c === ')' || c === '!') return
    if (c === '#' && !word) break
    if ('|&;<>'.includes(c)) {
      // A redirect's file descriptor is the digits just before it, written as one word.
      const fd = word && /^\d+$/.test(word.text) && !word.globbed && '<>'.includes(c) ? word.text : ''
      if (fd) word = undefined
      else push()
      const two = command.slice(i, i + 2)
      const three = command.slice(i, i + 3)
      const op = ['&>>', '<<<', '<<-'].includes(three)
        ? three
        : ['||', '&&', '>>', '&>', '>&', '<<', '|&', ';;', '<&', '<>', '>|'].includes(two)
          ? two
          : c
      tokens.push({ op: fd + op })
      i += op.length - 1
      continue
    }
    if (c === '~' && !word) {
      word = { text: '~', globbed: false, tilde: true, parts: [{ text: '~', quoted: false }] }
      continue
    }
    add(c, true)
  }
  push()
  return tokens
}

// Only redirects that throw output away or merge one output into the other are allowed.
const safeRedirect = (op: string, target: string) =>
  (['>', '1>', '2>', '&>', '>>', '1>>', '2>>', '&>>'].includes(op) && target === '/dev/null') ||
  (['>&', '1>&', '2>&'].includes(op) && (target === '1' || target === '2'))

type Simple = Word[]

// File redirects (with an optional descriptor), not here-docs.
const FILE_REDIRECT = /^\d*(?:>>?|<|&>>?|>&|<&|<>|>\|)$/

// Splits tokens into simple commands joined by |, &&, || and ;. Undefined if any other operator is used. With targets,
// any file redirect is allowed too, and its target word is added to targets, with the index of its command, for the
// caller to check. With joins, the operator after each command is added to it.
export const commandsOf = (tokens: Token[], targets?: { word: Word; command: number }[], joins?: string[]): Simple[] | undefined => {
  const commands: Simple[] = [[]]
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if ('word' in token) {
      commands.at(-1)!.push(token.word)
      continue
    }
    if (['|', '&&', '||', ';'].includes(token.op)) {
      if (!commands.at(-1)!.length) return
      commands.push([])
      joins?.push(token.op)
      continue
    }
    const target = tokens[i + 1]
    if (!target || !('word' in target) || target.word.globbed) return
    if (targets && FILE_REDIRECT.test(token.op)) targets.push({ word: target.word, command: commands.length - 1 })
    else if (!safeRedirect(token.op, target.word.text)) return
    i++
  }
  if (!commands.at(-1)!.length) {
    // A trailing ; is fine; a trailing | or && is not.
    const before = tokens.at(-1)
    if (commands.length === 1 || !before || 'word' in before || before.op !== ';') return
    commands.pop()
  }
  return commands
}

// Each program's check gets its arguments and says whether they only read. It also lists the arguments that are
// paths, so they can be checked for secrets.
type Check = (args: string[]) => boolean

const noArg = (...bad: string[]): Check => (args) =>
  !args.some((arg) => bad.some((flag) => arg === flag || (flag.startsWith('--') && arg.startsWith(`${flag}=`))))

const any: Check = () => true

// Options that take a value in a separate word, so the value isn't mistaken for an operand.
const operands = (args: string[], valued: string[] = []) => {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--') {
      out.push(...args.slice(i + 1))
      break
    }
    if (arg.startsWith('-') && arg !== '-') {
      if (valued.includes(arg)) i++
      continue
    }
    out.push(arg)
  }
  return out
}

const BRANCH_VALUED = ['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format']
const BRANCH_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '-l', '--list', '--show-current', '--no-color',
  '--color', '--column', '--no-column', '-i', '--ignore-case', '--omit-empty', ...BRANCH_VALUED,
])
const listing = (flags: Set<string>, valued: string[]): Check => (args) => {
  for (const arg of args) {
    if (!arg.startsWith('-')) continue
    const flag = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
    if (!flags.has(flag)) return false
  }
  // A name without --list creates a branch or tag.
  return !operands(args, valued).length || args.includes('-l') || args.includes('--list')
}

const TAG_FLAGS = new Set(['-l', '--list', '-n', '--sort', '--format', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--column', '--no-column', '-i', '--ignore-case'])

const GIT: Record<string, Check> = {
  status: any,
  log: noArg('--output'),
  show: noArg('--output'),
  diff: noArg('--output', '--ext-diff'),
  'rev-parse': any,
  'ls-files': any,
  'ls-tree': any,
  blame: any,
  'cat-file': any,
  describe: any,
  shortlog: any,
  'merge-base': any,
  'rev-list': any,
  'show-ref': noArg('-d', '--delete'),
  'name-rev': any,
  whatchanged: noArg('--output'),
  'count-objects': any,
  grep: noArg('-O', '--open-files-in-pager'),
  branch: listing(BRANCH_FLAGS, BRANCH_VALUED),
  tag: listing(TAG_FLAGS, ['--sort', '--format', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at']),
  remote: (args) =>
    args.every((arg) => arg === '-v' || arg === '--verbose') ||
    (args[0] === 'get-url' && args.length <= 3 && args.slice(1).every((a) => !a.startsWith('-') || a === '--all' || a === '--push')),
  reflog: (args) => !args.length || (args[0] === 'show' && noArg('--output')(args)) || args[0]?.startsWith('-') === true,
  stash: (args) => args[0] === 'list' || args[0] === 'show',
  worktree: (args) => args[0] === 'list',
  config: (args) =>
    args.length > 0 &&
    args.every((a) => a.startsWith('-') ? ['--get', '--get-all', '--get-regexp', '-l', '--list', '--show-origin', '--global', '--local', '--system', '--name-only', '-z', '--null'].includes(a) : true) &&
    args.some((a) => ['--get', '--get-all', '--get-regexp', '-l', '--list'].includes(a)),
}

const git: Check = (args) => {
  let i = 0
  // Global options: -C is a folder, --no-pager and friends change nothing. -c could set a command to run, so asks.
  for (; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '-C') {
      i++
      continue
    }
    if (['--no-pager', '-P', '--no-optional-locks', '--literal-pathspecs', '--no-replace-objects'].includes(arg)) continue
    break
  }
  const sub = args[i]
  const check = sub === undefined ? undefined : GIT[sub]
  return !!check && check(args.slice(i + 1))
}

// sed only to print lines: `sed -n '1,20p' file`, `sed 5q`, `sed -n '/x/p'`.
const SED_SCRIPT = /^(?:(?:\d+|\$)(?:,(?:\d+|\$))?p|\d+q|\/[^/\\]*\/p)$/
const sed: Check = (args) => {
  let script: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (['-n', '-E', '-r', '--quiet', '--silent'].includes(arg)) continue
    if (arg === '-e') {
      if (script !== undefined || args[i + 1] === undefined) return false
      script = args[++i]
      continue
    }
    if (arg.startsWith('-')) return false
    script ??= arg
  }
  return script !== undefined && SED_SCRIPT.test(script)
}

const PROGRAMS: Record<string, Check> = {
  ls: any,
  cat: any,
  head: any,
  tail: any,
  wc: any,
  file: noArg('-C', '--compile'),
  stat: any,
  pwd: any,
  which: any,
  type: any,
  echo: any,
  true: any,
  basename: any,
  dirname: any,
  realpath: any,
  readlink: any,
  cut: any,
  nl: any,
  tr: any,
  diff: noArg('-o', '--output'),
  cmp: any,
  comm: any,
  grep: any,
  egrep: any,
  fgrep: any,
  rg: noArg('--pre', '--pre-glob', '--hostname-bin'),
  find: noArg('-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'),
  tree: noArg('-o', '-R'),
  du: any,
  df: any,
  sort: (args) => noArg('-o', '--output', '--compress-program')(args) && !args.some((a) => /^-[^-]*o/.test(a)),
  // `uniq in out` writes out.
  uniq: (args) => operands(args, ['-f', '-s', '-w']).length <= 1,
  whoami: any,
  id: any,
  uname: any,
  date: (args) => !args.some((a) => a.startsWith('-s') || a.startsWith('--set') || (!a.startsWith('-') && !a.startsWith('+'))),
  ps: any,
  jq: noArg('-f', '--from-file', '--rawfile', '--slurpfile'),
  shasum: any,
  sha256sum: any,
  md5sum: any,
  md5: any,
  od: any,
  hexdump: any,
  strings: any,
  column: any,
  git,
  sed,
}

const isOption = (word: string) => word.startsWith('-') && word !== '-'

// The values that could be attached to a word of short options: -f/path, or -nf/path, where any letter could be the
// one that takes the value. Undefined for more letters than anyone writes.
const attachedValues = (arg: string) => {
  const letters = /^-[A-Za-z0-9]*/.exec(arg)![0].length - 1
  if (letters > 64) return
  return Array.from({ length: Math.max(letters, 0) }, (_, i) => arg.slice(i + 2))
}

const either = (a: string[], b: string[]) => [...new Set([...a, ...b])]

// The folders `cd to` could end in: shells drop a .. as written, or follow links first when set to.
const inside = (folders: string[], to: string) =>
  either(folders.map((folder) => resolve(folder, to)), folders.map((folder) => foundAt(to, folder) ?? resolve(folder, to)))

// Limits far past any command someone would write, so a huge one asks instead of holding Kothar up.
const MAX_FOLDERS = 32
const MAX_PATH = 4096
const MAX_PARTS = 4_000

// True if every part of the command only reads and none of them names a secret. A cd may fail, or run in a pipe where
// it changes nothing, so each command is judged from every folder the shell could be in by then: `ok` if the command
// before it worked, `failed` if it didn't.
export const isReadOnlyCommand = (command: string, context: ReadContext) => {
  const tokens = tokenize(command)
  if (!tokens) return false
  const joins: string[] = []
  const commands = commandsOf(tokens, undefined, joins)
  if (!commands || !commands.length) return false
  const secrets = secretsIn(context)
  let parts = 0
  // Counts the parts of a path to look up from these folders: true once the command holds too many.
  const tooMany = (path: string, folders: string[]) => (parts += path.split('/').length * folders.length) > MAX_PARTS
  // Where the shell is if every cd so far worked.
  let last = context.cwd
  let from = either([context.cwd], [realOf(context.cwd)])
  let ok = from
  let failed: string[] = []
  // What `ok` and `failed` keep from before the current pipeline: `a && b` also fails where a did.
  let skipped = { ok: failed, failed }
  for (const [index, words] of commands.entries()) {
    const [program, ...rest] = words
    if (!program || program.globbed || program.tilde || program.text.includes('/')) return false
    // FOO=bar cmd
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(program.text)) return false
    const args = rest.map((word) => (word.tilde ? expandHome(word.text, context.home) : word.text))
    if (rest.some((word) => word.tilde && !/^~(?:$|\/)/.test(word.text))) return false
    if (args.some((arg) => arg.length > MAX_PATH)) return false
    const join = joins[index - 1]
    // Every part of a pipeline starts in the same folder.
    if (join !== '|') {
      from = join === '&&' ? ok : join === '||' ? failed : either(ok, failed)
      skipped = { ok: join === '||' ? ok : [], failed: join === '&&' ? failed : [] }
    }
    from = either(from, [last])
    ok = either(skipped.ok, from)
    failed = either(skipped.failed, from)
    if (program.text === 'cd') {
      const [to = context.home, ...more] = args
      // An option, or an entry of the folder stack (-, -2, +1).
      if (more.length || /^(?:[-+]|$)/.test(to) || rest[0]?.globbed) return false
      if (tooMany(to, from) || from.some((cwd) => isSecret(to, { ...context, cwd }, secrets))) return false
      // At the end of a pipe, zsh changes folder and bash doesn't.
      ok = either(join === '|' ? ok : skipped.ok, inside(from, to))
      if (ok.length > MAX_FOLDERS) return false
      last = resolve(last, to)
      continue
    }
    const check = PROGRAMS[program.text]
    if (!check || !check(args)) return false
    let folders = from
    if (program.text === 'git') {
      // Each -C starts from the one before, and git reads the paths after it from there.
      for (const [i, arg] of args.entries()) {
        const to = args[i + 1]
        if (arg !== '-C' || to === undefined) continue
        if (tooMany(to, folders) || folders.some((cwd) => searchReachesSecret(to, { ...context, cwd }, secrets))) return false
        folders = either(folders, inside(folders, to))
        if (folders.length > MAX_FOLDERS) return false
      }
    }
    for (const [i, word] of rest.entries()) {
      const arg = args[i]!
      const attached = isOption(arg) ? attachedValues(arg) : [arg]
      if (!attached) return false
      if (isOption(arg) && arg.includes('=')) attached.push(arg.slice(arg.indexOf('=') + 1))
      for (const value of attached) {
        if (!value) continue
        if (tooMany(value, folders)) return false
        for (const cwd of folders) {
          const here = { ...context, cwd }
          if (word.globbed && globReachesSecret(value, here, secrets)) return false
          if (isSecret(value, here, secrets)) return false
        }
      }
    }
    // A recursive search reads every file under its folders.
    if (recursive(program.text, args)) {
      const roots = searchRoots(program.text, args)
      if (roots.some((root) => folders.some((cwd) => searchReachesSecret(root, { ...context, cwd }, secrets)))) return false
    }
  }
  return true
}

const recursive = (program: string, args: string[]) => {
  if (program === 'rg') return true
  if (program === 'grep' || program === 'egrep' || program === 'fgrep')
    return args.some((a) => a === '--recursive' || a === '--dereference-recursive' || /^-[^-]*[rR]/.test(a))
  return false
}

// The folders a recursive search could start from: its operands after the pattern, or the current folder.
const searchRoots = (program: string, args: string[]) => {
  const valued = program === 'rg'
    ? ['-g', '--glob', '-t', '--type', '-T', '--type-not', '-m', '-A', '-B', '-C', '-e', '-f', '-j', '-M', '--max-count']
    : ['-e', '-f', '-m', '-A', '-B', '-C', '--include', '--exclude', '--exclude-dir']
  const all = operands(args, valued)
  const explicit = args.some((a) => a === '-e' || a === '-f' || a.startsWith('--regexp') || a.startsWith('--file'))
  // -efoo or -f/path: the pattern is attached to its option, after options that take no value.
  const attached = program === 'rg' ? /^-[^-ABCEMTdefgjmrt]*[ef]./ : /^-[^-ABCDdefm]*[ef]./
  const roots = explicit || args.some((a) => attached.test(a)) ? all : all.slice(1)
  // What looks like -e or -efoo may be another option's value, and a lone operand then the pattern, not a folder. So
  // with fewer than two operands the search could be of the current folder too.
  return all.length < 2 ? [...roots, '.'] : roots
}

// A glob counts as reaching a secret if a secret could match it. Only the last segment may hold wildcards, and a
// wildcard segment starting with a dot (which could match .env or .ssh) asks. Like the shell, * skips dot files.
// Brackets aren't modelled: shells read them differently from each other and from a regular expression, so from the
// first [ on, anything matches. That can only ask more.
const globReachesSecret = (value: string, context: ReadContext, secrets: string[]) => {
  const segments = value.split('/')
  const last = fold(segments.at(-1)!)
  if (segments.slice(0, -1).some((segment) => /[*?[]/.test(segment))) return true
  if (last.startsWith('.')) return true
  // Far longer than any file name: too long for an expression, so it asks.
  if (last.length > 1000) return true
  const prefix = segments.slice(0, -1).join('/') || (value.startsWith('/') ? '/' : '.')
  const dirs = placesOf(prefix, context)
  const bracket = last.indexOf('[')
  // A run of * and ? matches the same as its ?s and one *, and doesn't make the expression backtrack once per *.
  const body = (bracket < 0 ? last : last.slice(0, bracket))
    .replace(/[*?]{2,}/g, (run) => '?'.repeat(run.replaceAll('*', '').length) + (run.includes('*') ? '*' : ''))
    .replace(/[.+^${}()|\]\\]/g, '\\$&')
    .replaceAll('*', '[^/]*')
    .replaceAll('?', '[^/]')
  const pattern = new RegExp(bracket < 0 ? `^(?!\\.)${body}$` : `^${body}`)
  // A key file asks wherever it is, so look for one beside the glob.
  if (KEY_NAMES.some((name) => pattern.test(name) && dirs.some((dir) => existsSync(join(dir, name))))) return true
  return dirs.map(fold).some((base) =>
    secrets.some((secret) => {
      if (secret === base || !within(secret, base)) return false
      return pattern.test(secret.slice(base.replace(/\/?$/, sep).length).split(sep)[0]!)
    }),
  )
}
