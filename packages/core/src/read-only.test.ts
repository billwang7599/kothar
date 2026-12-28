import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { isReadOnlyCommand, isSecret, mentionsSecret, searchReachesSecret } from './read-only.ts'
import { secretPathsOf } from './secret-names.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-read-')))
const home = join(root, 'home')
const garage = join(home, 'Library', 'Application Support', 'Kothar')
const project = join(home, 'code', 'app')
mkdirSync(join(home, '.ssh'), { recursive: true })
mkdirSync(join(garage, 'accounts'), { recursive: true })
mkdirSync(project, { recursive: true })
const context = { cwd: project, home, secrets: secretPathsOf(home, garage) }
afterAll(() => rmSync(root, { recursive: true, force: true }))

// What a real shell prints for a script. spawnSync blocks the test runner, so Vitest's own timeout can't stop a stuck
// shell: it gets a time limit here and fails by name.
const LIMIT_MS = 45_000
const printed = (shell: string, args: string[], cwd: string, script: string, limitMs = LIMIT_MS) => {
  const { error, stdout } = spawnSync(shell, args, { cwd, encoding: 'utf8', input: script, timeout: limitMs, killSignal: 'SIGKILL' })
  if (error) throw new Error(`${shell} didn't finish the test's script within ${limitMs} ms, or couldn't run: ${error.message}`)
  return stdout
}

const READ_ONLY = [
  'ls',
  'ls -la src',
  'ls ~',
  'ls *.ts',
  'cat package.json',
  'cat /etc/hosts',
  'head -n 20 src/a.ts',
  'tail -n 5 log.txt',
  'wc -l src/*.ts',
  'pwd',
  'which node',
  'echo hello world',
  "echo 'a; rm -rf ~'",
  'grep -n foo src/a.ts',
  'grep -rn TODO src',
  'rg foo',
  'rg -n "useState" packages/ui',
  'find . -name "*.ts" -type f',
  'tree -L 2',
  'du -sh .',
  'df -h',
  'stat package.json',
  'file README.md',
  'git status',
  'git status --short',
  'git log --oneline -20',
  'git diff HEAD~1',
  'git show HEAD:package.json',
  'git branch',
  'git branch -a -vv',
  'git branch --list "feat/*"',
  'git branch --show-current',
  'git rev-parse --abbrev-ref HEAD',
  'git ls-files',
  'git blame src/a.ts',
  'git remote -v',
  'git -C ../other status',
  'git --no-pager log -1',
  'git stash list',
  'git tag',
  'git config --get user.name',
  "sed -n '1,20p' src/a.ts",
  'cat src/a.ts | head -20',
  'ls | wc -l',
  'git log --oneline | grep fix | head',
  'cd src && ls',
  'ls src; ls test',
  'ls nope || echo missing',
  'ls nope 2>/dev/null',
  'ls 2>&1 | head',
  'cat .env.example',
  'sort names.txt | uniq -c',
  'date +%Y',
  'cat src/[ab].ts',
  'ls src/[^a]*.ts',
  // Moving between folders.
  'cd src && cat a.ts',
  'cd packages/core && ls && grep -rn foo src',
  'cd packages/core; ls; cd ../ui; grep -rn foo src',
  'cd ../other && git status && git log --oneline -5 | head -3',
  'cd nope || cat package.json',
  'cd src && cat ../package.json || echo missing',
  'cd ~/code/app && grep -rn foo .',
  'cd ~ && ls',
  'git -C packages/core log',
  'git -C packages/core diff -- ../ui/a.ts',
  // Values attached to short options.
  'head -n20 package.json',
  'tail -c+100 log.txt',
  'grep -A3 x package.json',
  'grep -rnA3 x src',
  'grep -rnE "/api/.*" src',
  'grep -rne ".*foo" src',
  'grep -rnefoo src',
  'grep -rn -e foo src',
  'cd ~ && grep -rn foo code/app',
  'rg -g"*.ts" -tjs foo src',
  'rg -g*.ts foo',
  'cut -d/ -f1-3 names.txt',
  'cut -d. -f2 names.txt',
  'sort -t/ -k2,2 names.txt',
  'git log -SisReadOnlyCommand -n5',
  'find . -maxdepth 2 -newer package.json',
  'cat README.MD src/ENV.ts',
]

