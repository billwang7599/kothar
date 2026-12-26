import type { EngineProcess, LoginEvent } from '../shared.ts'
import { ANSI } from './ansi.ts'

// The end of the output that's kept: enough for the link, and for why a sign-in failed.
const OUTPUT_TAIL_CHARS = 2000

/**
 * Watches an engine's own sign-in command (`claude auth login`, `codex login`): passes on the first link it prints
 * (with its one-time code, when it has one), then says how it ended. A clean exit is a sign-in. The adapter keeps the
 * process, to send it a pasted code or stop it.
 *
 * OpenCode's isn't one of these (opencode.ts): it prints a new link or code as it goes, asks a question first, and can
 * exit cleanly without signing in.
 */
export function watchLogin(
  proc: EngineProcess,
  emit: (event: LoginEvent) => void,
  options: {
    // The engine's name, for a failure it gave no reason for.
    name: string
    // The link in the output so far, as it was printed: terminal codes included, since a link can be inside one.
    linkIn(output: string): Omit<Extract<LoginEvent, { type: 'url' }>, 'type'> | undefined
    // The engine's own reason in a failed sign-in's output, terminal codes removed.
    errorIn(text: string): string | undefined
  },
) {
  let output = ''
  let sentLink = false
  proc.onStdout((chunk) => {
    output = (output + chunk).slice(-OUTPUT_TAIL_CHARS)
    const link = sentLink ? undefined : options.linkIn(output)
    if (!link) return
    sentLink = true
    emit({ type: 'url', ...link })
  })
  proc.onExit((code, stderrTail) => {
    if (code === 0) return emit({ type: 'done' })
    const error = options.errorIn((output + stderrTail).replace(ANSI, ''))
    emit({ type: 'failed', error: error ?? `${options.name} sign-in exited with code ${code}` })
  })
}
