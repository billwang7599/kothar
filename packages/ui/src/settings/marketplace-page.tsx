// Settings → Marketplace, first under Installed: the Marketplace's switch and Browse…, what has a newer version
// (item-updates.tsx), then the master switch for community extensions. Loaded with Settings, never at launch.
import { Button, GROUP, Switch } from '../controls.tsx'
import { EXTENSION_WARNING } from '../market-shared.tsx'
import { MovedOutNotice } from '../moved-out-notice.tsx'
import { RestartNotice } from '../restart.tsx'
import { setCommunityExtensions } from './community.tsx'
import { ItemUpdates } from './item-updates.tsx'
import { SettingRow } from './rows.tsx'
import { NO_RESTART, type PageProps } from './types.ts'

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

/**
 * Settings → Marketplace, the first row under Installed: the Marketplace's switch and Browse… at the very top, then
 * Updates (what's installed that has a newer version), then the switch that guards every installed extension (Community
 * extensions: whether other people's code runs at all), then what waits (an extension that moved out of Kothar, a
 * restart). Each installed extension has its own row below it.
 */
export function CommunitySection(props: PageProps) {
  const { connected, send, communityExtensions = false, restart = NO_RESTART, running = 0, market, workFolder, extensions } = props
  return (
    <>
      <MarketplaceRow {...props} />
      <ItemUpdates {...props} />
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
