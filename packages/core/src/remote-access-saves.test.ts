// devices.json when the disk says no: a full disk part-way through a write, and what reaches the disk before the
// rename. Its own file because it stands in for node:fs, which the server tests in remote-access.test.ts mustn't share.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEVICES_FILE, handleAccessRequest, openRemoteAccess, SEEN_FILE } from './remote-access.ts'

// What the stand-in node:fs does: `full` makes a write to a devices file put down a few bytes, then fail as a full disk
// does; `calls` records, in order, writes, flushes and renames of devices files.
const disk = vi.hoisted(() => ({ full: false, calls: [] as string[], fds: new Map<number, string>() }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const ours = (path: unknown) => /devices(-seen)?\.json/.test(String(path))
  const nameOf = (target: unknown) => (typeof target === 'number' ? disk.fds.get(target) : String(target))
  const mocked = {
    ...fs,
    openSync: (path: string, ...rest: unknown[]) => {
      const fd = (fs.openSync as (...args: unknown[]) => number)(path, ...rest)
      if (ours(path)) disk.fds.set(fd, String(path))
      return fd
    },
    closeSync: (fd: number) => (disk.fds.delete(fd), fs.closeSync(fd)),
    writeFileSync: (target: unknown, data: unknown, ...rest: unknown[]) => {
      const name = nameOf(target)
      if (ours(name)) {
        disk.calls.push(`write ${name}`)
        if (disk.full) {
          ;(fs.writeFileSync as (...args: unknown[]) => void)(target, String(data).slice(0, 7), ...rest)
          throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
        }
      }
      return (fs.writeFileSync as (...args: unknown[]) => void)(target, data, ...rest)
    },
    fsyncSync: (fd: number) => {
      if (ours(nameOf(fd))) disk.calls.push(`fsync ${nameOf(fd)}`)
      return fs.fsyncSync(fd)
    },
    renameSync: (from: string, to: string) => {
      if (ours(to)) disk.calls.push(`rename ${to}`)
      return fs.renameSync(from, to)
    },
  }
  return { ...mocked, default: mocked }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  disk.full = false
  disk.calls.length = 0
})

const tempGarage = () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-access-saves-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  return garage
}
function clock(start = 1_000_000) {
  let at = start
  return { now: () => at, advance: (ms: number) => (at += ms) }
}
const onDisk = (garage: string) => JSON.parse(readFileSync(join(garage, DEVICES_FILE), 'utf8')) as { devices: { id: string }[] }
const ids = (garage: string) => onDisk(garage).devices.map((d) => d.id)