const ASKS = [
  // Writes, redirects and pipes into writers.
  'ls > x',
  'ls >> x',
  'ls &> x',
  'cat a | tee b',
  'echo hi > /etc/hosts',
  'cat < a',
  'touch x',
  'rm -rf build',
  'mkdir x',
  // find and git that change things.
  'find . -delete',
  'find . -name x -exec rm {} \\;',
  'find . -execdir sh -c x \\;',
  'find . -fprint out',
  'git branch -D x',
  'git branch -d x',
  'git branch -m a b',
  'git branch newbranch',
  'git tag v1',
  'git checkout main',
  'git commit -m x',
  'git push',
  'git -c core.pager=evil log',
  'git config user.name x',
  'git remote add x y',
  'git stash',
  'git reflog expire --all',
  'git diff --output=x',
  // Substitution and expansion.
  'echo $(rm -rf ~)',
  'echo `rm -rf ~`',
  'cat <(rm x)',
  'echo $HOME',
  'echo "$(id)"',
  'cat ${HOME}/x',
  // Chains with a writer.
  'ls && rm x',
  'ls; rm x',
  'ls || rm x',
  'ls & rm x',
  'ls &',
  // Commands that run other commands.
  'FOO=1 ls',
  'sudo ls',
  'xargs rm',
  'ls | xargs cat',
  'env ls',
  'sh -c ls',
  'bash -c "ls"',
  "awk '{system(\"rm x\")}'",
  "sed -i 's/a/b/' x",
  "sed 's/a/b/w out' x",
  "sed -n '1e rm x' a",
  'rg --pre ./evil foo',
  'sort -o out in',
  'uniq in out',
  'tree -o out',
  './script.sh',
  '/bin/ls',
  'node -e 1',
  'npm test',
  'unknownprogram',
  'ls "unterminated',
  'ls |',
  // Secrets.
  'cat ~/.ssh/id_rsa',
  'ls ~/.ssh',
  'cat ~/.aws/credentials',
  'rg foo .env',
  'cat .env',
  'cat config/.env.local',
  'cat ~/.netrc',
  'cd ~/.ssh && ls',
  'cd ~ && cat .ssh/id_rsa',
  'cat ~/.s*/id_rsa',
  'cat .e*',
  'grep -r password ~',
  'rg token ~',
  `cat "${garage}/accounts/claude-code.json"`,
  'cat ~/Library/Application\\ Support/Kothar/accounts/x.json',
  'git -C ~/.ssh log',
  'grep -r key ~/.gnupg',
  // Bracket globs that could match one.
  'cat ~/.docker/[c]onfig.json',
  'cat ~/.docker/[^x]onfig.json',
  'cat ~/.docker/[*c]onfig.json',
  'cat ~/.docker/c[[:alpha:]]nfig.json',
  'cat ~/.pi/agent/[^x]uth.json',
  'ls ~/L[i]brary',
  'ls ~/L[*i]brary',
  'ls ~/L[?*i]brary',
  'ls ~/[[:upper:]]ibrary',
  'ls ~/L[unclosed',
  // Folders the shell may still be in, or may have moved to.
  'cd /nope || cat ../../.docker/config.json',
  'cd /nope; cat ../../.docker/config.json',
  'cd /nope\ncat ../../.docker/config.json',
  'cd /nope && ls || cat ../../.docker/config.json',
  'cd /nope && ls; cat ../../.docker/config.json',
  'ls || cd /nope; cat ../../.docker/config.json',
  'cd /nope | cat ../../.docker/config.json',
  'cd /nope | ls; cat ../../.docker/config.json',
  'ls | cd /nope; cat ../../.docker/config.json',
  'ls | cd ~/.docker && cat config.json',
  'cd /nope || grep -r key ../..',
  'cd /nope || cat ../../.docker/c*',
  'cd ~/.docker || ls; cat config.json',
  'cd ~/.docker; ls; cd /nope; cat config.json',
  'cd -P && cat .docker/config.json',
  'cd -- && cat .docker/config.json',
  'cd - && cat a',
  // Judged as if the cd had worked, too.
  'cd ~ || grep -r key .',
  'cd +1 && cat a',
  'cd "" && cat a',
  'pushd src && cat a',
  'popd; cat a',
  'CDPATH=~ cd src && cat a',
  '(cd src && cat a)',
  '{ cd src; cat a; }',
  'cd src & cat a',
  'git -C ../../x diff --no-index /dev/null ../.docker/config.json',
  'git -C . -C ../../.docker grep --no-index x',
  // Capitals, which Mac disks usually ignore.
  'cat ~/.DOCKER/config.json',
  'cat ~/.docker/CONFIG.JSON',
  'cat ~/.docKer/config.json',
  'cat ~/.Netrc',
  'cat ~/.DOCKER/c*',
  'cat ~/.docker/C*',
  'ls ~/LIB*',
  'cat .ENV',
  'cat .Env.Local',
  'cat keys/ID_RSA',
  'grep -r key ~/LIBRARY',
  'cd ~/.DOCKER && cat config.json',
  // Paths attached to a short option.
  `grep -f${home}/.docker/config.json x`,
  `grep -nf${home}/.docker/config.json x`,
  'grep -f../../.docker/config.json x',
  'grep -nHf../../.docker/config.json x',
  'grep -f.env x',
  'grep -vfid_rsa x',
  `rg -f${home}/.netrc x`,
  'cd ~/.docker && grep -vfconfig.json x',
  'grep -refoo ~',
  'grep -rf/dev/null ~',
  'rg -efoo ~',
  // An option's value that looks like a pattern option: the one operand is the pattern, not a folder.
  'cd ~ && grep -r --exclude -ex key',
  'cd ~ && grep -r --exclude-dir -fx key',
  'cd ~ && grep -r --include -ex key',
  'cd ~ && grep -r --exclude -e key',
  'cd ~ && rg --hidden -g -ex key',
  'cd ~ && rg --hidden --glob -ex key',
  'cd ~ && rg --hidden -g -e key',
  'cd ~ && grep -r -- -e',
]

