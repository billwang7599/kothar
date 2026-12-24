// Settings → Marketplace, first under Installed: the Marketplace's switch and Browse…, then the master switch for
// community extensions; and what Settings' Installed rows need: the installed extensions by name, which have an update waiting, and
// Uninstall.
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { Button, confirm, GROUP, Switch, type Tag } from '../controls.tsx'
import { EXTENSION_WARNING, uninstallQuestion } from '../market-shared.tsx'
import { MovedOutNotice } from '../moved-out-notice.tsx'
import { RestartNotice } from '../restart.tsx'
import { SettingRow } from './rows.tsx'
import { NO_RESTART, type PageProps } from './types.ts'

// What turning community extensions on means, as the install confirm says it (DESIGN.md → What it asks for: tags): one
// sentence, then short tags, each with a short tooltip that never repeats it, then the one line on what stays off.
export const COMMUNITY_RISK = 'They’re other people’s code, and they run inside Kothar with your permissions.'
export const COMMUNITY_TAGS: readonly Tag[] = [
  { label: 'Your files', hint: 'They can read and change them' },
  { label: 'Settings', hint: 'They can read how Kothar is set up' },
  { label: 'Network', hint: 'They can reach the internet' },
  { label: 'Not reviewed', hint: 'Kothar doesn’t check what they do' },
  { label: 'Updates can change it', hint: 'A new version may do something else' },
]
export const COMMUNITY_AFTER = 'Each one stays off until you turn it on.'

/** Turns community extensions on (after asking) or off; whether it went ahead. Settings, Home and setup all use it. */
export async function setCommunityExtensions(enabled: boolean, send: (m: ClientMessage) => void): Promise<boolean> {
  if (enabled) {
    const ok = await confirm({
      text: 'Turn on community extensions?',
      body: COMMUNITY_RISK,
      tags: { label: 'What turning them on allows', items: COMMUNITY_TAGS },
      after: COMMUNITY_AFTER,
      ok: 'Turn on community extensions',
    })
    if (!ok) return false
  }
  send({ type: 'communityExtensions.setEnabled', enabled })
  return true
}

// Two switches, as they guard two different things: Community extensions is whether other people's code runs inside
// Kothar; Marketplace is whether Kothar contacts the catalog at all (it also lists themes, skills and MCP servers, none of
// which runs code in Kothar). Each row says what its switch does; what Off means is under ⓘ.
export const COMMUNITY_HINT = 'Lets extensions you install run inside Kothar. Each also has its own switch.'
export const MARKETPLACE_SWITCH_HINT = 'Lets Kothar list and install what the Marketplace offers.'
const MARKETPLACE_MORE =
  'Off: Kothar never contacts the Marketplace, so nothing new is listed or installed. What’s installed stays, and your skills and MCP servers still work.'

/**
 * The Marketplace's switch, then Browse… on a row of its own: a switch's row holds only its switch, so a click meant for
 * one never lands on the other. Browse… is greyed while the switch is off. Browse has no line of its own: the page's
 * intro already says what the Marketplace is.
 */
export function MarketplaceRow({ connected, send, marketplace = true, openMarketplace }: PageProps) {
  return (
    <div id="section-marketplace" className={`${GROUP} scroll-mt-12`}>
      <SettingRow name="Marketplace" hint={MARKETPLACE_SWITCH_HINT} more={MARKETPLACE_MORE}>
        <Switch
          label="Marketplace"
          checked={marketplace}
          disabled={!connected}
          onChange={(enabled) => send({ type: 'marketplace.setEnabled', enabled })}
        />
      </SettingRow>
      {openMarketplace && (
        <SettingRow name="Browse the Marketplace">
          <Button disabled={!marketplace} onClick={() => openMarketplace()}>
            Browse…
          </Button>
        </SettingRow>
      )}
    </div>
  )
}

/** The community extensions installed (from the Marketplace or a folder), by name: Settings' Installed rows. */
export const installedExtensions = (extensions: readonly ExtensionInfo[]) =>
  extensions.filter((e) => e.community).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))

/** Whether an extension's update waits for the user (Update / Not now): its Installed row gets a dot. Not now quiets it. */
export const updateWaiting = (extension: ExtensionInfo) => {
  const upgrade = extension.upgrade
  return (upgrade?.status === 'available' || upgrade?.status === 'failed') && !upgrade.muted
}

/**
 * Settings → Marketplace, the first row under Installed: the Marketplace's switch and Browse… at the very top, then the
 * switch that guards every installed extension (Community extensions: whether other people's code runs at all), then
 * what waits (an extension that moved out of Kothar, a restart). Each installed extension has its own row below it.
 */
export function CommunitySection(props: PageProps) {
  const { connected, send, communityExtensions = false, restart = NO_RESTART, running = 0, market, workFolder, extensions } = props
  return (
    <>
      <MarketplaceRow {...props} />
      <div id="section-community-hub" className={`${GROUP} mt-20 scroll-mt-12`}>
        <SettingRow
          name="Community extensions"
          hint={COMMUNITY_HINT}
          more={`${COMMUNITY_MORE} ${EXTENSION_WARNING}`}
          // Nothing needs the user while it's off, so no amber: the risk is under ⓘ, and a quiet line while it's on.
          below={communityExtensions && <p className="text-sm text-muted" data-community-warning>{EXTENSION_WARNING}</p>}
        >
          <Switch label="Community extensions" checked={communityExtensions} disabled={!connected} onChange={(on) => void setCommunityExtensions(on, send)} />
        </SettingRow>
      </div>
      <div className="mt-12 flex flex-col gap-12 empty:hidden">
        <MovedOutNotice
          shape="callout"
          workFolder={workFolder}
          extensions={extensions}
          marketFailures={market?.marketFailures ?? {}}
          communityExtensions={communityExtensions}
          restart={restart}
          running={running}
          connected={connected}
          send={send}
        />
        <RestartNotice restart={restart} running={running} connected={connected} send={send} />
      </div>
    </>
  )
}

const COMMUNITY_MORE = 'Off: none of them runs, whatever its own switch says. Turning one on or off applies when Kothar restarts.'

/** What Uninstall asks, for an installed extension, then sends it. */
export async function uninstallExtension(extension: ExtensionInfo, send: (m: ClientMessage) => void) {
  const local = extension.community?.source === 'local'
  if (await confirm(uninstallQuestion({ kind: 'extension', name: extension.name, local }))) send({ type: 'market.uninstall', kind: 'extension', id: extension.id })
}
