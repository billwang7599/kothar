// An extension's one-off update (upgrade-notice.tsx) on its Settings page.
import type { ReactNode } from 'react'
import { ErrorText } from '../controls.tsx'
import { actOn, UpgradeButtons, upgradeStatus, type UpgradeProps } from '../upgrade-notice.tsx'
import { Section, SettingRow } from './rows.tsx'

const UPGRADES_HINT = 'Runs only when you click Update, and keeps a backup.'

/**
 * Its Settings page's Updates section, shaped like Settings → General → Updates. newVersion: the row of a waiting new
 * version, first; "Up to date" then goes unsaid.
 */
export function UpgradeSection({ extension, connected, send, newVersion }: UpgradeProps & { newVersion?: ReactNode }) {
  const upgrade = newVersion && extension.upgrade?.status === 'current' ? undefined : extension.upgrade
  if (!upgrade) return newVersion ? <Section title="Updates">{newVersion}</Section> : null
  const name = extension.community ? `${extension.name} ${extension.community.version}` : extension.name
  return (
    <Section title="Updates">
      {newVersion}
      <SettingRow
        name={name}
        hint={UPGRADES_HINT}
        description={<span data-upgrade-status={upgrade.status}>{upgradeStatus(upgrade)}</span>}
        below={upgrade.status === 'failed' && <ErrorText>{upgrade.error}</ErrorText>}
      >
        <UpgradeButtons upgrade={upgrade} connected={connected} act={actOn({ extension, send })} />
      </SettingRow>
    </Section>
  )
}
