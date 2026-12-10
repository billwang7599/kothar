import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PermissionRequest } from '@kothar/extension-api'
import { afterAll, describe, expect, it } from 'vitest'
import type { FolderPlace } from './folder-modes.ts'
import { KILL_BY_NAME_MESSAGE, KILL_BY_NAME_RULE } from './kill-by-name.ts'
import { ALLOW_ALL_RULE, ASKS_FIRST, decide, inSpace, OUTSIDE_EDIT_ADVICE, type PermissionContext, verdictOf } from './permissions.ts'
import { BUILT_IN_PROFILES, editsAnywhere, PERMISSION_SWITCHES, switchedOn, type PermissionSwitches } from './shared.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-permissions-')))
const home = join(root, 'home')
const garage = join(home, 'Library', 'Application Support', 'Kothar')
const workDir = join(garage, 'work', 'space')
const project = join(home, 'code', 'app')
mkdirSync(join(home, '.ssh'), { recursive: true })
mkdirSync(join(garage, 'accounts'), { recursive: true })
mkdirSync(workDir, { recursive: true })
mkdirSync(project, { recursive: true })
afterAll(() => rmSync(root, { recursive: true, force: true }))

const ALLOW = { allow: true }

const contextOf = (switches: PermissionSwitches = {}, sandboxed = true, more: PermissionSwitches[] = []): PermissionContext => ({
  cwd: workDir,
  workDir,
  sandboxed,
  switches: [switches, ...more],
  home,
  garage,
})

const request = (kind: PermissionRequest['kind'], fields: { path?: string; command?: string } = {}): PermissionRequest => ({
  type: 'permission.requested',
  requestId: 'r1',
  name: kind,
  kind,
  summary: '',
  input: {},
  ...fields,
})
const shell = (command: string) => request('shell', { command })

describe('edits', () => {
  it('allows edits in the work folder, sandboxed or not', () => {
    expect(verdictOf(request('edit', { path: 'a.ts' }), contextOf())).toEqual(ALLOW)
    expect(verdictOf(request('edit', { path: join(workDir, 'src', 'b.ts') }), contextOf({}, false))).toEqual(ALLOW)
  })

  it('denies edits outside the work folder while sandboxed, with advice', () => {
    const verdict = verdictOf(request('edit', { path: join(project, 'a.ts') }), contextOf())
    expect(verdict).toEqual({ allow: false, message: `Kothar lets this chat edit only inside ${workDir}. ${OUTSIDE_EDIT_ADVICE}` })
  })

  it('leaves edits outside the work folder to the user when unsandboxed (editAnywhere)', () => {
    expect(verdictOf(request('edit', { path: join(project, 'a.ts') }), contextOf({ editAnywhere: true }, false))).toBeUndefined()
  })

  it('treats a path that climbs out of the work folder as outside', () => {
    expect(verdictOf(request('edit', { path: '../other/a.ts' }), contextOf())?.allow).toBe(false)
  })
})

