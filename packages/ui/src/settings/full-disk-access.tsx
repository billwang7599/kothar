// Settings → General → macOS → Full Disk Access, in the packaged Mac app only (the preload's window.kothar.fullDiskAccess).
// macOS charges a file access to the app responsible for the process, and engines run as Kothar's children, so Kothar is
// asked about each protected folder they open. Full Disk Access, turned on once in System Settings, ends those prompts.
// The status is checked again whenever the window comes back to the front, as after a visit to System Settings.
import { useEffect, useState } from 'react'
import { Button } from '../controls.tsx'
import { Steady } from '../steady.tsx'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS } from './search.ts'

export type FullDiskAccess = 'on' | 'off' | 'unknown'

/** Mirrors the preload's fullDiskAccess (packages/desktop/src/preload.cjs). */
export type FullDiskAccessBridge = {
  status(): Promise<FullDiskAccess>
  /** Opens System Settings → Privacy & Security → Full Disk Access. */
  open(): void
}

export const FULL_DISK_ACCESS_HINT = 'Turn it on once, and macOS stops asking each time an engine opens a folder.'
const FULL_DISK_ACCESS_MORE =
  'macOS asks before engines open Documents, Desktop, Downloads, iCloud Drive or external drives, again for each new ' +
  'folder. If Kothar isn’t listed, click + and choose it in Applications.'

const STATUS: Record<FullDiskAccess, string> = { on: 'On', off: 'Off', unknown: 'Unknown' }

function useFullDiskAccess(bridge: FullDiskAccessBridge | undefined) {
  const [status, setStatus] = useState<FullDiskAccess>()
  useEffect(() => {
    if (!bridge) return
    let live = true
    const check = () =>
      void bridge.status().then(
        (s) => live && setStatus(s),
        () => live && setStatus('unknown'),
      )
    check()
    addEventListener('focus', check)
    return () => {
      live = false
      removeEventListener('focus', check)
    }
  }, [bridge])
  return status
}

export function FullDiskAccessSection() {
  const bridge = window.kothar?.fullDiskAccess
  const status = useFullDiskAccess(bridge)
  if (!bridge) return null
  return (
    <Section title="macOS">
      <SettingRow
        id={ANCHORS.fullDiskAccess}
        name="Full Disk Access"
        description={<Steady>{status && STATUS[status]}</Steady>}
        hint={FULL_DISK_ACCESS_HINT}
        more={FULL_DISK_ACCESS_MORE}
      >
        <Button size="small" onClick={() => bridge.open()}>
          Open System Settings…
        </Button>
      </SettingRow>
    </Section>
  )
}
