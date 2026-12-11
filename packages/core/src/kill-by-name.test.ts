import { describe, expect, it } from 'vitest'
import { killsByName } from './kill-by-name.ts'

describe('killsByName', () => {
  it('finds pkill and killall wherever they run as a command', () => {
    for (const command of [
      'pkill node',
      'pkill -f "vite --port 4318"',
      'killall Electron',
      '/usr/bin/pkill -9 node',
      '\\pkill node',
      '"pkill" node',
      'sudo pkill node',
      'sudo -u root killall Finder',
      'cd /tmp && pkill -f server',
      'npm test; pkill node',
      'npm test || killall node',
      'true | xargs pkill',
      'echo node | xargs -n1 pkill',
      'echo $(pkill node)',
      'echo "done: $(pkill node)"',
      'echo `killall node`',
      '(pkill node)',
      '{ pkill node; }',
      'nohup pkill node',
      'env FOO=1 pkill node',
      'FOO=1 pkill node',
      'timeout 5 pkill node',
      'nice -n 10 pkill node',
      'if pkill node; then echo ok; fi',
      '! pkill node',
      'bash -c "pkill node"',
      "sh -lc 'npm stop; killall node'",
      "eval 'pkill node'",
      'npm run dev &\nsleep 2\npkill -f "npm run dev"',
    ]) {
      expect(killsByName(command), command).toBe(true)
    }
  })

  it('finds kill with pgrep or pidof', () => {
    for (const command of [
      'kill $(pgrep node)',
      'kill -9 `pidof node`',
      'kill -TERM $(pgrep -f "vite")',
      'pgrep node | xargs kill',
      'pgrep -f vite | xargs -r kill -9',
      'pgrep -f vite | xargs sudo kill',
    ]) {
      expect(killsByName(command), command).toBe(true)
    }
  })

  it('leaves files, arguments, quoted text and kill by PID alone', () => {
    for (const command of [
      'cat pkill-notes.md',
      'grep pkill src/',
      'grep -rn "pkill" .',
      "grep -E '(pkill|killall)' -r .",
      'rg "foo|pkill"',
      'git commit -m "Block pkill (and killall)"',
      'git commit -m "docs; pkill is refused"',
      'echo pkill',
      'man killall',
      'ls ./killall-test',
      'kill 12345',
      'kill -9 $PID',
      'kill $(cat server.pid)',
      'pgrep node',
      'pgrep -f vite | wc -l',
      'ps aux | grep node',
      'npm run skill',
      'vim mykillall.sh',
    ]) {
      expect(killsByName(command), command).toBe(false)
    }
  })
})
