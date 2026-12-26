import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openUploads } from './uploads.ts'

const DAY = 24 * 60 * 60 * 1000
let garage: string
beforeEach(() => void (garage = mkdtempSync(join(tmpdir(), 'kothar-uploads-'))))
afterEach(() => rmSync(garage, { recursive: true, force: true }))

const startDaysOn = (days: number) => openUploads(garage, () => new Date(Date.now() + days * DAY)).sweep()

it('keeps a big file waiting in an unsent draft for 30 days of starts, then sweeps it', async () => {
  const { id } = await openUploads(garage).receive(Readable.from([Buffer.from('big')]))
  startDaysOn(29)
  expect(existsSync(join(garage, 'uploads', id))).toBe(true)
  startDaysOn(31)
  expect(existsSync(join(garage, 'uploads', id))).toBe(false)
})

it('counts a file handed back by Undo from when it was handed back, however old it is', () => {
  const sent = join(garage, 'sent.bin')
  writeFileSync(sent, 'big')
  const old = new Date(Date.now() - 90 * DAY)
  utimesSync(sent, old, old)
  const { id } = openUploads(garage).stage(sent)
  startDaysOn(1)
  expect(existsSync(join(garage, 'uploads', id))).toBe(true)
})
