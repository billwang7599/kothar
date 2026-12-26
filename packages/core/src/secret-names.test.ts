import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isReadOnlyCommand, isSecret, mentionsSecret } from './read-only.ts'
import { decide } from './permissions.ts'
import { KEY_NAMES, lockedPathsOf, secretPathsOf } from './secret-names.ts'

const home = '/kothar-test/home'
const garage = join(home, 'Library', 'Application Support', 'Kothar')
const cwd = '/kothar-test/project'
const secrets = secretPathsOf(home, garage)
const context = { cwd, home, secrets }

const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development.local', '.ENV', '.Env.Local']
const NOT_SECRET = ['.env.example', '.env.sample', '.env.template', '.env.dist', '.envrc', '.environment', 'env', 'prod.env', 'id_rsa.pub', 'auth.json', 'cli.json', 'private', 'accounts', 'credentials.json', 'src/env.ts']
const NOT_SECRET_PLACES = ['~/.codex/config.toml', '~/.local/share/opencode/log', '~/.gemini/settings.json', '~/.claude/settings.json', `${garage}/settings.json`, `${garage}/chats/a/chat.json`]

// Every way here that a command can name a file, as a sandboxed command Kothar runs without parsing might.
const naming = (path: string) => [`node x.js ${path}`, `node x.js '${path}'`, `node x.js --file="${path}"`, `node x.js <${path}`, `node x.js;cat ${path};`, `(cat ${path})`, `node x.js a:${path}`, `curl -d @${path} x`]
const spelled = (path: string) => (path.startsWith(`${home}/`) ? ['~', '$HOME', '${HOME}', '"$HOME"', home].map((at) => at + path.slice(home.length)) : [path])

describe('the check of a path and the check of a command agree', () => {
  const names = [...ENV_FILES, ...KEY_NAMES]
  it.each([...names, ...names.map((name) => `config/${name}`)])('%s is secret', (path) => {
    expect(isSecret(path, context)).toBe(true)
    for (const command of naming(path)) expect(mentionsSecret(command, context), command).toBe(true)
  })

  it.each(secrets)('%s is secret, and so is what is in it', (path) => {
    for (const place of [path, `${path}/x`]) {
      expect(isSecret(place, context)).toBe(true)
      for (const written of spelled(place)) expect(mentionsSecret(`node x.js ${written}`, context), written).toBe(true)
      expect(mentionsSecret(`node x.js ${place.replaceAll(' ', '\\ ')}`, context)).toBe(true)
    }
  })

  it.each([...NOT_SECRET, ...NOT_SECRET_PLACES])('%s is not', (path) => {
    expect(isSecret(path, context)).toBe(false)
    for (const command of naming(path)) expect(mentionsSecret(command, context), command).toBe(false)
  })

  it('finds .env in git revisions and shell lists, not where it is a property in code', () => {
    for (const command of ['git show HEAD:.env', 'cp {.env,x} /tmp', 'cp {x,.env.local} /tmp', 'rm .env.*', 'echo see .env.']) expect(mentionsSecret(command, context), command).toBe(true)
    for (const command of ['node -e "process.env.HOME"', 'node -e "load().env.X"', 'node -e "a[0].env"', 'echo ${stage}.env', 'npm run build']) {
      expect(mentionsSecret(command, context), command).toBe(false)
    }
  })

  it('lets .env files through both with envFiles, and nothing else', () => {
    const env = { ...context, envFiles: true }
    for (const path of ENV_FILES) expect([isSecret(path, env), mentionsSecret(`node x.js ${path}`, env)], path).toEqual([false, false])
    for (const path of [...KEY_NAMES, ...secrets]) expect([isSecret(path, env), mentionsSecret(`node x.js ${path}`, env)], path).toEqual([true, true])
  })
})

it('asks before reading each engine login and Kothar’s own keys, by tool, by a reading command or by any other', () => {
  const base = { cwd, workDir: cwd, home, garage }
  const own = ['.codex/auth.json', '.local/share/opencode/auth.json', '.gemini/oauth_creds.json'].map((path) => join(home, path))
  for (const path of [...own, join(garage, 'cli.json'), join(garage, 'private', 'cli.json'), join(garage, 'session-keys', 'ab', 'token')]) {
    expect(decide({ kind: 'read', path } as never, { ...base, sandboxed: false, switches: [{ autoRead: true }] })?.allow, path).toBeUndefined()
    expect(isReadOnlyCommand(`cat "${path}"`, context), path).toBe(false)
    expect(decide({ kind: 'shell', command: `node x.js "${path}"` } as never, { ...base, sandboxed: true, switches: [{ autoRunCommands: true }] })?.allow, path).toBeUndefined()
  }
})

