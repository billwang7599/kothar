import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { until } from '@kothar/core/test-wait'
import { afterEach, expect, it } from 'vitest'
import { fallbackDirs, fixPath, loginShellPath, mergePaths } from './shell-path.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

// A stand-in login shell: prints a banner the way some rc files do, then runs the command it's given.
function fakeShell(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-shell-'))
  dirs.push(dir)
  const shell = join(dir, 'shell')
  writeFileSync(shell, `#!/bin/sh\n${body}\n`)
  chmodSync(shell, 0o755)
  return shell
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

it('merges PATHs in order, each folder once', () => {
  expect(mergePaths('/a:/b', undefined, '/b:/c::/a')).toBe('/a:/b:/c')
})

it("reads the login shell's PATH past anything its rc files print", async () => {
  const shell = fakeShell(`echo 'Welcome!'\nPATH=/opt/nvm/bin:/usr/bin\nexport PATH\nexec /bin/sh -c "$2"`)
  expect(await loginShellPath(shell)).toBe('/opt/nvm/bin:/usr/bin')
})

it('gives up on a shell that fails', async () => {
  expect(await loginShellPath(fakeShell('exit 3'))).toBeUndefined()
  expect(await loginShellPath('/no/such/shell')).toBeUndefined()
})

it('ends a shell stuck in its rc file, which ignores a plain kill, when the app quits', async () => {
  const shell = fakeShell(`trap '' TERM\necho $$ > "$0.pid"\nwhile :; do sleep 0.1; done`)
  const quitting = new AbortController()
  const path = loginShellPath(shell, undefined, quitting.signal)
  await until(() => existsSync(`${shell}.pid`) && readFileSync(`${shell}.pid`, 'utf8') !== '')
  quitting.abort()
  expect(await path).toBeUndefined()
  const pid = Number(readFileSync(`${shell}.pid`, 'utf8'))
  await until(() => !alive(pid), { what: 'the shell to end' })
})

it("puts the login shell's PATH ahead of the one a Finder launch gets", async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' }
  await fixPath(env, async () => '/Users/me/.nvm/versions/node/v26/bin:/opt/homebrew/bin:/usr/bin')
  expect(env.PATH).toBe('/Users/me/.nvm/versions/node/v26/bin:/opt/homebrew/bin:/usr/bin:/bin')
})

it('falls back to the usual install folders when the shell gives nothing', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' }
  await fixPath(env, async () => undefined)
  expect(env.PATH).toBe([...fallbackDirs(), '/usr/bin', '/bin'].join(':'))
})
