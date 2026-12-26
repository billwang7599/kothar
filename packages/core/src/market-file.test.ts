import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkTheme } from './catalog-check.ts'
import { checkMarketFile, MARKET_FILE_FRESH_MS, MARKET_FILE_URL } from './market-file.ts'
import { GITHUB_API, sha256 } from './market-release.ts'
import { type Fetch, MARKETPLACE_URL } from './market-source.ts'
import { openMarketplace } from './marketplace.ts'
import type { CatalogEntry, MarketEntry, ThemeFile } from './shared.ts'
import { CATALOG_URL, type FakeRepo, fakeGitHub, marketFileOf } from './test-github.ts'

const NOW = Date.parse('2026-12-25T12:00:00Z')
const HOUR = 60 * 60_000
const nord: ThemeFile = checkTheme(JSON.parse(readFileSync(new URL('test-themes/nord.json', import.meta.url), 'utf8')))
const entry = (id: string, kind: CatalogEntry['kind'], repo: string): CatalogEntry => ({ id, kind, name: id, author: 'Me', description: 'D', repo })
const manifest = (version: string, uses: string[], more = {}) =>
  JSON.stringify({ id: 'counter', name: 'counter', version, author: 'Me', description: 'D', api: 1, uses, ...more })
const counter = (version: string, uses: string[] = ['panels'], more = {}): FakeRepo => ({
  tag: `v${version}`,
  files: { 'manifest.json': manifest(version, uses, more), 'main.mjs': `export default ${JSON.stringify(version)}` },
  notes: 'What changed.',
  digests: true,
})
const server = { id: 'weather', name: 'weather', version: '1.0.0', author: 'Me', description: 'D', server: { url: 'https://mcp.example.test' }, signIn: { kind: 'none' } }

const CATALOG = [entry('nord', 'theme', 'me/themes'), entry('counter', 'extension', 'me/counter'), entry('weather', 'tool', 'me/weather')]
const REPOS = (version = '1.0.0'): Record<string, FakeRepo> => ({
  'me/themes': { tag: 'v1', files: { 'nord.json': JSON.stringify(nord) } },
  'me/counter': counter(version),
  'me/weather': { tag: 'v1', files: { 'server.json': JSON.stringify(server) } },
})

let dirs: string[] = []
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  vi.restoreAllMocks()
})
const tempGarage = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-market-file-')))
  dirs.push(dir)
  return dir
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

// Fails the call, and so the test, on any request to GitHub's API.
const noApi = (fetch: Fetch): Fetch => async (url, init) => {
  if (new URL(url).hostname === 'api.github.com') throw new Error(`Asked GitHub's API: ${url}`)
  return fetch(url, init)
}
const open = (garage: string, fetch: Fetch, now: () => number = () => NOW) => openMarketplace({ garage, fetch, now })
const byId = (entries: MarketEntry[], id: string) => entries.find((e) => e.id === id)!
const mainOf = (garage: string) => readFileSync(join(garage, 'community', 'counter', 'main.mjs'), 'utf8')

