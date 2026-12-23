// A stand-in for ssh in tests (ssh.test.ts, computers.test.ts): logs its pid and arguments, then acts as told by
// FAKE_SSH_MODE. "tunnel" forwards -L's local port to its target on this machine, as ssh -N -L would.
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'

const args = process.argv.slice(2)
const log = process.env.FAKE_SSH_LOG
if (log) appendFileSync(log, JSON.stringify({ pid: process.pid, args }) + '\n')
const mode = process.env.FAKE_SSH_MODE ?? (args.includes('-L') ? 'tunnel' : 'pair')
const fail = (text: string, code = 255) => {
  process.stderr.write(text + '\r\n')
  process.exit(code)
}

// An ssh older than 8.7 (FAKE_SSH_OLD): it stops at ForkAfterAuthentication, as real ssh does at an unknown option.
if (process.env.FAKE_SSH_OLD && args.some((arg) => /^ForkAfterAuthentication=/i.test(arg)))
  fail('command-line: line 0: Bad configuration option: forkafterauthentication')
// "remote": what a real server does with the command. ssh joins everything after the host with spaces and the login
// shell parses that string; here sh -c does, with FAKE_SSH_HOME as HOME and stdin passed through.
else if (mode === 'remote') {
  const command = args.slice(args.indexOf('--') + 2).join(' ')
  const result = spawnSync('/bin/sh', ['-c', command], {
    input: readFileSync(0),
    env: { PATH: process.env.FAKE_SSH_PATH ?? '/usr/bin:/bin', HOME: process.env.FAKE_SSH_HOME ?? '/nonexistent' },
    encoding: 'utf8',
  })
  process.stdout.write(result.stdout)
  process.stderr.write(result.stderr)
  process.exit(result.status ?? 255)
} else if (mode === 'pair') {
  process.stdout.write((process.env.FAKE_SSH_REPLY ?? '') + '\n')
  process.exit(0)
} else if (mode === 'hostkey') fail('No ED25519 host key is known for box and you have requested strict checking.\nHost key verification failed.')
else if (mode === 'changed') fail('@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.')
else if (mode === 'auth') fail('me@box: Permission denied (publickey).')
else if (mode === 'refused') fail('ssh: connect to host box port 22: Connection refused')
// A forward that can't be made, every time: the user's own LocalForward for this host, already held by another ssh.
else if (mode === 'fwdfail')
  fail('bind [127.0.0.1]:5555: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: 5555\nCould not request local forwarding.')
else if (mode === 'nokothar') fail('bash: line 1: kothar: command not found', 127)
else {
  const spec = args[args.indexOf('-L') + 1] ?? ''
  const [, localPort, , remotePort] = spec.split(':')
  const server = createServer((socket) => {
    const upstream = connect(Number(remotePort), '127.0.0.1')
    socket.pipe(upstream).pipe(socket)
    const end = () => {
      socket.destroy()
      upstream.destroy()
    }
    socket.on('error', end)
    upstream.on('error', end)
  })
  server.on('error', () => fail('bind [127.0.0.1]:' + localPort + ': Address already in use\nCould not request local forwarding.'))
  server.listen(Number(localPort), '127.0.0.1')
  process.on('SIGTERM', () => process.exit(0))
}