describe('read-only commands', () => {
  it.each(READ_ONLY)('runs without asking: %s', (command) => {
    expect(isReadOnlyCommand(command, context)).toBe(true)
  })
  it.each(ASKS)('asks: %s', (command) => {
    expect(isReadOnlyCommand(command, context)).toBe(false)
  })
  // A glob of many * and ? used to become an expression that backtracked once per wildcard against each secret's name.
  it('answers a glob of many wildcards at once, as its shortest form does', () => {
    for (const [glob, short] of [
      [`~/${'*?'.repeat(40)}x`, `~/${'?'.repeat(40)}*x`],
      [`~/L${'*'.repeat(200)}y`, '~/L*y'],
      [`~/${'*?'.repeat(3)}`, '~/???*'],
    ]) {
      const started = performance.now()
      expect(isReadOnlyCommand(`cat ${glob}`, context), glob).toBe(isReadOnlyCommand(`cat ${short}`, context))
      expect(performance.now() - started).toBeLessThan(2000)
    }
    expect(isReadOnlyCommand('cat ~/???*', context)).toBe(false)
  })
  it('asks at once for a glob far too long to be a file name', () => {
    for (const glob of ['*a'.repeat(500_000), '[a]'.repeat(300_000)]) {
      const started = performance.now()
      expect(isReadOnlyCommand(`cat src/${glob}`, context)).toBe(false)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  })
  it('asks before a glob that matches a key file outside the home secrets, only where there is one', () => {
    const keys = join(root, 'keys')
    mkdirSync(keys)
    writeFileSync(join(keys, 'id_rsa'), 'fake')
    for (const glob of ['id_*', 'id_rs?', 'id_rs[a]', '[^x]d_rsa', '*']) {
      expect(isReadOnlyCommand(`cat ${glob}`, { ...context, cwd: keys }), glob).toBe(false)
      expect(isReadOnlyCommand(`cat ${glob}`, context), glob).toBe(true)
    }
    expect(isReadOnlyCommand('cat *.pub', { ...context, cwd: keys })).toBe(true)
  })
  it('follows a link before the .. after it, as the system does', () => {
    const place = join(root, 'links')
    const there = { cwd: join(place, 'work'), home: place, secrets: secretPathsOf(place, join(place, 'garage')) }
    for (const folder of ['.docker/deep', 'work', 'other']) mkdirSync(join(place, folder), { recursive: true })
    for (const file of ['.docker/config.json', 'work/config.json']) writeFileSync(join(place, file), 'fake')
    symlinkSync(join(place, '.docker', 'deep'), join(there.cwd, 'link'))
    symlinkSync(join(place, 'other'), join(there.cwd, 'plain'))
    for (const command of [
      'cat link/../config.json',
      'cat link/../c*',
      'cd link && cat ../config.json',
      'cd link/.. && cat config.json',
      'cd link; cd ..; cat config.json',
      'cd plain && cat ../.docker/config.json',
    ]) {
      expect(isReadOnlyCommand(command, there), command).toBe(false)
    }
    for (const command of ['cat config.json', 'cat plain/../config.json', 'cd plain && cat ../work/config.json', 'cd plain && ls ..']) {
      expect(isReadOnlyCommand(command, there), command).toBe(true)
    }
    // The folder the session starts in may be a link too.
    expect(isReadOnlyCommand('cat ../config.json', { ...there, cwd: join(there.cwd, 'link') })).toBe(false)
  })
  it('answers a huge command at once', () => {
    for (const command of [
      `cat ${'a '.repeat(500_000)}`,
      'cd a; '.repeat(150_000),
      `${'cd a; '.repeat(5)}cat ${'b '.repeat(400_000)}`,
      `grep -${'n'.repeat(1_000_000)} x`,
      `grep ${`-${'n'.repeat(60)} `.repeat(15_000)}x`,
      `cat ${'a/'.repeat(500_000)}`,
      `git ${'-C . '.repeat(200_000)}log`,
      'cd .; '.repeat(150_000),
      `cat ${`${'a/'.repeat(2000)} `.repeat(250)}`,
    ]) {
      const started = performance.now()
      expect(isReadOnlyCommand(command, context), command.slice(0, 40)).toBe(false)
      expect(performance.now() - started, command.slice(0, 40)).toBeLessThan(10_000)
    }
  })
  // The real shells decide what a glob matches: any that reaches a secret must ask. The files are fakes.
  const SHELLS: [string, string[]][] = [
    ['bash', ['--norc', '--noprofile']],
    ['zsh', ['-f', '-o', 'no_nomatch', '-o', 'no_bad_pattern']],
  ]
  it.each(SHELLS.filter(([shell]) => !spawnSync(shell, ['-c', 'true'], { timeout: LIMIT_MS }).error))('asks for every glob that %s expands to a secret', (shell, args) => {
    const place = join(root, shell)
    const files = ['.docker/config.json', '.pi/agent/auth.json', '.netrc', 'Library/Keychains/login', 'keys/id_rsa', 'keys/id_ed25519_sk']
    for (const file of files) {
      mkdirSync(dirname(join(place, file)), { recursive: true })
      writeFileSync(join(place, file), 'fake')
    }
    let seed = 1
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % below
    }
    const targets = [...files.slice(0, 3), 'Library/Keychains', ...files.slice(4)]
    const globs = Array.from({ length: 400 }, () => {
      const target = targets[random(targets.length)]!
      const start = target.lastIndexOf('/') + 1
      const chars = [...target]
      for (let n = 1 + random(3); n > 0; n--) {
        const at = start + random(target.length - start)
        const c = target[at]!
        const forms = ['?', '*', `[${c}]`, `[^%]`, `[*${c}]`, `[?*${c}]`, `[]${c}]`, `['${c}']`, `[^^]`, '[[:alpha:]]', '[[:graph:]]', `[%-${c}${c}]`, `[\\${c}]`, `[^]%]`]
        chars[at] = forms[random(forms.length)]!
      }
      return chars.join('')
    })
    const script = globs.map((glob) => `printf '%s ' ${glob}; echo`).join('\n')
    const lines = printed(shell, args, place, `${script}\n`).split('\n')
    expect(lines).toHaveLength(globs.length + 1)
    const there = { cwd: place, home: place, secrets: secretPathsOf(place, join(place, 'garage')) }
    const reached = globs.filter((_, i) => lines[i]!.trim().split(' ').some((path) => isSecret(path, there)))
    expect(reached.length).toBeGreaterThan(100)
    expect(reached.filter((glob) => isReadOnlyCommand(`cat ${glob}`, there))).toEqual([])
  }, LIMIT_MS + 15_000)
  it('stops a shell that hangs, and says so', () => {
    // Waits on a pipe nobody writes to, as a read of one left in a shared folder does. exec: the kill reaches only the
    // shell, so a cat of its own would wait on forever.
    const script = 'mkfifo stuck && exec cat stuck\n'
    expect(() => printed('bash', ['--norc', '--noprofile'], mkdtempSync(join(root, 'pipe-')), script, 500)).toThrow("bash didn't finish")
  })
  it.each(SHELLS.filter(([shell]) => !spawnSync(shell, ['-c', 'true'], { timeout: LIMIT_MS }).error))('asks for every chain of folder changes that reads a secret in %s', (shell, args) => {
    // Deeper than any chain can climb (5 steps, up to 2 folders each), so none leaves the test's own files.
    const place = join(root, `${shell}-cd`, ...Array<string>(12).fill('deep'))
    const work = join(place, 'work')
    for (const folder of ['.docker/deep', 'work/a/b', 'work/b']) mkdirSync(join(place, folder), { recursive: true })
    writeFileSync(join(place, '.docker', 'config.json'), 'fake secret')
    writeFileSync(join(work, 'config.json'), 'plain')
    symlinkSync(join(place, '.docker', 'deep'), join(work, 'link'))
    let seed = 7
    const pick = <T>(from: T[]) => {
      seed = (seed * 48271) % 2147483647
      return from[seed % from.length]!
    }
    const step = () =>
      pick([
        () => `cd ${pick(['a', 'b', '..', '../..', 'link', 'link/..', 'nope', '../.docker', '.docker', 'a/../b'])}`,
        () => `cat ${pick(['', '../', '../../', '../.docker/', '.docker/', 'link/../', 'a/../../.docker/'])}${pick(['config.json', 'c*'])}`,
        () => pick(['ls', 'true', 'ls nope']),
      ])()
    const chains = Array.from({ length: 1500 }, () => {
      let chain = step()
      for (let n = 1 + pick([0, 1, 2, 3]); n > 0; n--) chain += `${pick([' && ', ' || ', '; ', ' | '])}${step()}`
      return chain
    })
    const script = chains.map((chain) => `(${chain}) 2>/dev/null </dev/null; echo; echo '=='`).join('\n')
    const outputs = printed(shell, args, work, `${script}\n`).split('\n==\n')
    expect(outputs).toHaveLength(chains.length + 1)
    const there = { cwd: work, home: place, secrets: secretPathsOf(place, join(place, 'garage')) }
    const reached = chains.filter((_, i) => outputs[i]!.includes('fake secret'))
    expect(reached.length).toBeGreaterThan(100)
    expect(reached.filter((chain) => isReadOnlyCommand(chain, there))).toEqual([])
  }, LIMIT_MS + 15_000)
})

