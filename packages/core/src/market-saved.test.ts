import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { checkTheme } from './catalog-check.ts'
import { savedListingFile } from './market-saved.ts'
import type { Fetch } from './market-source.ts'
import { openMarketplace } from './marketplace.ts'
import type { CatalogEntry, ThemeFile } from './shared.ts'
import { CATALOG_URL, type FakeRepo, fakeGitHub, marketFileOf } from './test-github.ts'

const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000
const nord: ThemeFile = checkTheme(JSON.parse(readFileSync(new URL('test-themes/nord.json', import.meta.url), 'utf8')))
const entry = (id: string, kind: CatalogEntry['kind'], repo: string): CatalogEntry => ({ id, kind, name: id, author: 'Me', description: 'D', repo })
const CATALOG = [entry('nord', 'theme', 'me/themes'), entry('counter', 'extension', 'me/counter')]
const REPOS = (version = '1.0.0'): Record<string, FakeRepo> => ({
  'me/themes': { tag: 'v1', files: { 'nord.json': JSON.stringify(nord) }, digests: true },
  'me/counter': {
    tag: `v${version}`,
    files: {
      'manifest.json': JSON.stringify({ id: 'counter', name: 'counter', version, author: 'Me', description: 'D', api: 1, uses: ['panels'] }),
      'main.mjs': `export default ${JSON.stringify(version)}`,
    },
    notes: 'What changed.',
    digests: true,
  },
})

let dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  vi.restoreAllMocks()
})
const tempGarage = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-market-saved-')))
  dirs.push(dir)
  return dir
}
const offline: Fetch = async () => {
  throw new TypeError('fetch failed')
}
// Each call is Kothar after a restart: nothing kept in memory.
const open = (garage: string, fetch: Fetch, at = NOW, url?: string) => openMarketplace({ garage, fetch, now: () => at, ...(url && { url }) })
const limited = (repos = REPOS()) => fakeGitHub(CATALOG, repos, { rateLimited: true })

it.each([
  ['kothar.sh', { file: marketFileOf(CATALOG, REPOS(), NOW) }],
  ['GitHub', {}],
])("shows and installs the listing read from %s after a restart, at GitHub's limit, with how old it is", async (_, options) => {
  const garage = tempGarage()
  const before = await open(garage, fakeGitHub(CATALOG, REPOS(), options).fetch).listing()
  const market = open(garage, limited().fetch, NOW + 3 * HOUR)
  const after = await market.listing()
  expect(after.map(({ asOf: _a, retryAt: _r, ...rest }) => rest)).toEqual(before)
  expect(after.map((e) => e.asOf)).toEqual([NOW, NOW])
  await market.install('extension', 'counter')
  expect(readFileSync(join(garage, 'community/counter/main.mjs'), 'utf8')).toBe('export default "1.0.0"')
})

it('says when the limit may be over, so opening the Marketplace later asks again', async () => {
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch, NOW - 3 * HOUR).listing()
  expect((await open(garage, limited().fetch, NOW - HOUR).listing())[0]).toMatchObject({ asOf: NOW - 3 * HOUR, retryAt: NOW })
})

it('is there with no network at all, and gives way to a fresh answer', async () => {
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  const away = await open(garage, offline, NOW + HOUR).listing()
  expect(away.map((e) => [e.id, e.asOf, e.retryAt, e.problem])).toEqual([['nord', NOW, 0, undefined], ['counter', NOW, 0, undefined]])
  const back = await open(garage, fakeGitHub(CATALOG, REPOS('1.1.0')).fetch, NOW + HOUR).listing()
  expect(back[1]!.latest!.version).toBe('1.1.0')
  expect(back[1]).not.toHaveProperty('asOf')
})

it('keeps each release with its own age, and drops an entry that left the catalog', async () => {
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  const github = fakeGitHub(CATALOG, REPOS('1.1.0'))
  const themesDown: Fetch = async (url, init) => {
    if (url.includes('me/themes')) throw new TypeError('fetch failed')
    return github.fetch(url, init)
  }
  await open(garage, themesDown, NOW + HOUR).listing()
  const later = await open(garage, offline, NOW + 2 * HOUR).listing()
  expect(later.map((e) => [e.latest?.version, e.asOf])).toEqual([[nord.version, NOW], ['1.1.0', NOW + HOUR]])
  await open(garage, fakeGitHub([CATALOG[1]!], REPOS('1.1.0')).fetch, NOW + 3 * HOUR).listing()
  expect((await open(garage, offline, NOW + 4 * HOUR).listing()).map((e) => e.id)).toEqual(['counter'])
})

