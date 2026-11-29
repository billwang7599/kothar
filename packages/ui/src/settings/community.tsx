// The Extensions page's Marketplace row, and its Community part: the master switch for community extensions and each
// installed one.
import { EXTENSION_USES, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { Button, confirm, ErrorText, GROUP, Hint, Switch } from '../controls.tsx'
import { changesSinceApproved, EXTENSION_WARNING, extensionStatus, uninstallQuestion, UsesList } from '../marketplace.tsx'
import { RestartNotice } from '../restart.tsx'
import { hasPage, OptionsButton } from './extensions.tsx'
import { SettingRow } from './rows.tsx'
import { settingAnchor } from './search.ts'
import { NO_RESTART, type PageProps } from './types.ts'

const COMMUNITY_RISKS =
  'Community extensions are code from other people, and they run inside Kothar with your permissions.\n\n' +
  '• They can read your files and settings, and reach the network.\n' +
  "• Kothar doesn't review them.\n" +
  '• An update can change what an extension does.\n\n' +
  'Each extension still stays off until you turn it on.'

async function setCommunityExtensions(enabled: boolean, send: (m: ClientMessage) => void) {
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
        description={marketplace ? 'On. Browse and install themes and extensions.' : "Off. The Marketplace doesn't open; what's installed stays."}
      >
        {openMarketplace && (
          <Hint text={marketplace ? undefined : 'Turn on the Marketplace first.'}>
            <span tabIndex={marketplace ? undefined : 0} className="inline-flex rounded">
              <Button disabled={!marketplace} onClick={() => openMarketplace()}>
                Browse…
              </Button>
            </span>
          </Hint>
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
      const { uses, repo, path } = m.community!
      const listed = uses.map((use) => `• ${EXTENSION_USES[use]}`).join('\n')
      const changes = changesSinceApproved(m)
      const ok = await confirm({
        text: `Turn on ${m.name} ${m.community!.version}?`,
        body:
          `From ${repo ? `github.com/${repo}` : (path ?? 'a folder on this computer')}. It runs code on your computer with ` +
          'your permissions.' +
          (changes ? `\n\n${changes}` : '') +
          (listed ? `\n\nIt says it:\n${listed}` : '') +
          '\n\nKothar runs exactly these files. Any update turns it off again until you turn it on.' +
          '\n\nIt starts when Kothar restarts.',
        ok: 'Turn on',
      })
      if (!ok) return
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
            const { version, author, uses, source, repo, path } = m.community!
            const status = extensionStatus(m, communityExtensions)
            return (
              <SettingRow
                key={m.id}
                id={settingAnchor('extension', m.id)}
                name={
                  <span className="flex flex-wrap items-baseline gap-x-8">
                    <span>{m.name}</span>
                    <span className="text-xs text-faint">
                      {version} by {author}
                    </span>
                    {source === 'local' && (
                      <Hint text={`Installed from ${path ?? 'a folder'}`}>
                        <span className="text-xs text-amber">Local</span>
                      </Hint>
                    )}
                  </span>
                }
                description={
                  <span className="flex flex-col gap-4">
                    <span>{m.description}</span>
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
                  </span>
                }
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
                {communityExtensions && hasPage(m) && openPage && <OptionsButton extension={m} openPage={openPage} />}
                <Switch
                  label={m.name}
                  checked={m.enabled}
                  disabled={!connected || (!communityExtensions && !m.enabled)}
                  onChange={(on) => void turn(m, on)}
                />
              </SettingRow>
            )
          })}
        </div>
      )}
    </>
  )
}