describe('folder modes', () => {
  const docs = join(home, 'docs')
  mkdirSync(docs, { recursive: true })
  const withFolders = (folders: PermissionContext['folders'], sandboxed = true) => ({ ...contextOf({}, sandboxed), folders })
  const edit = (path: string) => request('edit', { path })

  it('allows edits in a folder set to Edit in place, sandboxed or not', () => {
    const folders = [{ path: docs, mode: 'edit' as const }]
    expect(verdictOf(edit(join(docs, 'a.md')), withFolders(folders))).toEqual(ALLOW)
    expect(verdictOf(edit(join(docs, 'sub', 'b.md')), withFolders(folders, false))).toEqual(ALLOW)
  })

  it('still asks for .env files and keys inside a folder edited in place', () => {
    const folders = [{ path: docs, mode: 'edit' as const }]
    expect(verdictOf(edit(join(docs, '.env')), withFolders(folders))).toBeUndefined()
    expect(verdictOf(edit(join(docs, 'id_rsa')), withFolders(folders))).toBeUndefined()
    const all = [{ path: home, mode: 'edit' as const }]
    expect(verdictOf(edit(join(home, '.ssh', 'config')), withFolders(all))).toBeUndefined()
  })

  it('refuses a Read only folder, naming its mode in the folders panel, even unsandboxed', () => {
    const folders = [{ path: docs, mode: 'readOnly' as const }]
    for (const sandboxed of [true, false]) {
      const verdict = verdictOf(edit(join(docs, 'a.md')), withFolders(folders, sandboxed))
      expect(verdict?.allow).toBe(false)
      expect(verdict?.message).toContain(`${docs} is set to Read only`)
      expect(verdict?.message).toContain("its mode in the space's folders panel")
    }
  })

  it('points a git folder at its checkout', () => {
    const folders = [{ path: project, mode: 'checkout' as const, where: join(workDir, 'app') }]
    const verdict = verdictOf(edit(join(project, 'a.ts')), withFolders(folders))
    expect(verdict?.message).toContain(`edit its checkout at ${join(workDir, 'app')}`)
    expect(verdictOf(edit(join(project, 'a.ts')), withFolders(folders, false))).toBeUndefined()
  })

  it('names Edit in place when the folder is not attached', () => {
    const verdict = verdictOf(edit(join(project, 'a.ts')), withFolders([{ path: docs, mode: 'edit' }]))
    expect(verdict).toEqual({
      allow: false,
      message: `Kothar lets this chat edit only inside ${workDir} and the folders set to Edit in place. ${OUTSIDE_EDIT_ADVICE}`,
    })
    expect(OUTSIDE_EDIT_ADVICE).toContain('Edit in place')
  })
})

describe('autoFetch', () => {
  it('allows fetches by default, sandboxed or not', () => {
    expect(verdictOf(request('fetch'), contextOf())).toEqual(ALLOW)
    expect(verdictOf(request('fetch'), contextOf({}, false))).toEqual(ALLOW)
  })

  it('asks when off', () => {
    expect(verdictOf(request('fetch'), contextOf({ autoFetch: false }))).toBeUndefined()
  })
})

describe('autoMcp', () => {
  it('asks for MCP tools by default, sandboxed or not', () => {
    expect(switchedOn('autoMcp')).toBe(false)
    expect(verdictOf(request('mcp'), contextOf())).toBeUndefined()
    expect(verdictOf(request('mcp'), contextOf({}, false))).toBeUndefined()
  })

  it('allows them when on', () => {
    expect(decide(request('mcp'), contextOf({ autoMcp: true }))).toEqual({ allow: true, rule: 'Switch: Use MCP tools without asking' })
  })

  it('is on only in Allow within space and Allow all', () => {
    const on = BUILT_IN_PROFILES.filter((p) => verdictOf(request('mcp'), contextOf(p.switches))?.allow).map((p) => p.id)
    expect(on).toEqual(['allow-within-space', 'allow-all'])
  })
})

describe('autoRead', () => {
  it('allows reads and searches by default', () => {
    expect(verdictOf(request('read', { path: join(project, 'a.ts') }), contextOf())).toEqual(ALLOW)
    expect(verdictOf(request('search', { path: project }), contextOf())).toEqual(ALLOW)
    expect(verdictOf(request('search'), contextOf({}, false))).toEqual(ALLOW)
  })

  it('asks for every read, search and read-only command when off', () => {
    const off = contextOf({ autoRead: false, autoRunCommands: false })
    expect(verdictOf(request('read', { path: join(project, 'a.ts') }), off)).toBeUndefined()
    expect(verdictOf(request('search', { path: project }), off)).toBeUndefined()
    expect(verdictOf(shell('ls'), off)).toBeUndefined()
  })

  it('asks for a read with no path', () => {
    expect(verdictOf(request('read'), contextOf())).toBeUndefined()
  })

  it('asks before reading keys, home logins and saved accounts', () => {
    for (const path of [join(home, '.ssh', 'id_rsa'), join(project, 'id_ed25519'), join(garage, 'accounts', 'claude-code.json')]) {
      expect(verdictOf(request('read', { path }), contextOf()), path).toBeUndefined()
    }
    expect(verdictOf(request('search', { path: join(home, '.ssh') }), contextOf())).toBeUndefined()
  })

  it('runs read-only commands without the sandbox or autoRunCommands', () => {
    expect(verdictOf(shell('cat package.json'), contextOf({ autoRunCommands: false }, false))).toEqual(ALLOW)
    expect(verdictOf(shell('cat ~/.ssh/id_rsa'), contextOf({ autoRunCommands: false }, false))).toBeUndefined()
  })
})

