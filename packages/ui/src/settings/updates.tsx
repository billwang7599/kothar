// Settings → General → Updates, in the packaged desktop app only (updates.ts): the running version, what the last check
// found, Check now, and Update for any version found, including one the user said Not now to in the notice; then the
// Check for updates automatically switch, off by default, since Kothar never contacts GitHub on its own unless asked.
import { Button, Switch } from '../controls.tsx'
import { updatesBridge, useUpdates, type UpdateInfo } from '../updates.ts'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS, settingAnchor } from './search.ts'

export const UPDATES_HINT = 'Kothar asks before it downloads anything.'
const UPDATES_MORE = 'Updates install only when you click Update.'
export const AUTO_LABEL = 'Check for updates automatically'
export const AUTO_HINT = 'At launch and every few hours.'
const AUTO_MORE = 'Off, Kothar never contacts GitHub by itself: it checks only when you click Check now.'

/** The Settings row's status line. */
export function updateStatus(info: UpdateInfo): string {
  const { state } = info
  switch (state.status) {
    case 'checking':
      return 'Checking…'
    case 'available':
      return `Kothar ${state.version} is available`
    case 'downloading':
      return `Downloading… ${state.percent}%`
    case 'ready':
      return 'Ready, restart to finish'
    default:
      if (state.error) return `Couldn’t check: ${state.error}`
      return state.checked ? 'Up to date' : 'Not checked yet'
  }
}

export function UpdatesSection() {
  const info = useUpdates()
  const updates = updatesBridge()
  if (!info || !updates) return null
  const { state } = info
  return (
    <Section id={ANCHORS.updates} title="Updates">
      <SettingRow id={settingAnchor('updates')} name={`Kothar ${info.current}`} hint={UPDATES_HINT} more={UPDATES_MORE} description={updateStatus(info)}>
        {state.status === 'ready' ? (
          <Button size="small" variant="primary" onClick={() => updates.restart()}>
            Restart
          </Button>
        ) : state.status === 'available' ? (
          <Button size="small" variant="primary" onClick={() => updates.download()}>
            Update
          </Button>
        ) : (
          <Button size="small" disabled={state.status !== 'idle'} onClick={() => updates.check()}>
            Check now
          </Button>
        )}
      </SettingRow>
      <SettingRow name={AUTO_LABEL} hint={AUTO_HINT} more={AUTO_MORE}>
        <Switch label={AUTO_LABEL} checked={info.auto === true} onChange={(on) => updates.setAuto(on)} />
      </SettingRow>
    </Section>
  )
}
