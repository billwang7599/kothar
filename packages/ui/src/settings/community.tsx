// The Extensions page's Marketplace row, and its Community part: the master switch for community extensions and each
// installed one.
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { Button, confirm, ErrorText, GROUP, Switch } from '../controls.tsx'
import { EXTENSION_WARNING, extensionStatus, turnOnExtension, uninstallQuestion, UsesList } from '../marketplace.tsx'
import { RestartNotice } from '../restart.tsx'
import { hasPage, optionsId, summaryOf } from './extensions.tsx'
import { NavRow, SettingRow } from './rows.tsx'
import { settingAnchor } from './search.ts'
import { NO_RESTART, type PageProps } from './types.ts'

const COMMUNITY_RISKS =
  'Community extensions are code from other people, and they run inside Kothar with your permissions.\n\n' +
  '• They can read your files and settings, and reach the network.\n' +
  "• Kothar doesn't review them.\n" +
  '• An update can change what an extension does.\n\n' +
  'Each extension still stays off until you turn it on.'

export async function setCommunityExtensions(enabled: boolean, send: (m: ClientMessage) => void) {
  if (enabled) {
    const ok = await confirm({ text: 'Turn on community extensions?', body: COMMUNITY_RISKS, ok: 'Turn on community extensions' })
    if (!ok) return
  }
  send({ type: 'communityExtensions.setEnabled', enabled })
}

/** The Marketplace's switch, with Browse… beside it while it's on. */
export function MarketplaceRow({ connected, send, marketplace = true, openMarketplace }: PageProps) {
  return (
    <div id="section-marketplace" className="scroll-mt-12">
      <SettingRow
        name="Marketplace"
        description={marketplace ? 'On. Browse and install themes and extensions.' : "Off. Nothing is listed or installed from it; what's installed stays, and your skills and MCP servers still open."}
      >
        {openMarketplace && (
          <Button disabled={!marketplace} onClick={() => openMarketplace()}>
            Browse…
          </Button>
        )}
        <Switch
          label="Marketplace"
          checked={marketplace}
          disabled={!connected}
          onChange={(enabled) => send({ type: 'marketplace.setEnabled', enabled })}
        />
      </SettingRow>
    </div>
  )
}

export function CommunitySection(props: PageProps) {
  const { extensions, connected, send, communityExtensions = false, restart = NO_RESTART, running = 0, market, openPage } = props
  const community = extensions.filter((m) => m.community)
  const turn = async (m: ExtensionInfo, enabled: boolean) => {
    if (enabled) {
      await turnOnExtension(m, communityExtensions, send)
      return
    }
    send({ type: 'extension.setEnabled', extensionId: m.id, enabled })
  }
  return (
    <>
      <RestartNotice restart={restart} running={running} connected={connected} send={send} />
      <div className={`${GROUP} mb-12`}>
        <SettingRow
          name="Community extensions"
          description={
            communityExtensions ? (
              'On. An extension below runs while its own switch is on.'
            ) : (
              'Off. No community extension runs, whatever its own switch says.'
            )
          }
        >
          <Switch
            label="Community extensions"
            checked={communityExtensions}
            disabled={!connected}
            onChange={(on) => void setCommunityExtensions(on, send)}
          />
        </SettingRow>
      </div>
      <p className="pb-12 text-sm text-amber">{EXTENSION_WARNING}</p>
      {!community.length && <p className="text-muted">No community extensions installed. Find them in the Marketplace.</p>}
      {community.length > 0 && (
        <div className={`${GROUP} transition-opacity ${communityExtensions ? '' : 'opacity-60'}`} aria-disabled={!communityExtensions}>
          {community.map((m) => {
            const { version, author, uses, source, repo } = m.community!
            const status = extensionStatus(m, communityExtensions)
            return (
              <NavRow
                key={m.id}
                id={settingAnchor('extension', m.id)}
                openId={optionsId(m.id)}
                name={m.name}
                meta={
                  <>
                    <span className="text-xs text-faint">
                      {version} by {author}
                    </span>
                    {source === 'local' && <span className="text-xs text-amber">Local</span>}
                  </>
                }
                summary={summaryOf(m)}
                status={
                  // What it uses and where it came from stay in the row: it's someone else's code.
                  <span className="flex flex-col gap-4">
                    <UsesList uses={uses} />
                    {repo && (
                      <a
                        className="w-fit text-xs text-faint underline-offset-2 hover:underline"
                        href={`https://github.com/${repo}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {repo}
                      </a>
                    )}
                    {status && <span className="text-faint">{status}</span>}
                    {!communityExtensions && !m.enabled && (
                      <span className="text-muted">Turn on Community extensions above to use its switch.</span>
                    )}
                  </span>
                }
                open={communityExtensions && hasPage(m) && openPage ? () => openPage(`extension:${m.id}`) : undefined}
                below={m.loadError && <ErrorText>Couldn't load: {m.loadError}</ErrorText>}
              >
                <Button
                  variant="ghost"
                  disabled={!connected}
                  onClick={async () => {
                    const local = market?.installed?.some((i) => i.id === m.id && i.kind === 'extension' && i.source === 'local')
                    if (await confirm(uninstallQuestion({ kind: 'extension', name: m.name, local }))) {
                      send({ type: 'market.uninstall', kind: 'extension', id: m.id })
                    }
                  }}
                >
                  Uninstall
                </Button>
                <Switch
                  label={m.name}
                  checked={m.enabled}
                  disabled={!connected || (!communityExtensions && !m.enabled)}
                  onChange={(on) => void turn(m, on)}
                />
              </NavRow>
            )
          })}
        </div>
      )}
    </>
  )
}