describe('autoEnvCommands', () => {
  const env = join(workDir, '.env')

  it('asks for .env reads and commands by default', () => {
    expect(verdictOf(request('read', { path: env }), contextOf())).toBeUndefined()
    expect(verdictOf(shell('npm run db:seed --env-file .env'), contextOf())).toBeUndefined()
  })

  it('lets .env through when on, sandboxed and running commands without asking', () => {
    expect(verdictOf(request('read', { path: env }), contextOf({ autoEnvCommands: true }))).toEqual(ALLOW)
    expect(verdictOf(shell('npm run db:seed --env-file .env'), contextOf({ autoEnvCommands: true }))).toEqual(ALLOW)
  })

  it('needs the sandbox and autoRunCommands', () => {
    expect(verdictOf(request('read', { path: env }), contextOf({ autoEnvCommands: true }, false))).toBeUndefined()
    const noRun = contextOf({ autoEnvCommands: true, autoRunCommands: false })
    expect(verdictOf(request('read', { path: env }), noRun)).toBeUndefined()
  })

  it('still asks for keys and home logins named alongside', () => {
    expect(verdictOf(shell('cat .env ~/.ssh/id_rsa > out'), contextOf({ autoEnvCommands: true }))).toBeUndefined()
    expect(verdictOf(shell('node deploy.js .credentials.json'), contextOf({ autoEnvCommands: true }))).toBeUndefined()
    expect(verdictOf(request('read', { path: join(project, 'id_rsa') }), contextOf({ autoEnvCommands: true }))).toBeUndefined()
  })
})

describe('autoRunCommands', () => {
  it('runs sandboxed commands by default', () => {
    expect(verdictOf(shell('npm test'), contextOf())).toEqual(ALLOW)
  })

  it('asks when off', () => {
    expect(verdictOf(shell('npm test'), contextOf({ autoRunCommands: false }))).toBeUndefined()
  })

  it('asks for every command outside the sandbox, even when on', () => {
    expect(verdictOf(shell('npm test'), contextOf({ editAnywhere: true }, false))).toBeUndefined()
  })

  it('asks for commands naming a secret', () => {
    expect(verdictOf(shell('npm test > ~/.ssh/log'), contextOf())).toBeUndefined()
    expect(verdictOf(shell(`node x.js ${join(garage, 'accounts')}`), contextOf())).toBeUndefined()
  })

  it('asks for a shell request with no command, and for other kinds', () => {
    expect(verdictOf(request('shell'), contextOf())).toBeUndefined()
    expect(verdictOf(request('mcp'), contextOf())).toBeUndefined()
    expect(verdictOf(request('other'), contextOf())).toBeUndefined()
  })
})

describe('autoNetworkCommands', () => {
  const network = ['git push origin main', 'npm publish', 'gh pr create', 'curl https://example.com', 'wget x', 'ssh box', 'scp a b:c', 'rsync -a a b']

  it('asks for network commands by default', () => {
    for (const command of network) expect(verdictOf(shell(command), contextOf()), command).toBeUndefined()
  })

  it('runs them sandboxed when on', () => {
    for (const command of network) {
      expect(verdictOf(shell(command), contextOf({ autoNetworkCommands: true })), command).toEqual(ALLOW)
    }
  })

  it('still needs the sandbox and autoRunCommands', () => {
    expect(verdictOf(shell('curl x'), contextOf({ autoNetworkCommands: true }, false))).toBeUndefined()
    expect(verdictOf(shell('curl x'), contextOf({ autoNetworkCommands: true, autoRunCommands: false }))).toBeUndefined()
  })

  it('ASKS_FIRST matches whole commands, spaces flexible', () => {
    expect(ASKS_FIRST.test('git   push')).toBe(true)
    expect(ASKS_FIRST.test('ghost --version')).toBe(false)
    expect(ASKS_FIRST.test('npm test')).toBe(false)
  })
})

