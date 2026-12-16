import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openMarketplace } from './marketplace.ts'
import { checkServerFile, listingServerOf, type ServerFile } from './server-file.ts'
import type { CatalogEntry } from './shared.ts'
import { CATALOG_URL, fakeGitHub } from './test-github.ts'

let dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})
const tempGarage = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-server-file-')))
  dirs.push(dir)
  return dir
}

const local: ServerFile = {
  id: 'weather-now',
  name: 'Weather Now',
  version: '1.0.0',
  author: 'ada',
  description: 'Current weather and forecasts for any city.',
  server: { command: 'npx', args: ['-y', 'weather-now-mcp'], env: { UNITS: 'metric' } },
  signIn: { kind: 'apiKey', label: 'API key', env: 'WEATHER_API_KEY', help: 'Make one on the site.' },
  docs: 'https://github.com/ada/weather-now-mcp',
}
const remote: ServerFile = {
  id: 'acme-tickets',
  name: 'Acme Tickets',
  version: '1.0.0',
  author: 'Acme',
  description: 'Tickets in Acme.',
  server: { url: 'https://mcp.acme.test/mcp' },
  signIn: { kind: 'apiKey', label: 'Access token', header: 'Authorization', prefix: 'Bearer ' },
}

it('passes a command or an address with its sign-in, exactly as written', () => {
  expect(checkServerFile(local)).toEqual(local)
  expect(checkServerFile(remote)).toEqual(remote)
  const oauth = { ...remote, server: { url: 'https://mcp.acme.test/sse', transport: 'sse' }, signIn: { kind: 'oauth' } }
  expect(checkServerFile(oauth)).toEqual(oauth)
  const folders = { ...local, server: { command: 'npx', args: ['-y', 'files-mcp'], folders: true }, signIn: { kind: 'none' } }
  expect(checkServerFile(folders)).toEqual(folders)
})

it('rejects a broken file, saying why', () => {
  const broken: [unknown, string][] = [
    [{ ...local, extra: 1 }, 'unknown field "extra"'],
    [(({ signIn: _, ...rest }) => rest)(local), 'missing "signIn"'],
    [{ ...local, id: 'Weather_Now' }, 'id must be'],
    [{ ...local, version: '1.0' }, 'version must look like'],
    [{ ...local, name: 'x'.repeat(41) }, 'name must be text'],
    [{ ...local, server: { command: 'npx -y weather-now-mcp' } }, 'is one word'],
    [{ ...local, server: { command: 'npx', args: 'weather' } }, 'args must be a list'],
    [{ ...local, server: { command: 'npx', env: { 'BAD NAME': 'x' } } }, "isn't an environment variable name"],
    [{ ...local, server: { command: 'npx', folders: false } }, 'folders must be true'],
    [{ ...local, server: { command: 'npx', url: 'https://x.test' } }, 'unknown field "command"'],
    [{ ...local, server: {} }, 'needs a command'],
    [{ ...remote, server: { url: 'http://mcp.acme.test/mcp' } }, 'must be an https address'],
    [{ ...remote, server: { url: 'https://me:pw@mcp.acme.test/mcp' } }, "can't hold a user name"],
    [{ ...remote, server: { url: 'https://mcp.acme.test', transport: 'ws' } }, 'transport must be'],
    [{ ...local, signIn: { kind: 'oauth' } }, 'only for a server with a url'],
    [{ ...local, signIn: { kind: 'password' } }, 'kind must be'],
    [{ ...local, signIn: { kind: 'apiKey', label: 'Key', header: 'Authorization' } }, 'names an env, not a header'],
    [{ ...remote, signIn: { kind: 'apiKey', label: 'Key', env: 'KEY' } }, 'names a header, not an env'],
    [{ ...remote, signIn: { kind: 'apiKey', label: 'Key' } }, 'header must be a header name'],
    [{ ...local, signIn: { kind: 'none', label: 'x' } }, 'unknown field "label"'],
    [{ ...local, docs: 'http://example.test' }, 'docs must be an https address'],
  ]
  for (const [file, why] of broken) expect(() => checkServerFile(file), JSON.stringify(file)).toThrow(why)
  // A server the author runs on their own Mac may be plain http while they try it.
  expect(() => checkServerFile({ ...remote, server: { url: 'http://localhost:3000/mcp' } })).not.toThrow()
})

it("hands the MCP servers tab the server in its own catalog's shape", () => {
  expect(listingServerOf(local)).toEqual({
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'weather-now-mcp'],
    env: { UNITS: 'metric' },
    auth: { kinds: ['token'], token: { label: 'API key', env: 'WEATHER_API_KEY', help: 'Make one on the site.' } },
    version: '1.0.0',
    docs: 'https://github.com/ada/weather-now-mcp',
  })
  expect(listingServerOf(remote)).toEqual({
    transport: 'http',
    url: 'https://mcp.acme.test/mcp',
    auth: { kinds: ['token'], token: { label: 'Access token', header: 'Authorization', prefix: 'Bearer ' } },
    version: '1.0.0',
  })
  expect(listingServerOf({ ...remote, signIn: { kind: 'oauth' } }).auth).toEqual({ kinds: ['oauth'] })
})

const base = { author: 'ada', description: 'A server', kind: 'tool' as const }
const weather: CatalogEntry = { ...base, id: 'weather-now', name: 'Weather Now', repo: 'ada/weather-now-mcp' }

it("reads a server-only entry's server.json from its latest release, checks it, and keeps it for the MCP servers tab", async () => {
  const github = fakeGitHub([weather], { 'ada/weather-now-mcp': { tag: 'v1.0.0', files: { 'server.json': JSON.stringify(local) } } })
  const market = openMarketplace({ garage: tempGarage(), url: CATALOG_URL, fetch: github.fetch })
  const [entry] = await market.listing()
  expect(entry).toEqual({ ...weather, server: listingServerOf(local), latest: { tag: 'v1.0.0', version: '1.0.0' } })
  expect(market.listedFor('tool')).toEqual([entry])
})

it("lists a server whose file is broken, missing or misnamed with why, and never hands it over", async () => {
  const misnamed: CatalogEntry = { ...base, id: 'misnamed', name: 'Misnamed', repo: 'ada/misnamed' }
  const missing: CatalogEntry = { ...base, id: 'missing', name: 'Missing', repo: 'ada/missing' }
  const github = fakeGitHub([weather, misnamed, missing], {
    'ada/weather-now-mcp': { tag: 'v1', files: { 'server.json': JSON.stringify({ ...local, signIn: { kind: 'oauth' } }) } },
    'ada/misnamed': { tag: 'v1', files: { 'server.json': JSON.stringify({ ...local, id: 'other' }) } },
    'ada/missing': { tag: 'v1', files: { 'manifest.json': '{}' } },
  })
  const market = openMarketplace({ garage: tempGarage(), url: CATALOG_URL, fetch: github.fetch })
  const listed = await market.listing()
  expect(listed.map((entry) => entry.problem)).toEqual([
    `"Weather Now" has a broken server.json: server.json signIn can be "oauth" only for a server with a url`,
    `"Misnamed" names itself "other", not "misnamed"`,
    `ada/missing's latest release (v1) has no server.json`,
  ])
  expect(market.listedFor('tool')).toEqual([])
})