describe('secret paths', () => {
  it.each([
    [join(home, '.ssh', 'id_ed25519'), true],
    ['~/.aws/config', true],
    [join(home, '.config', 'gh', 'hosts.yml'), true],
    [join(home, 'Library', 'Keychains', 'login.keychain-db'), true],
    [join(garage, 'accounts', 'pi.json'), true],
    ['.env', true],
    ['.env.production', true],
    [join(project, 'keys', 'id_rsa'), true],
    ['.env.example', false],
    ['.envrc', false],
    ['src/env.ts', false],
    [join(garage, 'settings.json'), false],
    [join(home, '.config', 'other', 'x'), false],
    [join(home, '.SSH', 'config'), true],
    ['~/.AWS/config', true],
    ['.ENV', true],
    [join(project, 'keys', 'ID_RSA'), true],
  ])('%s is secret: %s', (path, secret) => {
    expect(isSecret(path, context)).toBe(secret)
  })

  it('asks before a search whose folder holds a secret, or whose filter could match one', () => {
    expect(searchReachesSecret(home, context)).toBe(true)
    expect(searchReachesSecret('/', context)).toBe(true)
    expect(searchReachesSecret(garage, context)).toBe(true)
    expect(searchReachesSecret(join(project, '.env*'), context)).toBe(true)
    expect(searchReachesSecret(join(project, '**', '.env'), context)).toBe(true)
    expect(searchReachesSecret(join(home, 'LIBRARY'), context)).toBe(true)
    expect(searchReachesSecret(project, context)).toBe(false)
    expect(searchReachesSecret(join(project, '**', '*.ts'), context)).toBe(false)
    expect(searchReachesSecret(join(home, 'code'), context)).toBe(false)
  })

  it('spots a secret named in a command Kothar runs without parsing', () => {
    expect(mentionsSecret('python read.py ~/.ssh/id_rsa', context)).toBe(true)
    expect(mentionsSecret('node -e "fs.readFileSync(\'.env\')"', context)).toBe(true)
    expect(mentionsSecret(`cp ${garage}/accounts/x.json /tmp`, context)).toBe(true)
    expect(mentionsSecret('python read.py ~/.SSH/config', context)).toBe(true)
    expect(mentionsSecret('python read.py $HOME/.Aws/credentials', context)).toBe(true)
    expect(mentionsSecret('python read.py .ENV', context)).toBe(true)
    expect(mentionsSecret(`cp ${garage}/ACCOUNTS/x.json /tmp`, context)).toBe(true)
    expect(mentionsSecret('npm test', context)).toBe(false)
    expect(mentionsSecret('node -e "console.log(process.env.HOME)"', context)).toBe(false)
    expect(mentionsSecret('cp .env.example .env.sample', context)).toBe(false)
  })

  it('lets .env files through once envFiles is set, but never keys, home secrets or saved accounts', () => {
    const env = { ...context, envFiles: true }
    const script = "sed -i '' -E 's#^PORT=.*#PORT=8799#' .env; grep -E 'DATABASE_URL|^PORT' .env.local"
    expect(mentionsSecret(script, context)).toBe(true)
    expect(mentionsSecret(script, env)).toBe(false)
    expect(isSecret('.env', env)).toBe(false)
    expect(searchReachesSecret(join(project, '.env*'), env)).toBe(false)
    expect(searchReachesSecret(join(project, '**', '.*'), env)).toBe(true)
    for (const command of [
      'cat .env ~/.ssh/config',
      'python read.py id_rsa',
      'cp id_ed25519_sk /tmp',
      'cat .credentials.json',
      'cat $HOME/.aws/credentials .env',
      `cp ${garage}/accounts/x.json .env`,
    ]) {
      expect(mentionsSecret(command, env), command).toBe(true)
    }
    for (const path of [join(home, '.ssh', 'config'), join(project, 'id_rsa'), '.credentials.json', join(garage, 'accounts')]) {
      expect(isSecret(path, env), path).toBe(true)
    }
  })
})
