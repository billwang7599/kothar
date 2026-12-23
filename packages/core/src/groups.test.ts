import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GROUPS_FILE, openGroups, parseGroups, RESTORED_GROUP } from './groups.ts'
import { MAX_GROUP_NAME, type ChatInfo, type CoreMessage } from './shared.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const garage = () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-groups-'))
  dirs.push(dir)
  return dir
}

describe('parseGroups', () => {
  it('reads groups in order and skips what isn’t one', () => {
    const text = JSON.stringify({
      groups: [{ id: 'a1', name: ' Work ' }, { id: 'a1', name: 'Again' }, { id: 'Bad id', name: 'X' }, { id: 'b2', name: '' }, 3, { id: 'c3', name: 'Play' }],
    })
    expect(parseGroups(text)).toEqual([
      { id: 'a1', name: 'Work' },
      { id: 'c3', name: 'Play' },
    ])
    expect(parseGroups('[{"id":"x","name":"Y"}]')).toEqual([{ id: 'x', name: 'Y' }])
    expect(parseGroups('not json')).toEqual([])
    expect(parseGroups(undefined)).toEqual([])
  })
})

// Spaces in sidebar order, each in the group given.
const spaces = (groups: (string | undefined)[]) =>
  groups.map((group, order) => ({ id: `s${order}`, name: `S${order}`, order, ...(group ? { group } : {}) }) as ChatInfo)

describe('openGroups', () => {
  it('creates, renames, moves and removes groups in groups.json, telling everyone', () => {
    const dir = garage()
    const sent: CoreMessage[] = []
    const groups = openGroups({ garage: dir, broadcast: (m) => sent.push(m) })
    const a = groups.create('A')
    const b = groups.create('B')
    groups.move(b.id, 0)
    groups.rename(a.id, ' Renamed ')
    expect(groups.list().map((g) => g.name)).toEqual(['B', 'Renamed'])
    expect(sent.at(-1)).toEqual({ type: 'groups.updated', groups: groups.list() })
    expect(JSON.parse(readFileSync(join(dir, GROUPS_FILE), 'utf8'))).toEqual({ groups: groups.list() })
    expect(() => groups.create(' ')).toThrow(/name/)
    expect(() => groups.create('x'.repeat(MAX_GROUP_NAME + 1))).toThrow(/characters/)
    expect(() => groups.move(a.id, 0.5)).toThrow(/number/)
    expect(() => groups.remove('nope')).toThrow(/group/)
    groups.remove(b.id)
    expect(groups.has(b.id)).toBe(false)
    expect(openGroups({ garage: dir, broadcast: () => {} }).list()).toEqual([{ id: a.id, name: 'Renamed' }])
  })

  it('keeps a damaged file aside, never over one kept earlier, and rebuilds the groups spaces still name', () => {
    const dir = garage()
    const now = () => new Date('2026-12-23T06:00:00.000Z')
    const aside = join(dir, `${GROUPS_FILE}.damaged-2026-12-23T06-00-00-000Z`)
    writeFileSync(aside, 'kept earlier')
    const damaged = '{"groups":[{"id":"a298a4bf","name":"Wo'
    writeFileSync(join(dir, GROUPS_FILE), damaged)
    const sent: CoreMessage[] = []
    const groups = openGroups({ garage: dir, broadcast: (m) => sent.push(m), now })
    expect(groups.list()).toEqual([])
    expect(readFileSync(aside, 'utf8')).toBe('kept earlier')
    expect(readFileSync(`${aside}-2`, 'utf8')).toBe(damaged)
    groups.rebuild(spaces(['a298a4bf', undefined, 'bb12', 'a298a4bf', 'Bad id']))
    expect(groups.list()).toEqual([
      { id: 'a298a4bf', name: RESTORED_GROUP },
      { id: 'bb12', name: `${RESTORED_GROUP} 2` },
    ])
    expect(sent.at(-1)).toEqual({ type: 'groups.updated', groups: groups.list() })
    expect(JSON.parse(readFileSync(join(dir, GROUPS_FILE), 'utf8'))).toEqual({ groups: groups.list() })
    // Only once, and never for a file that read fine.
    groups.rebuild(spaces(['cc']))
    expect(openGroups({ garage: dir, broadcast: () => {} }).list()).toHaveLength(2)
    const fine = openGroups({ garage: dir, broadcast: () => {} })
    fine.rebuild(spaces(['dd']))
    expect(fine.list()).toHaveLength(2)
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })
})
