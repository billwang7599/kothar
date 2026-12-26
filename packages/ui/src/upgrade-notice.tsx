// An extension's one-off update (Extension.upgrades; extension-upgrades.ts in the core), told the way Kothar's own
// update is (update-notice.tsx, settings/updates.tsx): a notice at the top of the extension's sidebar tab with Update and
// Not now, and an Updates row on its Settings page that always keeps Update until it's done. Nothing runs until the user
// clicks Update. Once done, "Updated: …" offers Undo and OK; once a window showed it, it goes at the next start.
import type { ReactNode } from 'react'
import type { ClientMessage, ExtensionInfo, UpgradeAction, UpgradeInfo } from '@kothar/core/shared'
import { Button, ErrorText } from './controls.tsx'
import { Section, SettingRow } from './settings/rows.tsx'
import { Banner } from './banners.tsx'

const UPGRADES_HINT = 'Runs only when you click Update, and keeps a backup.'

/** The update's status as one line, as the app's own says "Kothar X is available". */
export function upgradeStatus(upgrade: UpgradeInfo): string {
  switch (upgrade.status) {
    case 'available':
      return `Update available: ${upgrade.title}`
    case 'running':
      return `Updating: ${upgrade.title}${upgrade.progress ? ` (${upgrade.progress})` : ''}…`
    case 'failed':
      return 'Couldn’t update'
    case 'done':
      return `Updated: ${upgrade.title}`
    default:
      return 'Up to date'
  }
}

/** Whether the sidebar tab shows a notice: anything but up to date, unless the user said Not now to this version. */
const noticeShown = (upgrade: UpgradeInfo | undefined): upgrade is Exclude<UpgradeInfo, { status: 'current' }> =>
  !!upgrade && upgrade.status !== 'current' && !('muted' in upgrade && upgrade.muted)

// "Updated" goes at the next start once a window has shown it: each is told once per window.
const told = new Set<string>()

type Props = { extension: ExtensionInfo; connected: boolean; send: (message: ClientMessage) => void }

const actOn = ({ extension, send }: Pick<Props, 'extension' | 'send'>) => (action: UpgradeAction) =>
  send({ type: 'extension.upgrade', extensionId: extension.id, action })

/** At the top of the extension's sidebar tab, full width, as the app's update notice tops the chat. */
export function UpgradeNotice({ extension, connected, send }: Props) {
  const upgrade = extension.upgrade
  if (!noticeShown(upgrade)) return null
  const act = actOn({ extension, send })
  // A ref callback, not an effect: it runs as the notice lands on screen.
  const seen = upgrade.status === 'done' ? (node: HTMLDivElement | null) => {
    const key = `${extension.id}:${upgrade.title}`
    if (!node || !connected || told.has(key)) return
    told.add(key)
    act('seen')
  } : undefined
  return (
    <Banner
      ref={seen}
      tone={upgrade.status === 'failed' ? 'error' : 'info'}
      aria-label={`${extension.name} update`}
      data-upgrade-notice={upgrade.status}
      action={<UpgradeButtons upgrade={upgrade} connected={connected} act={act} notice />}
    >
      {upgradeStatus(upgrade)}
      {upgrade.status === 'failed' && <span className="text-muted">: {upgrade.error}</span>}
    </Banner>
  )
}

function UpgradeButtons({ upgrade, connected, act, notice }: { upgrade: UpgradeInfo; connected: boolean; act: (action: UpgradeAction) => void; notice?: boolean }) {
  const { status } = upgrade
  if (status === 'available' || status === 'failed') {
    return (
      <span className="flex gap-4">
        <Button variant="primary" size="small" disabled={!connected} onClick={() => act('run')}>
          {status === 'failed' ? 'Try again' : 'Update'}
        </Button>
        {notice && (
          <Button variant="ghost" size="small" disabled={!connected} onClick={() => act('decline')}>
            Not now
          </Button>
        )}
      </span>
    )
  }
  if (status !== 'done') return null
  return (
    <span className="flex gap-4">
      {upgrade.undo && (
        <Button variant={notice ? 'ghost' : 'default'} size="small" disabled={!connected} onClick={() => act('undo')}>
          Undo
        </Button>
      )}
      {notice && (
        <Button variant="primary" size="small" disabled={!connected} onClick={() => act('dismiss')}>
          OK
        </Button>
      )}
    </span>
  )
}

/**
 * Its Settings page's Updates section, shaped like Settings → General → Updates. newVersion: the row of a waiting new
 * version, first; "Up to date" then goes unsaid.
 */
export function UpgradeSection({ extension, connected, send, newVersion }: Props & { newVersion?: ReactNode }) {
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