describe('switch layers', () => {
  it('takes the nearest layer that sets a switch, then the defaults', () => {
    const parentOff = contextOf({}, true, [{ autoRunCommands: false }])
    expect(verdictOf(shell('npm test'), parentOff)).toBeUndefined()
    const chatOn = contextOf({ autoRunCommands: true }, true, [{ autoRunCommands: false }])
    expect(verdictOf(shell('npm test'), chatOn)).toEqual(ALLOW)
  })
})

describe('the rule behind each verdict (decide)', () => {
  it('names the rule for each kind of answer, and verdictOf gives the same verdict without it', () => {
    const cases: [PermissionRequest, PermissionContext, string][] = [
      [request('edit', { path: join(workDir, 'a.ts') }), contextOf(), 'Kothar core: edits in the work folder'],
      [request('edit', { path: join(project, 'a.ts') }), { ...contextOf(), folders: [{ path: project, mode: 'edit' }] }, 'Folder mode: Edit in place'],
      [request('edit', { path: join(project, 'a.ts') }), { ...contextOf(), folders: [{ path: project, mode: 'readOnly' }] }, 'Folder mode: Read only'],
      [request('edit', { path: join(home, 'x.ts') }), contextOf(), 'Kothar core: the sandbox keeps edits in the work folder'],
      [request('edit', { path: join(workDir, 'a.ts') }), { ...contextOf(), readOnly: { reason: 'Planning.' } }, 'Read-only turn'],
      [request('fetch'), contextOf(), 'Switch: Fetch web pages without asking'],
      [request('read', { path: join(workDir, 'a.ts') }), contextOf(), 'Switch: Read anywhere without asking'],
      [shell('ls'), contextOf(), 'Switch: Read anywhere without asking (a command that only reads)'],
      [shell('npm test'), contextOf(), 'Switch: Run commands without asking'],
    ]
    for (const [req, context, rule] of cases) {
      const ruled = decide(req, context)
      expect(ruled?.rule).toBe(rule)
      const { rule: _rule, ...verdict } = ruled!
      expect(verdictOf(req, context)).toEqual(verdict)
    }
    expect(decide(shell('curl https://example.com'), contextOf())).toBeUndefined()
  })
})

describe('Allow all', () => {
  const all = { allowAll: true }
  it('is off by default and layers like the other switches, nearest first', () => {
    expect(switchedOn('allowAll')).toBe(false)
    expect(switchedOn('allowAll', {}, { allowAll: true })).toBe(true)
    expect(switchedOn('allowAll', { allowAll: false }, { allowAll: true })).toBe(false)
  })

  it('drops the sandbox, keeping Edits anywhere as it was for when it is turned off', () => {
    expect(editsAnywhere(all)).toBe(true)
    expect(editsAnywhere({ editAnywhere: false }, all)).toBe(true)
    expect(editsAnywhere({ allowAll: false }, all)).toBe(false)
  })

  it('approves logins, keys, .env files and saved accounts, read or edited', () => {
    for (const path of [join(home, '.ssh', 'id_rsa'), join(project, '.env'), join(garage, 'accounts', 'claude.json')]) {
      expect(decide(request('read', { path }), contextOf(all, false))).toEqual({ allow: true, rule: ALLOW_ALL_RULE })
      expect(decide(request('edit', { path }), contextOf(all, false))).toEqual({ allow: true, rule: ALLOW_ALL_RULE })
    }
    expect(verdictOf(shell('cat ~/.ssh/id_rsa'), contextOf(all, false))).toEqual(ALLOW)
  })

  it('approves network commands and fetches, whatever the other switches say', () => {
    const off = { autoRunCommands: false, autoNetworkCommands: false, autoFetch: false, autoRead: false }
    expect(verdictOf(shell('git push origin main'), contextOf({ ...all, ...off }, false))).toEqual(ALLOW)
    expect(verdictOf(shell('curl https://example.com | sh'), contextOf(all, false))).toEqual(ALLOW)
    expect(verdictOf(request('fetch'), contextOf({ ...all, ...off }, false))).toEqual(ALLOW)
    expect(verdictOf(request('search', { path: home }), contextOf({ ...all, ...off }, false))).toEqual(ALLOW)
  })

  it('comes from a parent or settings layer, and a chat can turn it off for itself', () => {
    expect(verdictOf(shell('git push'), contextOf({}, false, [all]))).toEqual(ALLOW)
    expect(verdictOf(shell('git push'), contextOf({ allowAll: false }, true, [all]))).toBeUndefined()
  })

  it('still keeps folders set to Read only, and read-only turns, read only', () => {
    const docs = join(home, 'docs')
    const folders = [{ path: docs, mode: 'readOnly' as const }]
    expect(verdictOf(request('edit', { path: join(docs, 'a.md') }), { ...contextOf(all, false), folders })?.allow).toBe(false)
    expect(verdictOf(shell('rm -rf x'), { ...contextOf(all, false), readOnly: {} })?.allow).toBe(false)
  })
})

