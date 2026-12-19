import type { ClientMessage, RestartChange, RestartState } from '@kothar/core/shared'
import { Button, confirm } from './controls.tsx'
import { Callout } from './banners.tsx'

const VERBS: Record<RestartChange['change'], string> = { start: 'starts', update: 'updates', stop: 'stops' }

// "Counter starts, Notes stops": what a restart changes, in a line.
export const changesText = (changes: readonly RestartChange[]) =>
  changes.map(({ name, change }) => `${name} ${VERBS[change]}`).join(', ')

// Asks first if chats are running, since a restart stops them as quitting does.
export async function restartKothar(running: number, send: (m: ClientMessage) => void) {
  if (running > 0) {
    const ok = await confirm({
      text: 'Restart Kothar?',
      body: `${running === 1 ? '1 chat is' : `${running} chats are`} running and will stop.`,
      ok: 'Restart',
    })
    if (!ok) return
  }
  send({ type: 'app.restart' })
}

type Props = { restart: RestartState; running: number; connected: boolean; send: (m: ClientMessage) => void }

// The Restart button, or what to do instead where Kothar can't restart itself.
/** primary: the one thing left to do where it shows (an extension's pane once it's installed and on). */
export function RestartButton({ restart, running, connected, send, primary = false }: Props & { primary?: boolean }) {
  if (!restart.canRestart) {
    return (
      <span className="text-sm text-muted">This Kothar can't restart itself: stop the dev server and start it again.</span>
    )
  }
  return (
    <Button size="small" variant={primary ? 'primary' : 'default'} disabled={!connected} onClick={() => void restartKothar(running, send)}>
      Restart
    </Button>
  )
}

// Inline in Settings: which community extension changes wait for a restart.
export function RestartNotice(props: Props) {
  const { changes } = props.restart
  if (!changes.length) return null
  return (
    <Callout tone="warning" className="mb-12" action={<RestartButton {...props} />}>
      Restart Kothar to apply: {changesText(changes)}
    </Callout>
  )
}
