import { expect, it } from 'vitest'
import { fullDiskAccess, tccDatabase } from './full-disk-access.ts'

const failing = (code?: string) => () => {
  throw Object.assign(new Error('no'), code === undefined ? {} : { code })
}

it("reads Full Disk Access from whether the user's TCC database opens", () => {
  const opened: string[] = []
  expect(fullDiskAccess('/Users/x', (path) => void opened.push(path))).toBe('on')
  expect(opened).toEqual(['/Users/x/Library/Application Support/com.apple.TCC/TCC.db'])
  expect(tccDatabase('/h')).toBe('/h/Library/Application Support/com.apple.TCC/TCC.db')
})

it('is off when macOS refuses the open', () => {
  expect(fullDiskAccess('/h', failing('EPERM'))).toBe('off')
  expect(fullDiskAccess('/h', failing('EACCES'))).toBe('off')
})

it("is unknown when the database can't be checked", () => {
  expect(fullDiskAccess('/h', failing('ENOENT'))).toBe('unknown')
  expect(fullDiskAccess('/h', failing())).toBe('unknown')
})
