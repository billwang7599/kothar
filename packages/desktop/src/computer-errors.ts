// What went wrong reaching or pairing a computer (servers.ts, pairing.ts, ssh.ts), as a kind the window can branch on
// and a plain message it can show. Raw ssh, network or server output never reaches the window: it can carry hostnames
// the user didn't type, paths, or a secret.

export type ComputerErrorKind =
  // Typed input
  | 'bad-url'
  | 'insecure-url'
  | 'bad-host'
  | 'bad-port'
  | 'bad-name'
  | 'bad-code'
  // Pairing
  | 'code-expired'
  | 'code-used'
  | 'rate-limited'
  | 'not-kothar'
  | 'pair-failed'
  | 'kothar-missing'
  | 'server-stopped'
  | 'not-a-server'
  // Versions (the server's /.well-known/kothar or its first frame)
  | 'server-newer'
  | 'server-older'
  // Reaching it
  | 'unreachable'
  | 'signed-out'
  | 'ssh-missing'
  | 'host-not-found'
  | 'host-key-unknown'
  | 'host-key-changed'
  | 'ssh-auth'
  | 'forward-failed'
  | 'not-found'
  | 'remove-failed'

export type ComputerErrorInfo = { kind: ComputerErrorKind; message: string }

const MESSAGES: Record<ComputerErrorKind, (name: string, via: 'tailscale' | 'ssh' | undefined) => string> = {
  'bad-url': () => 'That doesn’t look like a server address. Paste the https:// address Kothar server printed.',
  'insecure-url': () => 'Only https:// addresses can be used, so nobody on the way can read your chats.',
  'bad-host': () => 'That doesn’t look like an SSH host. Type it as you would after ssh, like you@box.',
  'bad-port': () => 'Ports are whole numbers from 1 to 65535.',
  'bad-name': () => 'Names need 1 to 64 characters.',
  'bad-code': () => 'That code isn’t right. Check it, or run kothar server pair for a new one.',
  'code-expired': () => 'That code has expired. Run kothar server pair for a new one.',
  'code-used': () => 'That code was already used. Run kothar server pair for a new one.',
  'rate-limited': () => 'Too many tries. Wait a minute, then try again.',
  'not-kothar': () => 'Kothar server isn’t answering at that address.',
  'pair-failed': (name) => `Couldn’t pair with ${name}. Check that Kothar server is running there.`,
  'kothar-missing': (name) => `Kothar server isn’t installed on ${name}, or isn’t on its PATH for SSH.`,
  'server-stopped': (name) =>
    `Kothar isn’t running on ${name}. Start it there with kothar server run, or start the kothar-server service.`,
  'not-a-server': (name) => `Kothar on ${name} isn’t running as a server. Quit it there, then start it with kothar server run.`,
  'server-newer': (name) => `${name} runs a newer Kothar. Update this app to connect.`,
  'server-older': (name) => `${name} runs an older Kothar. Update the server, then reconnect.`,
  unreachable: (name, via) =>
    via === 'ssh'
      ? `Can’t reach ${name}. Is it on, and can you reach it over SSH?`
      : `Can’t reach ${name}. Is it on, and are you on the tailnet?`,
  'signed-out': (name) => `Signed out of ${name}. Pair it again.`,
  'ssh-missing': () => 'Kothar couldn’t find ssh on this Mac.',
  'host-not-found': (name) => `Can’t find ${name}. Check the host name.`,
  'host-key-unknown': (name) =>
    `This Mac hasn’t connected to ${name} over SSH before. Run ssh ${name} in Terminal once to check and save its key, then try again.`,
  'host-key-changed': (name) =>
    `${name}’s SSH key has changed since you last connected. If you didn’t reinstall it, someone may be in the way. Check it in Terminal before connecting.`,
  'ssh-auth': (name) =>
    `SSH to ${name} needs a key Kothar can use. Kothar uses your SSH keys and ssh-agent, not passwords: add your key with ssh-add, then try again.`,
  'forward-failed': (name) =>
    `Couldn’t open the link to ${name}: a port it forwards is in use, maybe by another ssh to it with a LocalForward from your SSH config. Kothar keeps trying.`,
  'not-found': () => 'That computer isn’t in your list any more.',
  'remove-failed': (name) => `Couldn’t remove ${name}: this Mac couldn’t save its list of computers. Check the disk has room, then try again.`,
}

export class ComputerError extends Error {
  readonly kind: ComputerErrorKind
  constructor(kind: ComputerErrorKind, name = 'the server', via?: 'tailscale' | 'ssh') {
    super(MESSAGES[kind](name, via))
    this.name = 'ComputerError'
    this.kind = kind
  }
  info(): ComputerErrorInfo {
    return { kind: this.kind, message: this.message }
  }
}

/** Anything thrown while pairing or connecting, as what the window may see: a ComputerError's kind and message, else a generic one. */
export function errorInfo(error: unknown, name?: string, via?: 'tailscale' | 'ssh'): ComputerErrorInfo {
  if (error instanceof ComputerError) return error.info()
  return new ComputerError(via === 'ssh' ? 'pair-failed' : 'unreachable', name, via).info()
}