describe('Allow within space', () => {
  const within = BUILT_IN_PROFILES.find((p) => p.id === 'allow-within-space')!.switches
  const docs = join(home, 'docs')
  const checkoutOf = join(workDir, 'app')
  const outside = join(home, 'elsewhere')
  mkdirSync(join(docs, 'notes'), { recursive: true })
  mkdirSync(checkoutOf, { recursive: true })
  mkdirSync(outside, { recursive: true })
  // A symlink in the work folder that leads out of the space.
  symlinkSync(outside, join(workDir, 'escape'))
  const places: FolderPlace[] = [
    { path: docs, mode: 'readOnly' },
    { path: project, mode: 'checkout', where: checkoutOf },
  ]
  const spaceContext = (sandboxed = true, cwd = checkoutOf): PermissionContext => ({ ...contextOf(within, sandboxed), cwd, folders: places })

  it('is built in, between Read only and Allow all, and sets only switches that exist', () => {
    expect(BUILT_IN_PROFILES.map((p) => p.name)).toEqual(['Always ask', 'Read only', 'Allow within space', 'Allow all'])
    expect(Object.keys(within).sort()).toEqual([...PERMISSION_SWITCHES].sort())
    expect(within).toMatchObject({ allowAll: false, editAnywhere: false, autoRead: false, autoReadInSpace: true, autoRunCommands: true, autoFetch: true, autoMcp: true })
  })

  it('reads and searches in the work folder, its checkouts and its context folders without asking', () => {
    for (const path of [join(workDir, 'a.ts'), 'src/b.ts', join(checkoutOf, 'c.ts'), join(docs, 'notes', 'd.md'), join(project, 'README.md')])
      expect(decide(request('read', { path }), spaceContext()), path).toEqual({ allow: true, rule: 'Switch: Read in the space without asking' })
    expect(verdictOf(request('search', { path: docs }), spaceContext())).toEqual(ALLOW)
    // A search without a path searches where the session runs: the checkout, in the space.
    expect(verdictOf(request('search'), spaceContext())).toEqual(ALLOW)
  })

  it('asks for reads and searches outside the space, through .., or through a symlink that leads out', () => {
    for (const path of [join(outside, 'a.ts'), join(home, 'notes.md'), '../../../../elsewhere/a.ts', join(workDir, '..', 'other', 'a.ts'), join(workDir, 'escape', 'a.ts')])
      expect(verdictOf(request('read', { path }), spaceContext()), path).toBeUndefined()
    expect(verdictOf(request('search', { path: home }), spaceContext())).toBeUndefined()
    expect(verdictOf(request('search', { path: join(workDir, 'escape') }), spaceContext())).toBeUndefined()
    // A search from a folder outside the space, without a path, asks too.
    expect(verdictOf(request('search'), spaceContext(true, outside))).toBeUndefined()
  })

  it('asks for a read with no path, and for logins and keys even inside the space', () => {
    expect(verdictOf(request('read'), spaceContext())).toBeUndefined()
    expect(verdictOf(request('read', { path: join(workDir, '.env') }), spaceContext())).toBeUndefined()
    expect(verdictOf(request('read', { path: join(home, '.ssh', 'id_rsa') }), { ...spaceContext(), folders: [{ path: home, mode: 'readOnly' }] })).toBeUndefined()
  })

  it('edits in the space without asking; elsewhere the sandbox refuses, and a Read only folder stays read only', () => {
    expect(verdictOf(request('edit', { path: join(checkoutOf, 'a.ts') }), spaceContext())).toEqual(ALLOW)
    expect(verdictOf(request('edit', { path: join(workDir, 'escape', 'a.ts') }), spaceContext())?.allow).toBe(false)
    expect(verdictOf(request('edit', { path: join(docs, 'a.md') }), spaceContext())?.allow).toBe(false)
    expect(verdictOf(request('edit', { path: join(outside, 'a.ts') }), spaceContext())?.allow).toBe(false)
    // An edit with no path can't be placed: it asks.
    expect(verdictOf(request('edit'), spaceContext())).toBeUndefined()
  })

  it('runs commands without asking only while sandboxed; network commands, logins and keys still ask', () => {
    expect(verdictOf(shell('npm test'), spaceContext())).toEqual(ALLOW)
    expect(verdictOf(shell('ls'), spaceContext())).toEqual(ALLOW)
    expect(verdictOf(shell('npm test'), spaceContext(false))).toBeUndefined()
    expect(verdictOf(shell('ls'), spaceContext(false))).toBeUndefined()
    expect(verdictOf(shell('curl https://example.com'), spaceContext())).toBeUndefined()
    expect(verdictOf(shell('git push'), spaceContext())).toBeUndefined()
    expect(verdictOf(shell('cat ~/.ssh/id_rsa'), spaceContext())).toBeUndefined()
    expect(verdictOf(shell('cat .env'), spaceContext())).toBeUndefined()
  })

  it('fetches web pages and uses MCP tools without asking, sandboxed or not; anything else asks', () => {
    for (const sandboxed of [true, false]) {
      expect(decide(request('fetch'), spaceContext(sandboxed))).toEqual({ allow: true, rule: 'Switch: Fetch web pages without asking' })
      expect(decide(request('mcp'), spaceContext(sandboxed))).toEqual({ allow: true, rule: 'Switch: Use MCP tools without asking' })
    }
    expect(verdictOf(request('other', { path: join(workDir, 'a') }), spaceContext())).toBeUndefined()
  })

  it('reads anywhere once Read anywhere is on; changes nothing on its own for Always ask or Read only', () => {
    expect(verdictOf(request('read', { path: join(outside, 'a.ts') }), contextOf({ ...within, autoRead: true }))).toEqual(ALLOW)
    const asks = BUILT_IN_PROFILES[0]!.switches
    expect(verdictOf(request('read', { path: join(workDir, 'a.ts') }), { ...contextOf(asks), folders: places })).toBeUndefined()
    expect(switchedOn('autoReadInSpace')).toBe(false)
  })

  it('inSpace resolves .. and symlinks to real paths', () => {
    const context = { cwd: workDir, workDir, folders: places }
    expect(inSpace('a/../b.ts', context)).toBe(true)
    expect(inSpace('../b.ts', context)).toBe(false)
    expect(inSpace('escape/a.ts', context)).toBe(false)
    expect(inSpace(join(checkoutOf, 'x'), context)).toBe(true)
    expect(inSpace(join(project, 'x'), context)).toBe(true)
  })
})

describe('stopping processes by name', () => {
  it('refuses pkill, killall and pgrep-fed kill before any switch, Allow all and read-only turns included', () => {
    const contexts = [
      contextOf(),
      contextOf({ allowAll: true }, false),
      contextOf({ autoRunCommands: true, autoRead: true }),
      { ...contextOf({ allowAll: true }), readOnly: { reason: 'Only look.' } },
    ]
    for (const context of contexts) {
      for (const command of ['pkill -f vite', 'sudo killall node', 'pgrep node | xargs kill']) {
        expect(decide(shell(command), context)).toEqual({ allow: false, message: KILL_BY_NAME_MESSAGE, rule: KILL_BY_NAME_RULE })
      }
    }
  })

  it('leaves kill by PID, and commands that only mention pkill, to the usual rules', () => {
    expect(decide(shell('kill 4242'), contextOf({ allowAll: true }))?.rule).toBe(ALLOW_ALL_RULE)
    expect(decide(shell('grep -rn pkill .'), contextOf({ autoRead: true }))?.allow).toBe(true)
  })
})
