// Import from your setup: each adapter reads its MCP servers, skill folders and global instruction files from fixture
// config in a throwaway home folder, through the real local Machine (the probe script is what runs on a computer).
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { localMachine } from '../machine.ts'
import { createAntigravity } from './antigravity.ts'
import { createClaudeCode } from './claude-code.ts'
import { createCodex } from './codex.ts'
import { createPi } from './pi.ts'
import { codexServers, commandsFrom, frontMatterOf, parseSetupFiles, serversFromMap } from './setup.ts'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

const newHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'kothar-setup-'))
  homes.push(home)
  return home
}

const put = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}
const skill = (dir: string, name: string) => put(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\n`)

// Every file and folder under a home, with its change time, to show nothing was written.
const snapshot = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((path) => `${path} ${statSync(join(dir, path)).mtimeMs}`)

describe('Claude Code setup', () => {
  it('reads its MCP servers, each project’s and Claude Desktop’s, its skills folder and global CLAUDE.md', async () => {
    const home = newHome()
    put(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_PAT}' } } },
        projects: { '/p': { mcpServers: { fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] }, off: { command: 'x', disabled: true } } } },
        history: ['not read'],
      }),
    )
    put(join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/sse' } } }))
    put(join(home, '.claude', 'CLAUDE.md'), '# My rules\n')
    skill(join(home, '.claude', 'skills'), 'review')
    skill(join(home, '.claude', 'skills'), 'ship')
    const before = snapshot(home)
    const setup = await createClaudeCode({ home, env: {} }).userSetup!(localMachine)
    expect(setup.mcpServers).toEqual([
      { name: 'github', file: join(home, '.claude.json'), transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_PAT}' } },
      { name: 'fs', file: join(home, '.claude.json'), transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
      { name: 'linear', file: join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'), app: 'Claude Desktop', transport: 'sse', url: 'https://mcp.linear.app/sse' },
    ])
    expect(setup.skills).toEqual([{ path: join(home, '.claude', 'skills'), count: 2 }])
    expect(setup.instructions).toEqual([{ path: join(home, '.claude', 'CLAUDE.md'), bytes: 11 }])
    expect(snapshot(home)).toEqual(before)
  })

  it('follows CLAUDE_CONFIG_DIR, and finds nothing in an empty home', async () => {
    const home = newHome()
    const dir = join(home, 'cc')
    put(join(dir, '.claude.json'), JSON.stringify({ mcpServers: { a: { command: 'a' } } }))
    put(join(dir, 'CLAUDE.md'), 'x')
    const setup = await createClaudeCode({ home, env: { CLAUDE_CONFIG_DIR: dir } }).userSetup!(localMachine)
    expect(setup.mcpServers?.map((s) => s.name)).toEqual(['a'])
    expect(setup.instructions).toEqual([{ path: join(dir, 'CLAUDE.md'), bytes: 1 }])
    expect(await createClaudeCode({ home: newHome(), env: {} }).userSetup!(localMachine)).toEqual({ recentFolders: [], mcpServers: [], skills: [], instructions: [], commands: [], left: [] })
  })

  it('counts what Import leaves behind: allow rules, hook commands and subagent definitions, reading none of them in', async () => {
    const home = newHome()
    put(join(home, '.claude.json'), JSON.stringify({ projects: { '/p': { allowedTools: ['Bash(make)', 'Edit'] }, '/q': {} } }))
    put(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        permissions: { allow: ['Bash(npm test:*)', 'WebFetch'], deny: ['Read(./.env)'] },
        hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'prettier' }, { type: 'command', command: 'eslint' }] }], Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] },
      }),
    )
    put(join(home, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\n---\n')
    put(join(home, '.claude', 'agents', 'tests.md'), 'x')
    put(join(home, '.claude', 'agents', 'notes.txt'), 'not one')
    const setup = await createClaudeCode({ home, env: {} }).userSetup!(localMachine)
    expect(setup.left).toEqual([
      { kind: 'permissions', count: 4 },
      { kind: 'hooks', count: 3 },
      { kind: 'agents', count: 2 },
    ])
  })

  it('skips a config file that isn’t JSON', async () => {
    const home = newHome()
    put(join(home, '.claude.json'), '{ broken')
    expect((await createClaudeCode({ home, env: {} }).userSetup!(localMachine)).mcpServers).toEqual([])
  })
})

describe('Codex setup', () => {
  it('reads config.toml’s mcp_servers under CODEX_HOME, AGENTS.md and both skills folders', async () => {
    const home = newHome()
    const codexHome = join(home, 'codex-home')
    put(
      join(codexHome, 'config.toml'),
      [
        'model = "gpt-5.5" # a comment',
        '',
        '[mcp_servers.docs]',
        'command = "npx"',
        'args = [',
        '  "-y",',
        '  "docs-mcp", # inline',
        ']',
        'env = { DOCS_KEY = "abc", MODE = \'fast\' }',
        '',
        '[mcp_servers.remote]',
        'url = "https://example.com/mcp"',
        'bearer_token_env_var = "REMOTE_TOKEN"',
        '',
        '[mcp_servers.off]',
        'command = "off"',
        'enabled = false',
        '',
        '[mcp_servers."quoted name".env]',
        'A = "1"',
        '[mcp_servers."quoted name"]',
        'command = "/opt/q"',
        'env_vars = ["HOME_TOKEN"]',
      ].join('\n'),
    )
    put(join(codexHome, 'AGENTS.md'), 'rules')
    skill(join(codexHome, 'skills'), 'a')
    skill(join(home, '.agents', 'skills'), 'b')
    const setup = await createCodex({ home, env: { CODEX_HOME: codexHome } }).userSetup!(localMachine)
    const file = join(codexHome, 'config.toml')
    expect(setup.mcpServers).toEqual([
      { name: 'docs', file, transport: 'stdio', command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_KEY: 'abc', MODE: 'fast' } },
      { name: 'remote', file, transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${REMOTE_TOKEN}' } },
      { name: 'quoted name', file, transport: 'stdio', command: '/opt/q', args: [], env: { A: '1', HOME_TOKEN: '${HOME_TOKEN}' } },
    ])
    expect(setup.instructions).toEqual([{ path: join(codexHome, 'AGENTS.md'), bytes: 5 }])
    expect(setup.skills).toEqual([
      { path: join(codexHome, 'skills'), count: 1 },
      { path: join(home, '.agents', 'skills'), count: 1 },
    ])
  })

  it('offers its custom prompts as commands, named for Codex', async () => {
    const home = newHome()
    put(join(home, '.codex', 'prompts', 'review-pr.md'), '---\ndescription: Review a PR\nargument-hint: <number>\n---\nReview PR $1\n')
    const setup = await createCodex({ home, env: {} }).userSetup!(localMachine)
    expect(setup.commands).toEqual([
      { name: 'review-pr', file: join(home, '.codex', 'prompts', 'review-pr.md'), description: 'Review a PR', body: 'Review PR $1', argumentHint: '<number>', app: 'Codex' },
    ])
  })

  it('prefers AGENTS.override.md, as Codex does', async () => {
    const home = newHome()
    put(join(home, '.codex', 'AGENTS.md'), 'a')
    put(join(home, '.codex', 'AGENTS.override.md'), 'bb')
    expect((await createCodex({ home, env: {} }).userSetup!(localMachine)).instructions).toEqual([{ path: join(home, '.codex', 'AGENTS.override.md'), bytes: 2 }])
  })
})

describe('Antigravity and Gemini setup', () => {
  it('reads agy’s mcp_config.json and Gemini CLI’s settings.json (url is SSE, httpUrl HTTP) and GEMINI.md', async () => {
    const home = newHome()
    put(join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { local: { command: 'uvx', args: ['tool'] } } }))
    put(join(home, '.gemini', 'settings.json'), JSON.stringify({ theme: 'x', mcpServers: { s: { url: 'https://a.example/sse' }, h: { httpUrl: 'https://b.example/mcp', headers: { 'X-Key': 'k' } } } }))
    put(join(home, '.gemini', 'GEMINI.md'), 'gem')
    const setup = await createAntigravity({ home, env: {} }).userSetup!(localMachine)
    const settings = join(home, '.gemini', 'settings.json')
    expect(setup.mcpServers).toEqual([
      { name: 'local', file: join(home, '.gemini', 'config', 'mcp_config.json'), transport: 'stdio', command: 'uvx', args: ['tool'] },
      { name: 's', file: settings, app: 'Gemini CLI', transport: 'sse', url: 'https://a.example/sse' },
      { name: 'h', file: settings, app: 'Gemini CLI', transport: 'http', url: 'https://b.example/mcp', headers: { 'X-Key': 'k' } },
    ])
    expect(setup.instructions).toEqual([{ path: join(home, '.gemini', 'GEMINI.md'), bytes: 3 }])
    expect(setup.recentFolders).toBeUndefined()
  })
})

describe('pi setup', () => {
  it('reads its agent folder’s mcp.json, AGENTS.md and skills', async () => {
    const home = newHome()
    const dir = join(home, '.pi', 'agent')
    put(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { p: { command: 'p' } } }))
    put(join(dir, 'AGENTS.md'), 'pi')
    skill(join(dir, 'skills'), 'x')
    const setup = await createPi({ home, env: {} }).userSetup!(localMachine)
    expect(setup.mcpServers).toEqual([{ name: 'p', file: join(dir, 'mcp.json'), transport: 'stdio', command: 'p', args: [] }])
    expect(setup.instructions).toEqual([{ path: join(dir, 'AGENTS.md'), bytes: 2 }])
    expect(setup.skills).toEqual([{ path: join(dir, 'skills'), count: 1 }])
  })
})

describe('setup parsing', () => {
  it('skips garbled probe records and empty instruction files', () => {
    expect(parseSetupFiles('junk\u001eI0\t/empty.md\n\u001eIx\t/bad\n\u001eS3\trelative\n\u001eS2\t/s\n\u001eC4\t/c.json\n{}\n')).toEqual({
      configs: new Map([['/c.json', '{}\n']]),
      instructions: [],
      skills: [{ path: '/s', count: 2 }],
      commands: new Map(),
      counted: new Map(),
    })
  })

  it('takes servers with no command or url as nothing', () => {
    expect(serversFromMap({ a: {}, b: 'x', c: { command: '' } }, '/f')).toEqual([])
    expect(codexServers('[mcp_servers.a]\nstartup_timeout_sec = 5', '/f')).toEqual([])
    expect(codexServers(undefined, '/f')).toEqual([])
  })
})

describe('Claude Code commands', () => {
  it('reads ~/.claude/commands, below folders too, with front matter or a first line for the description', async () => {
    const home = newHome()
    const dir = join(home, '.claude', 'commands')
    put(join(dir, 'review-pr.md'), '---\ndescription: "Review a pull request"\nargument-hint: [pr number]\nallowed-tools: Bash(gh:*)\n---\nReview PR $ARGUMENTS carefully.\n')
    put(join(dir, 'frontend', 'component.md'), '# Make a React component\n\nMake $1.\n')
    put(join(dir, 'notes.txt'), 'not a command')
    const before = snapshot(home)
    const setup = await createClaudeCode({ home, env: {} }).userSetup!(localMachine)
    expect(setup.commands).toEqual([
      { name: 'component', file: join(dir, 'frontend', 'component.md'), description: 'Make a React component', body: '# Make a React component\n\nMake $1.' },
      { name: 'review-pr', file: join(dir, 'review-pr.md'), description: 'Review a pull request', body: 'Review PR $ARGUMENTS carefully.', argumentHint: '[pr number]' },
    ])
    expect(snapshot(home)).toEqual(before)
  })

  it('reads a project’s .claude/commands only when asked, for the folders given', async () => {
    const home = newHome()
    const project = join(home, 'shop')
    put(join(project, '.claude', 'commands', 'deploy.md'), 'Deploy the shop.')
    const adapter = createClaudeCode({ home, env: {} })
    expect((await adapter.userSetup!(localMachine)).commands).toEqual([])
    expect(await adapter.commandsIn!(localMachine, [project, join(home, 'none')])).toEqual([
      { name: 'deploy', file: join(project, '.claude', 'commands', 'deploy.md'), description: 'Deploy the shop.', body: 'Deploy the shop.' },
    ])
  })

  it('names .mcp.json as a project’s own servers, and reads it only when asked, for the folders given', async () => {
    const home = newHome()
    const project = join(home, 'shop')
    put(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { sentry: { command: 'npx', args: ['-y', 'sentry-mcp'] }, off: { command: 'x', disabled: true } } }))
    const adapter = createClaudeCode({ home, env: {} })
    // Not offered to someone who hasn't used Claude Code here.
    expect((await adapter.userSetup!(localMachine)).projectServers).toBeUndefined()
    put(join(home, '.claude', 'projects', '-shop', 'a.jsonl'), JSON.stringify({ cwd: project }))
    const setup = await adapter.userSetup!(localMachine)
    expect(setup.projectServers).toBe('.mcp.json')
    expect(setup.mcpServers).toEqual([])
    expect(await adapter.serversIn!(localMachine, [project, join(home, 'none')])).toEqual([
      { name: 'sentry', file: join(project, '.mcp.json'), transport: 'stdio', command: 'npx', args: ['-y', 'sentry-mcp'] },
    ])
  })

  it('keeps the first of two commands with one name, and reads front matter loosely', () => {
    const files = new Map([
      ['/a/x.md', 'first'],
      ['/a/sub/x.md', 'second'],
      ['/elsewhere/y.md', 'not under a root'],
    ])
    expect(commandsFrom(['/a'], files).map((c) => c.body)).toEqual(['first'])
    expect(frontMatterOf('---\nDescription: \'Hi\'\n---\nBody')).toEqual({ fields: { description: 'Hi' }, body: 'Body' })
    expect(frontMatterOf('No front matter')).toEqual({ fields: {}, body: 'No front matter' })
  })
})
