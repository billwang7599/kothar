import { expect, it } from 'vitest'
import { enginePath } from './engine-path.ts'

const home = '/home/me'
const on = (...dirs: string[]) => ({ exists: (dir: string) => dirs.includes(dir), list: () => [] })

it("adds the usual engine folders that exist after the PATH systemd gives, so a service finds them", () => {
  const found = on('/home/me/.local/bin', '/home/me/.bun/bin', '/usr/local/bin', '/usr/bin')
  expect(enginePath('/usr/bin:/bin', home, found)).toBe('/usr/bin:/bin:/home/me/.local/bin:/home/me/.bun/bin:/usr/local/bin')
})

it('keeps a PATH set on purpose first, each folder once', () => {
  expect(enginePath('/opt/tools/bin:/home/me/.local/bin', home, on('/home/me/.local/bin'))).toBe('/opt/tools/bin:/home/me/.local/bin')
})

it("adds nvm's Node versions, newest first", () => {
  const nvm = '/home/me/.nvm/versions/node'
  const found = { exists: (dir: string) => dir.startsWith(nvm), list: () => ['v20.11.1', 'v22.3.0', 'v9.0.0', 'system'] }
  expect(enginePath('', home, found)).toBe([`${nvm}/v22.3.0/bin`, `${nvm}/v20.11.1/bin`, `${nvm}/v9.0.0/bin`].join(':'))
})

it('works with no PATH at all (env -i)', () => {
  expect(enginePath(undefined, home, on('/usr/bin'))).toBe('/usr/bin')
})
