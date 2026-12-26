import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openSettings, seedNewInstall } from './settings-file.ts'
import { DEFAULT_WORKER_LIMIT, NEW_INSTALL_WORKER_LIMIT, openWorkers } from './workers.ts'

const temps: string[] = []
afterEach(() => temps.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-settings-')))
  temps.push(dir)
  return dir
}

describe('openSettings', () => {
  it('starts with no engines, and saves the same object it read', () => {
    const garage = tempDir()
    const { settings, save } = openSettings(garage)

    expect(settings.engines).toEqual({})
    expect(existsSync(join(garage, 'settings.json'))).toBe(false)
    settings.workFolder = '/work'
    save()
    expect(openSettings(garage).settings.workFolder).toBe('/work')
  })

  describe('the subagent limit', () => {
    const limitOf = (garage: string) => {
      const { settings, save } = openSettings(garage)
      return openWorkers({ settings, saveSettings: save, broadcast: () => {} }).limit()
    }

    it('starts a new install at 2', () => {
      expect(NEW_INSTALL_WORKER_LIMIT).toBe(2)
      const garage = tempDir()
      seedNewInstall(garage, 'always-ask')
      expect(limitOf(garage)).toBe(2)
      expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).workers).toEqual({ limit: 2 })
    })

    it('keeps 4 for an install from before, which saved no limit, without rewriting its settings', () => {
      const garage = tempDir()
      const before = JSON.stringify({ engines: {}, workers: { start: false } })
      writeFileSync(join(garage, 'settings.json'), before)
      seedNewInstall(garage, 'always-ask')
      expect(limitOf(garage)).toBe(DEFAULT_WORKER_LIMIT)
      expect(DEFAULT_WORKER_LIMIT).toBe(4)
      expect(readFileSync(join(garage, 'settings.json'), 'utf8')).toBe(before)
    })

    it('keeps a limit an install saved, and saves one set to either default', () => {
      const garage = tempDir()
      writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, workers: { limit: -1 } }))
      expect(limitOf(garage)).toBe(-1)
      const { settings, save } = openSettings(garage)
      openWorkers({ settings, saveSettings: save, broadcast: () => {} }).set({ limit: NEW_INSTALL_WORKER_LIMIT })
      expect(limitOf(garage)).toBe(NEW_INSTALL_WORKER_LIMIT)
      openWorkers({ settings, saveSettings: save, broadcast: () => {} }).set({ limit: DEFAULT_WORKER_LIMIT })
      expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).workers).toEqual({ limit: 4 })
    })
  })
})