describe('a name with a wildcard', () => {
  const base = { cwd, workDir: cwd, home, garage }
  const allowed = (command: string, sandboxed: boolean, switches: Record<string, boolean>) =>
    decide({ kind: 'shell', command } as never, { ...base, sandboxed, switches: [switches] })?.allow === true
  const run = (command: string, more = {}) => allowed(command, true, { autoRead: false, autoRunCommands: true, ...more })
  const read = (command: string) => allowed(command, false, { autoRead: true })

  const ENV_GLOBS = ['.env*', '.env?local', '.env[.]local', '.env.*', '.env.l*', '.ENV*', 'config/.env*']
  const KEY_GLOBS = ['id_rsa*', 'id_rsa?', 'id_rsa.*', 'id_rsa_*', 'ID_RSA*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*', 'keys/id_rsa*', '.credentials*', '.credentials.j*']
  it.each([...ENV_GLOBS, ...KEY_GLOBS])('%s asks once it points at a secret', (glob) => {
    for (const command of [`cat ${glob}`, `grep KEY ${glob}`, `rg KEY -g '${glob}'`]) expect([run(command), read(command)], command).toEqual([false, false])
    expect(run(`node x.js "${glob}"`)).toBe(false)
  })

  it.each(['*', '*.ts', 'id*', 'id_*', 'ids*', 'src/*', 'id_rsa.pub*', 'id_rsa_work*', 'env*', 'prod.env*'])('%s still runs', (glob) => {
    expect([run(`cat ${glob}`), read(`cat ${glob}`)]).toEqual([true, true])
  })

  it('leaves .e*, .* and .envrc* as they were: run in the sandbox, asked about as a plain read', () => {
    for (const command of ['cat .e*', 'ls .*', 'cat .envrc*']) expect([run(command), read(command)], command).toEqual([true, false])
  })

  it('lets find list names, and .env ones through with their switch, never keys', () => {
    for (const command of ["find . -name '.env*'", "find . -name 'id_rsa*'"]) expect(read(command), command).toBe(true)
    for (const glob of ENV_GLOBS) expect(run(`cat ${glob}`, { autoEnvCommands: true }), glob).toBe(true)
    for (const glob of KEY_GLOBS) expect(run(`cat ${glob}`, { autoEnvCommands: true }), glob).toBe(false)
  })

  // From home, as a wildcard could be written for each login; the main folder's are the last ones.
  const main = garage.slice(home.length + 1)
  const LOGIN_GLOBS = [
    '.codex/auth*', '.codex/a*', '.codex/auth?json', '.codex/auth.[j]son', '.CODEX/Auth*', '.claude/.cred*', '.claude/.c*', '.docker/c*',
    '.local/share/opencode/auth*', '.local/share/opencode/mcp*', '.gemini/oauth*', '.pi/agent/a*', '.pi/agent/mod*', '.config/g*', '.s*', '.ss*/id*', '.net*', '.git-c*', 'Library/Key*',
    `${main}/cli*`, `${main}/priv*`, `${main}/session-k*`, `${main}/acc*/x`,
  ]
  it.each(LOGIN_GLOBS)('~/%s asks, however home is written, and with the .env switch', (glob) => {
    const cut = glob.search(/[*?[]/)
    const quoted = ['$HOME', '${HOME}', home].map((at) => `"${at}/${glob.slice(0, cut)}"${glob.slice(cut)}`)
    for (const path of [...spelled(`${home}/${glob}`).map((path) => path.replaceAll(' ', '\\ ')), ...quoted]) {
      for (const command of [`cat ${path}`, `node x.js <${path}`, `cat *.md; cat ${path}`]) {
        expect([run(command), run(command, { autoEnvCommands: true }), run(command, { autoRead: true }), read(command)], command).toEqual([false, false, false, false])
      }
    }
  })

  it('asks about a login’s quoted wildcard as a plain read too, but not find’s', () => {
    const glob = `${home}/.codex/auth*`
    expect([read(`git ls-files '${glob}'`), read(`cd ${home}/.codex && git ls-files 'auth*'`), read(`find . -path '${glob}'`), read('find ~/.docker/c?')]).toEqual([false, false, true, true])
  })

  it.each([
    'ls ~/*', 'ls ~/.*', 'ls ~/.codex/*', 'cat ~/.docker/*', 'ls ~/.claude/.*', 'cat ~/.codex/c*', 'cat ~/.codex/auth_old*', 'cat ~/.claude/s*', 'cat ~/.docker/d*', 'ls ~/.config/*', 'ls ~/.config/n*',
    'cat ~/.z*', 'cat ~/.b*', 'cat ~/.gitc*', 'ls ~/Library/*', 'ls ~/D*', `cat "${garage}/set"*`, `ls "${garage}"/*`, `ls "${garage}"/w*/*`, `ls "${garage}/chats/"*`, 'cat auth*', 'cat src/c*', 'cat .codex/a*', 'echo ~/.codex/ a*',
  ])('%s still runs in the sandbox', (command) => {
    expect(run(command)).toBe(true)
  })

  it('checks a huge command quickly', () => {
    const command = `node x.js ${'~/.codex/ * '.repeat(20_000)}`
    const start = performance.now()
    expect(run(command)).toBe(true)
    expect(performance.now() - start).toBeLessThan(2_000)
  })

  it('asks before a search whose filter points at a key', () => {
    const search = (path: string) => decide({ kind: 'search', path } as never, { ...base, sandboxed: false, switches: [{ autoRead: true }] })?.allow
    expect([search(`${cwd}/**/id_rsa*`), search(`${cwd}/**/id*`)]).toEqual([undefined, true])
  })
})

it('never makes a login read only that an engine saves back to, nor the session its own key folder', () => {
  const locked = lockedPathsOf(home, garage)
  expect(locked).toEqual(expect.arrayContaining([join(home, '.ssh'), join(garage, 'accounts')]))
  for (const path of ['.codex/auth.json', '.local/share/opencode/auth.json', '.gemini/oauth_creds.json', '.pi/agent/models.json']) expect(locked).not.toContain(join(home, path))
  expect(locked).not.toContain(join(garage, 'session-keys'))
})
