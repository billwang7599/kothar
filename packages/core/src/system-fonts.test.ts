import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parseFcList, parseSystemProfiler, styleWeight, systemFonts } from './system-fonts.ts'

// The route serves whatever the listing gives; the machine's own fonts are never read in tests.
vi.mock('./system-fonts.ts', async (original) => ({
  ...(await original<typeof import('./system-fonts.ts')>()),
  cachedSystemFonts: () => Promise.resolve([{ family: 'Helvetica Neue', weights: [300, 400, 700] }]),
}))

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

it('reads weights from style names', () => {
  expect(styleWeight('Regular')).toBe(400)
  expect(styleWeight('Italic')).toBe(400)
  expect(styleWeight('Light Italic')).toBe(300)
  expect(styleWeight('SemiBold')).toBe(600)
  expect(styleWeight('Demi Bold')).toBe(600)
  expect(styleWeight('ExtraLight')).toBe(200)
  expect(styleWeight('UltraLight')).toBe(200)
  expect(styleWeight('Bold Italic')).toBe(700)
  expect(styleWeight('Extra Bold')).toBe(800)
  expect(styleWeight('Heavy')).toBe(900)
  expect(styleWeight('W3')).toBeUndefined()
})

it('lists macOS families once each, sorted, with their weights, leaving out hidden and disabled ones', () => {
  const json = JSON.stringify({
    SPFontsDataType: [
      { typefaces: [{ family: 'Times New Roman', style: 'Bold' }, { family: 'Times New Roman', style: 'Regular' }] },
      { typefaces: [{ family: 'Times New Roman', style: 'Bold Italic' }] },
      { typefaces: [{ family: 'avenir', style: 'Light' }] },
      { typefaces: [{ family: '.SF NS', style: 'Regular' }] },
      { enabled: 'no', typefaces: [{ family: 'Gone', style: 'Regular' }] },
      { typefaces: [{ family: 'Osaka', style: 'W3' }] },
    ],
  })
  expect(parseSystemProfiler(json)).toEqual([
    { family: 'avenir', weights: [300] },
    { family: 'Osaka', weights: [] },
    { family: 'Times New Roman', weights: [400, 700] },
  ])
})

it('lists Linux families from fc-list', () => {
  expect(parseFcList('DejaVu Sans\tBold\nDejaVu Sans\tBook\nNoto Sans\tLight\n\n')).toEqual([
    { family: 'DejaVu Sans', weights: [400, 700] },
    { family: 'Noto Sans', weights: [300] },
  ])
})

it('asks the right command per platform, and gives an empty list when it fails or the platform has none', async () => {
  const exec = vi.fn(async (command: string) => (command === 'fc-list' ? 'Ubuntu\tRegular\n' : JSON.stringify({ SPFontsDataType: [] })))
  expect(await systemFonts('linux', exec)).toEqual([{ family: 'Ubuntu', weights: [400] }])
  expect(exec).toHaveBeenLastCalledWith('fc-list', ['--format', '%{family[0]}\t%{style[0]}\n'])
  expect(await systemFonts('darwin', exec)).toEqual([])
  expect(exec).toHaveBeenLastCalledWith('system_profiler', ['SPFontsDataType', '-json'])
  expect(await systemFonts('linux', () => Promise.reject(new Error('no fc-list')))).toEqual([])
  expect(await systemFonts('win32', exec)).toEqual([])
})

it('GET /fonts serves the list to the UI with its token, and only with it', async () => {
  const { openCore } = await import('./core.ts')
  const { startServer } = await import('./server.ts')
  const { createFakeAdapter } = await import('./adapters/fake.ts')
  const { sandboxingMachine } = await import('./adapters/test-machine.ts')
  const garage = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  const core = openCore({ garage, adapters: [createFakeAdapter(undefined, 0)], defaultEngine: 'fake', machine: sandboxingMachine })
  cleanups.push(() => {
    core.close()
    rmSync(garage, { recursive: true, force: true })
  })
  const server = await startServer({ core, port: 0, uiOrigin: 'http://localhost:4318', token: 'test-token-0123456789' })
  cleanups.push(() => server.close())
  const base = `http://127.0.0.1:${server.port}/fonts`
  expect((await fetch(`${base}?token=wrong`)).status).toBe(401)
  const response = await fetch(`${base}?token=test-token-0123456789`)
  expect(response.status).toBe(200)
  expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:4318')
  expect(await response.json()).toEqual([{ family: 'Helvetica Neue', weights: [300, 400, 700] }])
})