it('never offers an older version than one installed since', async () => {
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  await open(garage, fakeGitHub(CATALOG, REPOS('1.1.0')).fetch, NOW + HOUR).install('extension', 'counter')
  expect((await open(garage, offline, NOW + 2 * HOUR).listing())[1]!.latest!.version).toBe('1.1.0')
})

it("refuses files that aren't the ones the saved listing names", async () => {
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  const swapped = REPOS()
  swapped['me/counter']!.files['main.mjs'] = 'export default "swapped"'
  await expect(open(garage, limited(swapped).fetch).install('extension', 'counter')).rejects.toThrow("aren't the ones the Marketplace checked")
  expect(existsSync(join(garage, 'community/counter'))).toBe(false)
})

it("isn't shown for another catalog", async () => {
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  await expect(open(garage, offline, NOW, CATALOG_URL).listing()).rejects.toThrow("Couldn't reach the marketplace")
})

const damage: [string, (text: string) => string][] = [
  ['cut off part way', (text) => text.slice(0, text.length / 2)],
  ['empty', () => ''],
  ['null', () => 'null'],
  ['of another version', (text) => text.replace('"version":1', '"version":9')],
  ['with a changed manifest', (text) => text.replace('\\"panels\\"', '\\"run\\"')],
  ['with a broken sha256', (text) => text.replace(/"sha256":"[0-9a-f]{64}"/, '"sha256":"no"')],
  ['with a repo that leads elsewhere', (text) => text.replace('"repo":"me/counter"', '"repo":"me/../evil"')],
]
it.each(damage)('ignores a saved listing that is %s, and replaces it once something answers', async (_, change) => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  const garage = tempGarage()
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  const file = savedListingFile(garage)
  const text = readFileSync(file, 'utf8')
  expect(change(text)).not.toBe(text)
  writeFileSync(file, change(text))
  await expect(open(garage, offline).listing()).rejects.toThrow("Couldn't reach the marketplace")
  expect((await open(garage, limited().fetch).listing()).every((e) => e.problem && !e.latest)).toBe(true)
  expect(said.mock.calls.flat().join()).not.toContain('Couldn\'t save')
  await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()
  expect(await open(garage, offline).listing()).toHaveLength(2)
})

it("goes on without it when it can't be saved", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const garage = join(tempGarage(), 'gone')
  expect((await open(garage, fakeGitHub(CATALOG, REPOS()).fetch).listing()).every((e) => e.latest)).toBe(true)
})

it("sends the token the user set (KOTHAR_GITHUB_TOKEN) to GitHub's API only, and never saves it", async () => {
  const garage = tempGarage()
  const github = fakeGitHub(CATALOG, REPOS())
  const withToken: string[] = []
  const fetch: Fetch = (url, init) => {
    if (JSON.stringify(init?.headers ?? {}).includes('secret-token')) withToken.push(new URL(url).hostname)
    return github.fetch(url, init)
  }
  const market = openMarketplace({ garage, fetch, token: 'secret-token', now: () => NOW })
  await market.listing()
  await market.install('extension', 'counter')
  expect(new Set(withToken)).toEqual(new Set(['api.github.com']))
  expect(readFileSync(savedListingFile(garage), 'utf8')).not.toContain('secret-token')
})

it('says when everything was last checked, after a restart too; an install or an unanswered check is not one', async () => {
  const garage = tempGarage()
  expect(await open(garage, offline).savedListing()).toBeUndefined()
  expect(open(garage, offline).checkedAt()).toBeUndefined()
  const first = open(garage, fakeGitHub(CATALOG, REPOS()).fetch)
  await first.listing()
  expect(first.checkedAt()).toBe(NOW)
  await open(garage, fakeGitHub(CATALOG, REPOS('1.1.0')).fetch, NOW + HOUR).install('extension', 'counter')
  const away = open(garage, offline, NOW + 2 * HOUR)
  await away.listing()
  expect(away.checkedAt()).toBe(NOW)
  // From disk alone: a fetch would throw.
  const listed = await open(garage, offline, NOW + 3 * HOUR).savedListing()
  expect(listed!.map((e) => [e.id, e.latest?.version, e.asOf, e.retryAt])).toEqual([['nord', nord.version, NOW, 0], ['counter', '1.1.0', NOW + HOUR, 0]])
  const again = open(garage, fakeGitHub(CATALOG, REPOS('1.1.0')).fetch, NOW + 4 * HOUR)
  await again.listing()
  expect(open(garage, offline).checkedAt()).toBe(NOW + 4 * HOUR)
})