describe('the prebuilt file', () => {
  it("lists, installs and updates without asking GitHub's API anything", async () => {
    const garage = tempGarage()
    const first = fakeGitHub(CATALOG, REPOS(), { file: marketFileOf(CATALOG, REPOS(), NOW) })
    const market = open(garage, noApi(first.fetch))
    const listed = await market.listing()
    // One request fills the whole list.
    expect(first.calls).toEqual([MARKET_FILE_URL])
    expect(listed.map((e) => e.problem)).toEqual([undefined, undefined, undefined])
    expect(byId(listed, 'counter').latest).toEqual({ tag: 'v1.0.0', version: '1.0.0', notes: 'What changed.', uses: ['panels'], main: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(byId(listed, 'nord').latest?.preview?.dark.bg).toBe(nord.dark.bg)
    expect(byId(listed, 'weather')).toMatchObject({ latest: { version: '1.0.0' }, server: { url: 'https://mcp.example.test' } })
    expect(market.listedFor('tool').map((e) => e.id)).toEqual(['weather'])

    await market.install('theme', 'nord')
    await market.install('extension', 'counter')
    expect(first.calls).toEqual([MARKET_FILE_URL, 'https://github.com/me/counter/releases/download/v1.0.0/main.mjs'])
    expect(JSON.parse(readFileSync(join(garage, 'community', 'counter', 'installed.json'), 'utf8'))).toMatchObject({
      repo: 'me/counter',
      tag: 'v1.0.0',
      sha256: { 'main.mjs': sha256(Buffer.from(mainOf(garage))) },
    })

    const next = REPOS('1.1.0')
    const second = fakeGitHub(CATALOG, next, { file: marketFileOf(CATALOG, next, NOW) })
    const updated = open(garage, noApi(second.fetch))
    expect(byId(await updated.listing(), 'counter').latest?.version).toBe('1.1.0')
    await updated.install('extension', 'counter')
    expect(mainOf(garage)).toBe('export default "1.1.0"')
    expect(updated.installed()).toMatchObject([{ id: 'nord' }, { id: 'counter', version: '1.1.0', tag: 'v1.1.0' }])
  })

  it('gives the same listing as asking GitHub', async () => {
    const file = marketFileOf(CATALOG, REPOS(), NOW)
    const [fromFile, fromGitHub] = await Promise.all(
      [{ file }, {}].map((options) => open(tempGarage(), fakeGitHub(CATALOG, REPOS(), options).fetch).listing()),
    )
    expect(fromFile).toEqual(fromGitHub)
  })

  it('is used right up to a day old, whatever the hour the job ran', async () => {
    const file = marketFileOf(CATALOG, REPOS(), NOW - MARKET_FILE_FRESH_MS)
    const github = fakeGitHub(CATALOG, REPOS(), { file })
    await open(tempGarage(), noApi(github.fetch)).listing()
    expect(github.calls).toEqual([MARKET_FILE_URL])
  })

  it('says why an entry has no release yet, and lists the rest', async () => {
    const catalog = [...CATALOG, entry('fresh', 'extension', 'me/fresh')]
    const github = fakeGitHub(catalog, REPOS(), { file: marketFileOf(catalog, REPOS(), NOW) })
    const listed = await open(tempGarage(), noApi(github.fetch)).listing()
    expect(byId(listed, 'fresh')).toMatchObject({ problem: 'me/fresh has no published release' })
    expect(byId(listed, 'counter').problem).toBeUndefined()
  })

  it('keeps one entry this Kothar is too old for to itself', async () => {
    const repos = { ...REPOS(), 'me/counter': counter('1.0.0', ['teleport']) }
    const github = fakeGitHub(CATALOG, repos, { file: marketFileOf(CATALOG, repos, NOW) })
    const listed = await open(tempGarage(), noApi(github.fetch)).listing()
    expect(byId(listed, 'counter').problem).toContain('teleport')
    expect(byId(listed, 'nord').latest?.version).toBe(nord.version)
  })
})

describe('without a usable file', () => {
  const good = () => marketFileOf(CATALOG, REPOS(), NOW)
  const edited = (change: (file: ReturnType<typeof good>) => void) => {
    const file = good()
    change(file)
    return file
  }
  const release = (file: ReturnType<typeof good>) => file.entries[1]!.release!
  it.each<[string, unknown]>([
    ['missing', undefined],
    ['over a day old', marketFileOf(CATALOG, REPOS('0.9.0'), NOW - MARKET_FILE_FRESH_MS - 1)],
    ['dated far ahead', marketFileOf(CATALOG, REPOS('0.9.0'), NOW + 48 * HOUR)],
    ['not JSON', '<html>'],
    ['another version', { ...good(), version: 2 }],
    ['undated', { ...good(), generatedAt: 'soon' }],
    ['a catalog entry that fails its check', edited((f) => (f.entries[1]!.entry = { ...CATALOG[1]!, repo: 'https://evil.test/x' }))],
    ["a manifest that isn't its sha256's", edited((f) => (release(f).text = manifest('1.0.0', [])))],
    ['a sha256 that is no such thing', edited((f) => (release(f).assets[1]!.sha256 = 'x'))],
    ["a file Kothar doesn't install", edited((f) => (release(f).assets[1]!.name = '../../evil.mjs'))],
    ['a tag that climbs out of the release', edited((f) => (release(f).tag = '../../..'))],
  ])('asks GitHub when it is %s', async (_, file) => {
    quiet()
    const garage = tempGarage()
    const github = fakeGitHub(CATALOG, REPOS(), { file })
    const market = open(garage, github.fetch)
    expect(byId(await market.listing(), 'counter').latest?.version).toBe('1.0.0')
    expect(github.calls).toContain(MARKETPLACE_URL)
    expect(github.calls).toContain(`${GITHUB_API}/repos/me/counter/releases/latest`)
    await market.install('extension', 'counter')
    expect(mainOf(garage)).toBe('export default "1.0.0"')
  })

  it("falls back on an old file for what GitHub's hourly limit keeps back", async () => {
    const old = marketFileOf(CATALOG, REPOS('0.9.0'), NOW - 40 * HOUR)
    // Since the file: nord moved to another repo, and one entry is new.
    const catalog = [entry('nord', 'theme', 'you/themes'), CATALOG[1]!, entry('late', 'extension', 'me/late')]
    const garage = tempGarage()
    const market = open(garage, fakeGitHub(catalog, REPOS(), { file: old, rateLimited: true }).fetch)
    const listed = await market.listing()
    expect(listed.map((e) => e.id)).toEqual(['nord', 'counter', 'late'])
    expect(byId(listed, 'counter').latest?.version).toBe('0.9.0')
    for (const id of ['nord', 'late']) expect(byId(listed, id).problem).toContain('hourly limit')
  })

  it('shows an old file when GitHub is out of reach, and still says so with none', async () => {
    const offline = (file?: unknown): Fetch => async (url) => {
      if (url === MARKET_FILE_URL && file) return new Response(JSON.stringify(file))
      throw new TypeError('fetch failed')
    }
    const old = marketFileOf(CATALOG, REPOS(), NOW - 40 * HOUR)
    expect(await open(tempGarage(), offline(old)).listing()).toHaveLength(3)
    await expect(open(tempGarage(), offline()).listing()).rejects.toThrow("Couldn't reach the marketplace: fetch failed")
  })

  it('never stands in for another catalog (KOTHAR_MARKETPLACE_URL)', async () => {
    const mine = [entry('counter', 'extension', 'fork/counter')]
    const github = fakeGitHub(mine, { 'fork/counter': counter('7.0.0') }, { file: marketFileOf(CATALOG, REPOS(), NOW) })
    const garage = tempGarage()
    const market = openMarketplace({ garage, fetch: github.fetch, now: () => NOW, url: CATALOG_URL })
    expect((await market.listing()).map((e) => [e.id, e.latest?.version])).toEqual([['counter', '7.0.0']])
    await market.install('extension', 'counter')
    expect(mainOf(garage)).toBe('export default "7.0.0"')
    expect(github.calls).not.toContain(MARKET_FILE_URL)
  })
})

describe('a replaced file', () => {
  // The author uploads another main.mjs under the same tag; the prebuilt file still names the first one.
  const replaced = (version: string): Record<string, FakeRepo> => {
    const repos = REPOS(version)
    repos['me/counter']!.files['main.mjs'] = 'export default "swapped"'
    return repos
  }

  it("is refused, neither link is a way round it, and the installed version stays as it was", async () => {
    const garage = tempGarage()
    await open(garage, fakeGitHub(CATALOG, REPOS(), { file: marketFileOf(CATALOG, REPOS(), NOW) }).fetch).install('extension', 'counter')
    const before = readFileSync(join(garage, 'community', 'counter', 'installed.json'), 'utf8')
    const file = marketFileOf(CATALOG, REPOS('1.1.0'), NOW)
    for (const downloadsFail of [false, true]) {
      const github = fakeGitHub(CATALOG, replaced('1.1.0'), { file, downloadsFail })
      await expect(open(garage, github.fetch).install('extension', 'counter')).rejects.toThrow("me/counter aren't the ones the Marketplace checked")
      expect(github.calls.some((url) => url.endsWith('/releases/latest'))).toBe(false)
    }
    expect(mainOf(garage)).toBe('export default "1.0.0"')
    expect(readFileSync(join(garage, 'community', 'counter', 'installed.json'), 'utf8')).toBe(before)
    expect(readdirSync(join(garage, 'community'))).toEqual(['counter'])
  })

  it('writes nothing on a first install', async () => {
    const garage = tempGarage()
    const github = fakeGitHub(CATALOG, replaced('1.0.0'), { file: marketFileOf(CATALOG, REPOS(), NOW) })
    await expect(open(garage, github.fetch).install('extension', 'counter')).rejects.toThrow('Try again later')
    expect(existsSync(join(garage, 'community', 'counter'))).toBe(false)
  })

  it("installs once the job has checked it, though the first one's bytes are still in memory", async () => {
    const garage = tempGarage()
    let repos = REPOS()
    let file = marketFileOf(CATALOG, repos, NOW)
    const market = open(garage, (url, init) => noApi(fakeGitHub(CATALOG, repos, { file }).fetch)(url, init))
    await market.install('extension', 'counter')
    repos = replaced('1.0.0')
    file = marketFileOf(CATALOG, repos, NOW)
    await market.listing()
    await market.install('extension', 'counter')
    expect(mainOf(garage)).toBe('export default "swapped"')
  })

  it("is held to GitHub's own sha256 when the file can't be used", async () => {
    const repos = REPOS()
    repos['me/counter']!.digests = true
    const github = fakeGitHub(CATALOG, repos)
    const tampered: Fetch = async (url, init) => (url.endsWith('/main.mjs') ? new Response('evil') : github.fetch(url, init))
    const garage = tempGarage()
    await expect(open(garage, tampered).install('extension', 'counter')).rejects.toThrow("aren't the ones")
    await open(garage, github.fetch).install('extension', 'counter')
    expect(mainOf(garage)).toBe('export default "1.0.0"')
  })
})

describe('what the user confirmed', () => {
  const served = () => {
    const state = { repos: REPOS(), time: NOW }
    const fetch: Fetch = (url, init) =>
      noApi(fakeGitHub(CATALOG, state.repos, { file: marketFileOf(CATALOG, state.repos, state.time) }).fetch)(url, init)
    return { state, fetch }
  }

  it('is the release that was shown, though a newer one came out meanwhile', async () => {
    const garage = tempGarage()
    const { state, fetch } = served()
    // The first release's own link still works once there's a newer one, as on GitHub.
    const old = String(state.repos['me/counter']!.files['main.mjs'])
    const market = open(garage, async (url, init) => (url.includes('/v1.0.0/main.mjs') ? new Response(old) : fetch(url, init)))
    await market.listing()
    state.repos = REPOS('2.0.0')
    await market.install('extension', 'counter', { uses: ['panels'] })
    expect(mainOf(garage)).toBe('export default "1.0.0"')
  })

  it.each<[string, FakeRepo]>([
    ['another use', counter('2.0.0', ['panels', 'run'])],
    ['running in the background', counter('2.0.0', ['panels'], { background: true })],
  ])('is never widened: a newer release asking for %s is refused until it has been shown', async (_, wider) => {
    const garage = tempGarage()
    const { state, fetch } = served()
    const market = open(garage, fetch, () => state.time)
    await market.listing()
    state.time += HOUR
    state.repos['me/counter'] = wider
    await expect(market.install('extension', 'counter', { uses: ['panels'] })).rejects.toThrow('counter has a new version that asks for more')
    expect(existsSync(join(garage, 'community', 'counter'))).toBe(false)
    const listed = (await market.listing()).find((entry) => entry.id === 'counter')!.latest!
    await market.install('extension', 'counter', { uses: listed.uses!, background: listed.background })
    expect(mainOf(garage)).toBe('export default "2.0.0"')
  })
})

it('makes every link from the entry’s own repo, whatever the file says', () => {
  const file = marketFileOf(CATALOG, REPOS(), NOW)
  Object.assign(file.entries[1]!.release!.assets[1]!, { download: 'https://evil.test/main.mjs', api: 'https://evil.test/1' })
  const main = checkMarketFile(file).releases.get('extension counter')!.assets[1]!
  expect(main.download).toBe('https://github.com/me/counter/releases/download/v1.0.0/main.mjs')
  expect(main.api).toBe(`${GITHUB_API}/repos/me/counter/releases/assets/1`)
})