describe('devices.json on a full disk', () => {
  it('signs a device out at once even when the sign-out cannot be saved, says so, and saves it with the next write', () => {
    const garage = tempGarage()
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    const stolen = access.issue('Stolen')
    const kept = access.issue('Kept')
    const closed: string[] = []
    access.onRevoke((id) => closed.push(id))

    disk.full = true
    const reply = handleAccessRequest(access, { kind: 'cli' }, { type: 'access.device.revoke', deviceId: stolen.deviceId })
    // Signed out now: its sockets are told to close, and its token works nowhere.
    expect(closed).toEqual([stolen.deviceId])
    expect(access.verify(stolen.token)).toBeUndefined()
    expect(access.devices().map((d) => d.id)).toEqual([kept.deviceId])
    // The truth: signed out until a restart, and the sign-out must be repeated if one comes first.
    expect(reply).toMatchObject({ type: 'access.devices', devices: [expect.objectContaining({ id: kept.deviceId })] })
    const { warning } = reply as { warning?: string }
    expect(warning).toMatch(/disk is full/)
    expect(warning).toMatch(/signed out now/)
    expect(warning).toMatch(/restarts.*sign it out again/)
    // Still on disk, whole; no temp file left behind.
    expect(ids(garage)).toEqual([stolen.deviceId, kept.deviceId])
    expect(readdirSync(garage)).toEqual([DEVICES_FILE])
    // A list says so too, while it lasts.
    expect(handleAccessRequest(access, { kind: 'cli' }, { type: 'access.devices.list' })).toMatchObject({ warning })

    // The next write that works carries the sign-out: a new device never brings the old one back.
    disk.full = false
    const added = access.issue('New')
    expect(ids(garage)).toEqual([kept.deviceId, added.deviceId])
    expect(access.unsaved()).toBeUndefined()
    expect(handleAccessRequest(access, { kind: 'cli' }, { type: 'access.devices.list' })).not.toHaveProperty('warning')
    const restarted = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    expect(restarted.verify(stolen.token)).toBeUndefined()
    expect(restarted.verify(kept.token)).toBe(kept.deviceId)
  })

  it('tries the unsaved sign-out again as devices are seen, at most once a minute', () => {
    const time = clock()
    const garage = tempGarage()
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box', now: time.now })
    const stolen = access.issue('Stolen')
    const kept = access.issue('Kept')
    disk.full = true
    access.revoke(stolen.deviceId)
    expect(access.unsaved()).toBeTruthy()
    // Room again, but less than a minute on: no rewrite yet.
    disk.full = false
    time.advance(30_000)
    expect(access.verify(kept.token)).toBe(kept.deviceId)
    expect(ids(garage)).toContain(stolen.deviceId)
    time.advance(30_000)
    expect(access.verify(kept.token)).toBe(kept.deviceId)
    expect(ids(garage)).toEqual([kept.deviceId])
    expect(access.unsaved()).toBeUndefined()
  })

  it("adds no device it can't save, and hands out no token for one", () => {
    const garage = tempGarage()
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    const kept = access.issue('Kept')
    disk.full = true
    expect(() => access.issue('New')).toThrow(/ENOSPC/)
    expect(access.devices().map((d) => d.id)).toEqual([kept.deviceId])
    expect(ids(garage)).toEqual([kept.deviceId])
    expect(readdirSync(garage)).toEqual([DEVICES_FILE])
  })

  it('keeps the old name when a new one cannot be saved, says why, and tells no window', () => {
    const garage = tempGarage()
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    const { deviceId, token } = access.issue('iPhone')
    const heard = vi.fn()
    access.onChange(heard)
    const rename = (name: string) => handleAccessRequest(access, { kind: 'window' }, { type: 'access.device.rename', deviceId, name })
    disk.full = true
    expect(rename('Kitchen iPad')).toEqual({
      type: 'access.error',
      request: 'access.device.rename',
      deviceId,
      message: "Kothar couldn't save the new name (the disk is full).",
    })
    expect(access.devices()[0]!.name).toBe('iPhone')
    expect(heard).not.toHaveBeenCalled()
    expect(readdirSync(garage)).toEqual([DEVICES_FILE])
    disk.full = false
    disk.calls.length = 0
    expect(rename('Kitchen iPad')).toMatchObject({ renamed: deviceId, devices: [{ name: 'Kitchen iPad' }] })
    // Flushed before it takes the old file's place, as every write of devices.json is.
    const file = join(garage, DEVICES_FILE)
    expect(disk.calls).toEqual([`write ${file}.tmp`, `fsync ${file}.tmp`, `rename ${file}`])
    expect(access.verify(token)).toBe(deviceId)
  })

  it('flushes devices.json to disk before the rename, and skips that for the last-seen hint', () => {
    const time = clock()
    const garage = tempGarage()
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box', now: time.now })
    const { token } = access.issue('Mac')
    const file = join(garage, DEVICES_FILE)
    expect(disk.calls).toEqual([`write ${file}.tmp`, `fsync ${file}.tmp`, `rename ${file}`])
    disk.calls.length = 0
    access.verify(token)
    const seen = join(garage, SEEN_FILE)
    expect(disk.calls).toEqual([`write ${seen}.tmp`, `rename ${seen}`])
  })

  it('a full disk while marking a device seen locks nobody out and leaves nothing behind', () => {
    const garage = tempGarage()
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    const { token, deviceId } = access.issue('Mac')
    disk.full = true
    expect(access.verify(token)).toBe(deviceId)
    expect(readdirSync(garage)).toEqual([DEVICES_FILE])
  })
})
