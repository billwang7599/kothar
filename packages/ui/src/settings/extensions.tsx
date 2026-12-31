// An extension's page: a community extension's page under Installed, a part of Kothar's page of its own (Memory,
// Browser…) or its section of Agents (Plan…), with its setup row, settings, view and prompts; a community one's also
// with what it uses, its tools and its Updates.
import { useEffect, useState, type ReactNode } from 'react'
import { settingProblem, type ClientMessage, type ExtensionInfo, type PromptInfo } from '@kothar/core/shared'
import type { ExtensionSetting } from '@kothar/extension-api'
import { Button, ErrorText, GROUP, Hint, Select, showToast, Switch } from '../controls.tsx'
import { UsesList } from '../market-shared.tsx'
import { ExtensionViewer } from '../extension-view.tsx'
import { Text } from '../text-row.tsx'
import { Advanced, Fold, linked, Section, SettingRow, WithMore } from './rows.tsx'
import { placeOf, promptsOnly, settingAnchor } from './search.ts'
import type { Page, PageProps } from './types.ts'
import { UpdateRow } from './item-updates.tsx'
import { askAndUpdate } from '../market-updates.tsx'
import { ExtensionTools, useToolCost } from './tool-cost.tsx'
import { UpgradeSection } from './upgrade-section.tsx'
import { Slider, SliderWarning, useSliderValue } from '../slider.tsx'
import { extensionStatus, turnOnExtension } from '../market-shared.tsx'
import { RestartButton, RestartNotice } from '../restart.tsx'
import { UnsentInContext } from '../unsent-text.ts'
import { installedExtensions, uninstallExtension } from './community.tsx'
import { marketKey } from '../state.ts'
import { Steady } from '../steady.tsx'
import { SetupButton, SetupProgress } from '../setup-notice.tsx'

/**
 * The one short line a row shows under an extension's name: its summary, or else the first part of its description, up
 * to its first full stop, colon or semicolon. The whole description is on its page.
 */
export const summaryOf = (extension: Pick<ExtensionInfo, 'description' | 'summary'>) => {
  if (extension.summary?.trim()) return extension.summary.trim()
  const text = extension.description.trim()
  return text.match(/^(.+?)[.:;](?=\s|$)/s)?.[1] ?? text
}

/** The id of the button on an extension's row that opens its page; the back button to Extensions brings focus back to it. */
export const optionsId = (extension: string) => `extension-options-${extension.replace(/[^a-z0-9-]/gi, '-')}`

const setupTitle = (extension: ExtensionInfo) => extension.setup?.message ?? `${extension.name} isn't set up`

const TEXT_BOX = 'block w-full resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent disabled:text-muted'

type SetupProps = { extension: ExtensionInfo; connected: boolean; send: (m: ClientMessage) => void }

function ExtensionSetupRow({ extension, connected, send }: SetupProps) {
  const { status, error, description } = extension.setup!
  const outdated = extension.setupNotice?.why === 'outdated' ? extension.setupNotice.line : undefined
  const ready = status === 'ready' && !outdated
  return (
    <SettingRow
      name={<span className={ready ? '' : 'text-amber'}>{outdated ?? setupTitle(extension)}</span>}
      description={linked(description)}
      below={
        (status === 'installing' || error) && (
          <>
            {status === 'installing' && <SetupProgress extension={extension} verb="Installing" />}
            {error && <ErrorText>{error}</ErrorText>}
          </>
        )
      }
    >
      {ready ? (
        <span className="rounded-full bg-green/14 px-8 py-2 text-xs text-green">Ready</span>
      ) : (
        <SetupButton extension={extension} connected={connected} send={send} words={outdated ? 'Update' : 'Install'} />
      )}
    </SettingRow>
  )
}

// The extension's own part of its page (Extension.settingsView), drawn by the core. Opening the page asks for a fresh
// one, as what it shows (such as disk use) may have changed since.
function ExtensionSettingsView({ extension, connected, send }: SetupProps) {
  const { id } = extension
  useEffect(() => {
    if (!connected) return
    send({ type: 'extension.settingsView.get', extensionId: id })
  }, [connected, id, send])
  const shown = extension.settingsView
  if (!shown) return null
  return (
    <div className="flex flex-col py-12 not-first:border-t">
      <UnsentInContext.Provider value={id}>
        <ExtensionViewer
          view={shown.view}
          error={shown.error}
          act={(action) => connected && send({ type: 'extension.settingsView.action', extensionId: id, action })}
          reveal={(path) => connected && send({ type: 'reveal', path })}
        />
      </UnsentInContext.Provider>
    </div>
  )
}

// Every extension in the list gets a page, reached by clicking its row whether it's on or off, so every row does the
// same thing: its whole description, its docs, its settings if it has any, and its tools. A community one's while
// community extensions are on. An always-on one (part of Kothar, listed first, with no switch) gets one only with
// something to set; one with only prompts has none (see promptsOnly).
export const hasSettings = (extension: ExtensionInfo) =>
  !!(extension.setup || extension.settings.length || extension.settingsView || extension.prompts?.length)
export const hasPage = (extension: ExtensionInfo) => (extension.alwaysOn ? hasSettings(extension) : true) && !promptsOnly(extension)

/**
 * Each installed community extension's page, by name: a row of its own under Installed in Settings' list, as Obsidian
 * lists each community plugin. One that's off, or while community extensions are off, still has its page (with its
 * switch, Updates and Uninstall), and its row is muted.
 */
export const extensionPages = (extensions: ExtensionInfo[]): Page[] =>
  installedExtensions(extensions)
    .filter((extension) => !placeOf(extension))
    .map((extension) => ({
      id: `extension:${extension.id}`,
      title: extension.name,
      extension,
      body: (props: PageProps) => {
        const { connected, send, openMarketplace, communityExtensions = false, restart, running } = props
        return (
          <>
            {restart && <RestartNotice restart={restart} running={running ?? 0} connected={connected} send={send} />}
            {/* Its row under Installed opens it and the page's title names it, so its first row leads with what it does. */}
            <ExtensionPage as="own" extension={extension} connected={connected} send={send} openMarketplace={openMarketplace} communityExtensions={communityExtensions} newVersion={newVersionOf(extension, props)} inspector={hasInspector(extensions)} restart={restart?.canRestart && <RestartButton restart={restart} running={running ?? 0} connected={connected} send={send} />} />
          </>
        )
      },
    }))

/** The row of an extension's new version, as Settings → Marketplace lists it, with Not now until it's said. */
function newVersionOf({ id }: ExtensionInfo, { market, updating, updates, mutedUpdates, connected, send }: PageProps) {
  const row = updates?.find((one) => one.type === 'extension' && one.id === id)
  if (!row || !market || !updating) return undefined
  return (
    <UpdateRow
      row={row}
      market={market}
      busy={marketKey(row.type, row.id) in updating.pending}
      primary
      connected={connected}
      update={() => void askAndUpdate([row], market, updating, send)}
      {...(mutedUpdates && !mutedUpdates.has(row) && { notNow: () => mutedUpdates.add(row) })}
    />
  )
}

// The row for a part's own MCP servers or skills: its name (MCP stays capitalised), and its button, which opens the
// Marketplace on that list, the one place either is added.
const ADD_LABELS = { tool: 'Add servers…', skill: 'Add skills…' } as const
const TAB_WORDS = { tool: 'MCP servers', skill: 'skills' } as const

// Learn more: the extension's docs page (Extension.docs), opened in the browser: a new tab, or the desktop app's default browser.
export function DocsLink({ extension }: { extension: ExtensionInfo }) {
  return (
    <a
      className="text-accent underline-offset-2 hover:underline"
      href={extension.docs}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Learn more about ${extension.name}, opens in your browser`}
      data-testid="extension-docs"
    >
      Learn more ↗
    </a>
  )
}

type ExtensionPageProps = SetupProps & {
  openMarketplace?: PageProps['openMarketplace']
  /**
   * How it's drawn: a community extension's page under Installed; a part of Kothar's page of its own (OWN_PAGES, such
   * as Browser); or a part's section of Agents, with only what there is to set (no tools; its prompts are in Agents ›
   * Prompts), under the section's title.
   */
  as?: 'sub' | 'own' | 'section'
  /** A longer explanation for its first row's ⓘ tooltip, so the description stays one short line. */
  more?: string
  /**
   * While it's off, a primary button with this label turns it on in place of the switch, for a part whose turning on
   * is the first step of setting it up (Browser's Connect Chrome). Once on, the switch is there to turn it off.
   */
  turnOn?: string
  /**
   * With turnOn: what its `needs` says while that first step is still to finish (Browser: Chrome has never connected).
   * Then a quiet Cancel stands where the turnOn button was, turning it back off, and the page's own view says the rest.
   */
  waiting?: string
  /** On a paired device: the row that stands in for its settings view, saying where to do what the view is for. */
  elsewhere?: { name: string; description: string }
  /** The master switch, for a community extension: turning one on while it's off asks first and turns both on. */
  communityExtensions?: boolean
  /** Its new version's row, first under Updates, whether it's on or off. */
  newVersion?: ReactNode
  /** The Inspector is on, so what's said about prompts can point to it (hasInspector). */
  inspector?: boolean
  /** Restarts Kothar: offered while an update waits for the extension to be free. */
  restart?: ReactNode
}

export function ExtensionPage({ extension, connected, send, openMarketplace, as = 'sub', more, turnOn, waiting, elsewhere, communityExtensions = false, newVersion, inspector = false, restart }: ExtensionPageProps) {
  const { enabled, community, alwaysOn } = extension
  // Turned on but the first step isn't done: Cancel backs out, in the same place (and the same button, so focus stays).
  const cancels = !!turnOn && enabled && waiting !== undefined && extension.needs === waiting
  const section = as === 'section'
  const own = as === 'own'
  // A section's title names it, so its first row shows only for a switch or something to say.
  const topRow = !section || !alwaysOn || !!extension.needs || !!extension.blocked || extension.loadError !== undefined
  // A community extension's settings view draws only while it runs; a built-in's, while off too.
  const shownOff = !!extension.settingsView && !community
  // A part of Kothar ships and updates with the app, so its page is only what there is to set: no "What it does", no
  // tools list (Settings → Tools and context lists every tool) and no Updates row while it's up to date. Its
  // description keeps one short line; the rest goes under ⓘ. A community extension's page shows all of it.
  const uses = community?.uses
  const cost = useToolCost(send, connected && !!community, community ? [extension] : [])
  const [line, rest] = community ? [extension.description, undefined] : firstSentence(extension.description.trim())
  const moreText = [rest, more].filter(Boolean).join(' ')
  const upgradeShown = !!community || (!!extension.upgrade && extension.upgrade.status !== 'current')
  const status = extensionStatus(extension, communityExtensions)
  // A setting or view few people need (advanced) waits in the page's More fold with the prompts; a section of
  // Agents has no fold of its own, so there it stays with the rest.
  const settings = extension.settings.filter((setting) => !belongsUnder(extension, setting))
  const folded = (setting: ExtensionSetting) => !section && setting.advanced === true
  const foldedSettings = enabled ? settings.filter(folded) : []
  const viewFolded = !section && !!extension.settingsView?.advanced
  const marketShown = enabled && !!extension.market && !!openMarketplace
  const view = elsewhere ? (
    <SettingRow name={elsewhere.name} description={elsewhere.description} />
  ) : (
    extension.settingsView && <ExtensionSettingsView extension={extension} connected={connected} send={send} />
  )
  const prompts = !section && !!extension.prompts?.some((prompt) => !promptUnder(extension, prompt))
  const settingRow = (setting: ExtensionSetting) => {
    const save = (key: string) => (value: string | number | boolean) =>
      send({ type: 'extension.setValue', extensionId: extension.id, key, value })
    const disabled = !connected || extension.blockedSettings?.[setting.key] !== undefined
    return (
      <ExtensionSettingRow
        key={setting.key}
        id={settingAnchor('extension', extension.id, setting.key)}
        setting={setting}
        value={extension.values[setting.key]}
        disabled={disabled}
        blocked={extension.blockedSettings?.[setting.key]}
        save={save(setting.key)}
        below={
          hasBelonging(extension, setting) && <BelongingTo
            extension={extension}
            setting={setting}
            disabled={disabled}
            save={save}
            savePrompt={savePromptOf(extension, send)}
          />
        }
      />
    )
  }
  return (
    <>
    <div className={GROUP}>
      {topRow && <SettingRow
        id={settingAnchor('extension-page', extension.id)}
        name={
          // On a page of its own the page's title already names it, so the row leads with what it does instead.
          own ? (
            <span data-row-lead>
              <WithMore text={line} more={moreText} />
            </span>
          ) : (
            extension.name
          )
        }
        description={
          <>
            {!own && <WithMore text={line} more={moreText} />}
            {/* A community extension says whose it is; a part of Kothar says nothing the user acts on, so only its docs. */}
            {(community || extension.docs) && (
              <span className="block text-faint" data-testid="extension-kind">
                {community && `Community extension · ${community.version}${community.author ? ` by ${community.author}` : ''}`}
                {community && extension.docs && ' · '}
                {extension.docs && <DocsLink extension={extension} />}
              </span>
            )}
            {community?.repo && (
              <a className="block w-fit text-xs text-faint underline-offset-2 hover:underline" href={`https://github.com/${community.repo}`} target="_blank" rel="noreferrer">
                {community.repo}
              </a>
            )}
            {status && <span className="block text-faint" data-extension-status>{status}</span>}
            {enabled && communityExtensions && community?.switching?.waitsFor && restart && <span className="mt-6 block">{restart}</span>}
            {enabled && extension.needs && !cancels && <NeedsLine text={extension.needs} />}
            {extension.blocked && <BlockedLine text={extension.blocked} />}
          </>
        }
        below={extension.loadError && <ErrorText>Couldn't load: {extension.loadError}</ErrorText>}
      >
        {!alwaysOn && turnOn && (!enabled || cancels) ? (
          <Button
            size="small"
            variant={cancels ? 'ghost' : 'primary'}
            disabled={!connected || (!cancels && (extension.loadError !== undefined || extension.blocked !== undefined))}
            // A double-click's second click lands on what the first one turned it into: it changes nothing.
            onClick={(event) => event.detail < 2 && send({ type: 'extension.setEnabled', extensionId: extension.id, enabled: !cancels })}
          >
            {cancels ? 'Cancel' : turnOn}
          </Button>
        ) : !alwaysOn && <Switch
          label={`${extension.name} on`}
          checked={enabled}
          disabled={!connected || ((!community || !enabled) && extension.loadError !== undefined) || (!enabled && extension.blocked !== undefined)}
          // Someone else's code: turning it on asks first (and turns community extensions on too, if they're off).
          onChange={(on) =>
            community && on
              ? void turnOnExtension(extension, communityExtensions, send)
              : send({ type: 'extension.setEnabled', extensionId: extension.id, enabled: on })
          }
        />}
      </SettingRow>}
      {uses && <SettingRow name="Asks for" description={<UsesList name={extension.name} uses={uses} background={community?.background} />} />}
      {marketShown && extension.market && openMarketplace && (
        <SettingRow
          id={settingAnchor('extension', extension.id, 'add')}
          name={`Your ${TAB_WORDS[extension.market.kind]}`}
          description="Pick ready-made ones or add your own."
        >
          <Button size="small" data-open-market-tab onClick={() => openMarketplace(extension.market!.kind)}>
            {ADD_LABELS[extension.market.kind]}
          </Button>
        </SettingRow>
      )}
      {/* What the user added (its servers, its skills) sits right under "Your …", not after every setting below it. */}
      {marketShown && !viewFolded && view}
      {enabled && extension.setup && <ExtensionSetupRow extension={extension} connected={connected} send={send} />}
      {enabled && settings.filter((setting) => !folded(setting)).map(settingRow)}
      {!marketShown && !viewFolded && view}
      {!enabled && !shownOff && hasSettings(extension) && (
        <p className="py-12 text-sm text-faint">Turn {extension.name} on to change its settings.</p>
      )}
    </div>
    {(newVersion || (enabled && upgradeShown)) && <UpgradeSection extension={extension} connected={connected} send={send} newVersion={newVersion} />}
    {community && <ExtensionTools extension={extension} cost={cost} />}
    {community && (
      <div className={`${GROUP} mt-20`}>
        <SettingRow id={settingAnchor('extension', extension.id, 'uninstall')} name="Uninstall">
          <Button variant="danger" disabled={!connected} onClick={() => void uninstallExtension(extension, send)}>
            Uninstall…
          </Button>
        </SettingRow>
      </div>
    )}
    {prompts || foldedSettings.length > 0 || (viewFolded && view) ? (
      <Advanced page={`extension:${extension.id}`}>
        {(foldedSettings.length > 0 || (viewFolded && view)) && (
          <div className={`${GROUP} ${prompts ? 'mb-20' : ''}`}>
            {foldedSettings.map(settingRow)}
            {viewFolded && view}
          </div>
        )}
        {prompts && <PromptsSection extension={extension} inspector={inspector} connected={connected} send={send} />}
      </Advanced>
    ) : null}
    </>
  )
}

// A boolean setting drawn as a checkbox in another boolean's row (ExtensionSetting.under), and a prompt drawn under its
// setting (ExtensionPrompt.setting); either naming a setting that isn't there is drawn as usual instead.
const ownerOf = (extension: ExtensionInfo, key: string | undefined) => (key === undefined ? undefined : extension.settings.find((s) => s.key === key))
const belongsUnder = (extension: ExtensionInfo, setting: ExtensionSetting) =>
  setting.type === 'boolean' && ownerOf(extension, setting.under)?.type === 'boolean'
/** Saves one of an extension's prompts; with no text, puts its default back. */
const savePromptOf = ({ id: extensionId }: ExtensionInfo, send: SetupProps['send']) => (promptId: string, text?: string) =>
  send({ type: 'extension.prompt.set', extensionId, promptId, ...(text !== undefined && { text }) })
const promptUnder = (extension: ExtensionInfo, prompt: PromptInfo) => !!ownerOf(extension, prompt.setting)

type BelongingProps = {
  extension: ExtensionInfo
  setting: ExtensionSetting
  disabled: boolean
  save: (key: string) => (value: string | number | boolean) => void
  savePrompt: (id: string, text?: string) => void
}

// What sits inside a setting's row: its checkboxes and its prompts, under a boolean only while it's on, such as Memory's
// Notice rules with the kinds it looks for and what counts as a rule.
const checksOf = (extension: ExtensionInfo, setting: ExtensionSetting) =>
  extension.settings.filter((s) => s.under === setting.key && belongsUnder(extension, s))
const promptsOf = (extension: ExtensionInfo, setting: ExtensionSetting) =>
  (extension.prompts ?? []).filter((prompt) => prompt.setting === setting.key)
const hasBelonging = (extension: ExtensionInfo, setting: ExtensionSetting) =>
  !(setting.type === 'boolean' && extension.values[setting.key] !== true) &&
  (checksOf(extension, setting).length > 0 || promptsOf(extension, setting).length > 0)

function BelongingTo({ extension, setting, disabled, save, savePrompt }: BelongingProps) {
  const checks = checksOf(extension, setting)
  const prompts = promptsOf(extension, setting)
  return (
    <div className="flex flex-col gap-4 pt-4">
      {checks.length > 0 && (
        <fieldset className="flex flex-wrap gap-x-16 gap-y-6" aria-label={`${setting.label}: what it looks for`}>
          {checks.map((check) => (
            <label
              key={check.key}
              id={settingAnchor('extension', extension.id, check.key)}
              className="flex scroll-mt-12 items-center gap-6 text-sm"
            >
              <input
                type="checkbox"
                checked={extension.values[check.key] === true}
                disabled={disabled}
                onChange={(e) => save(check.key)(e.target.checked)}
              />
              {check.hint ? (
                <Hint text={check.hint}>
                  <span tabIndex={0}>{check.label}</span>
                </Hint>
              ) : (
                check.label
              )}
            </label>
          ))}
        </fieldset>
      )}
      {checks.length > 0 && checks.every((check) => extension.values[check.key] !== true) && (
        <span className="text-sm text-amber">Nothing is ticked, so nothing is noticed.</span>
      )}
      {/* The prompt is plumbing few people change: one quiet "Edit …" line opens it (search opens it too, as a fold). */}
      {prompts.map((prompt) => (
        <PromptFold
          key={prompt.id}
          prompt={prompt}
          name={`Edit ${prompt.label.charAt(0).toLowerCase()}${prompt.label.slice(1)}…`}
          anchor={promptAnchor(extension.id, prompt.id)}
          disabled={disabled}
          save={(text) => savePrompt(prompt.id, text)}
        />
      ))}
    </div>
  )
}

const WHERE: Record<PromptInfo['where'], string> = {
  instructions: 'In every session’s instructions',
  message: 'With your message',
  background: 'To a model it calls on its own',
  tool: 'A tool’s description',
}

// The extension's prompts (Extension.prompts and its tools' descriptions): the text agents are sent, which the user can
// change, with Reset to default. Each has an id (prompt-<extension>-<prompt>) that the Inspector's Edit links scroll to.
function PromptsSection({ extension, inspector, connected, send }: SetupProps & { inspector: boolean }) {
  return (
    <Section title="Prompts" hint={`What ${extension.name} tells agents.`} more={promptsMore(inspector)} plain>
      {extension.fixedInstructions && (
        <p className="pb-4 text-sm text-faint">It also adds instructions it doesn’t name as prompts, so they can’t be edited.</p>
      )}
      <div className={GROUP}>
        <PromptRows
          prompts={extension.prompts!.filter((prompt) => !promptUnder(extension, prompt))}
          anchorOf={(id) => promptAnchor(extension.id, id)}
          disabled={!connected}
          save={savePromptOf(extension, send)}
        />
      </div>
    </Section>
  )
}

/** What editing a prompt does, behind the ⓘ of each Prompts heading; the Inspector only while it's there to look in. */
export const promptsMore = (inspector: boolean) => `Your edit is sent instead of the default${inspector ? '; the Inspector shows where each is sent' : ''}.`
export const hasInspector = (extensions: readonly ExtensionInfo[]) => extensions.some((e) => e.id === 'inspector' && e.enabled)

export const promptAnchor = (extension: string, prompt: string) => `prompt-${extension}-${prompt.replace(/[^a-z0-9-]/gi, '-')}`

// A prompt changed from its default: on its fold's line.
const EDITED = <span className="shrink-0 rounded-full bg-accent/14 px-6 py-1 text-xs text-accent">Edited</span>
const UPDATED_DEFAULT = <span className="shrink-0 rounded-full bg-amber/14 px-6 py-1 text-xs text-amber">Updated default</span>
const PROMPT_ROW = 'py-8 not-first:border-t'

type PromptFoldProps = Omit<PromptRowProps, 'prompt'> & { prompt: PromptInfo; /** What its line says, when not its label. */ name?: string; className?: string }

/**
 * A prompt as one closed line, few people change one: its name, Edited, and Updated default if there's a newer one, which
 * open its box. Search and the Inspector's Edit links open it too (revealSetting opens each fold around what it finds).
 */
export function PromptFold({ prompt, name = prompt.label, className = '', ...row }: PromptFoldProps) {
  return (
    <Fold
      className={className}
      data-prompt-fold={prompt.id}
      summary={
        <>
          <Text kind="name">{name}</Text>
          {prompt.edited && EDITED}
          {prompt.updatedDefault && UPDATED_DEFAULT}
        </>
      }
    >
      <PromptRow prompt={prompt} {...row} />
    </Fold>
  )
}

type PromptRowsProps = { prompts: PromptInfo[]; anchorOf: (id: string) => string; disabled: boolean; save: (id: string, text?: string) => void }

/** Prompts as closed rows of a card (GROUP), then what its tools say about themselves, all behind one row. */
export function PromptRows({ prompts, anchorOf, disabled, save }: PromptRowsProps) {
  const fold = (prompt: PromptInfo, className: string, name?: string) => (
    <PromptFold key={prompt.id} prompt={prompt} name={name} className={className} anchor={anchorOf(prompt.id)} disabled={disabled} save={(text) => save(prompt.id, text)} />
  )
  const tools = prompts.filter((prompt) => prompt.where === 'tool')
  return (
    <>
      {prompts.filter((prompt) => prompt.where !== 'tool').map((prompt) => fold(prompt, PROMPT_ROW))}
      {tools.length > 0 && (
        <Fold
          className={PROMPT_ROW}
          data-tool-descriptions=""
          summary={
            <>
              Tool descriptions ({tools.length})
              {tools.some((prompt) => prompt.edited) && EDITED}
              {tools.some((prompt) => prompt.updatedDefault) && UPDATED_DEFAULT}
            </>
          }
        >
          <div className="flex flex-col pt-4 pl-16">{tools.map((prompt) => fold(prompt, 'py-2', prompt.tool))}</div>
        </Fold>
      )}
    </>
  )
}

type PromptRowProps = { prompt: PromptInfo; anchor: string; disabled: boolean; save: (text?: string) => void }
/** Puts a prompt's or a text setting's default back in its box, saved by `save`, with Undo for what the user had. */
function backToDefault({ label, default: standard }: { label: string; default: string }, yours: string, setDraft: (text: string) => void, save: () => void, undo: (text: string) => void) {
  setDraft(standard)
  save()
  if (yours.trim() && yours !== standard) showToast({ message: `${label}: back to the default`, action: { label: 'Undo', run: () => undo(yours) } })
}

/** Reset to default, its room kept while there's nothing to reset, so typing the first letter moves nothing. */
const ResetButton = ({ shown, disabled, reset, className }: { shown: boolean; disabled: boolean; reset: () => void; className?: string }) => (
  <Steady button room="Reset to default" className={className}>
    {shown && (
      <Button size="small" disabled={disabled} onClick={reset}>
        Reset to default
      </Button>
    )}
  </Steady>
)

/** A prompt's box: where it goes (its description when it has one, as that says so; else the place), Reset, and its text. */
export function PromptRow({ prompt, anchor, disabled, save }: PromptRowProps) {
  const [draft, setDraft] = useState(prompt.text)
  const [was, setWas] = useState(prompt.text)
  if (prompt.text !== was) {
    setWas(prompt.text)
    setDraft(prompt.text)
  }
  const reset = (yours: string) => backToDefault(prompt, yours, setDraft, () => save(), save)
  const commit = () => {
    if (!draft.trim()) {
      if (prompt.edited) reset(prompt.text)
      else setDraft(prompt.default)
    } else if (draft !== prompt.text) save(draft)
  }
  const resetButton = (
    <ResetButton shown={prompt.edited || draft !== prompt.default} disabled={disabled} reset={() => reset(draft.trim() ? draft : prompt.text)} className="order-1 ml-auto shrink-0" />
  )
  return (
    <div id={anchor} className="flex scroll-mt-12 flex-col gap-6 pt-6 pb-4">
      {/* On a narrow page the text has the whole line, and the button (its room) goes under the field. */}
      <div className="flex items-start gap-8 @max-[400px]/settings:contents">
        <span className="min-w-0 flex-1 text-sm text-muted">{prompt.description ? linked(prompt.description) : WHERE[prompt.where]}</span>
        {resetButton}
      </div>
      <textarea
        className={TEXT_BOX}
        aria-label={prompt.label}
        rows={Math.min(12, Math.max(3, Math.ceil(draft.length / 90)))}
        spellCheck={false}
        placeholder="Empty: the default is used once you leave the box."
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
      />
    </div>
  )
}

type ExtensionSettingProps = {
  /** The row's anchor, for search. */
  id?: string
  setting: ExtensionSetting
  value: string | number | boolean | undefined
  disabled: boolean
  // Why it's greyed out: an extension it needs is off (ExtensionSetting.requires).
  blocked?: string
  // A longer why, under the description, as other Settings rows give it.
  hint?: string
  // More of the why, under ⓘ after the hint, with the rest of a long description.
  more?: string
  save: (value: string | number | boolean) => void
  // Drawn inside the row, under it, such as a switch's checkboxes and prompt.
  below?: ReactNode
}

const HAS_LINK = /https:\/\//

// What an extension that's on still needs before it works (ExtensionInfo.needs). Its page's settings say how to set it up.
export function NeedsLine({ text }: { text: string }) {
  return (
    <span className="block text-amber" data-testid="extension-needs">
      {text}
    </span>
  )
}

// Why an extension, or one of its settings, can't be used now, such as "Needs the Browser extension".
export function BlockedLine({ text }: { text: string }) {
  return (
    <span className="block text-faint" data-testid="extension-blocked">
      {text}
    </span>
  )
}

// A number setting drawn as a slider (ExtensionSetting's slider): its warning follows the thumb under the row, and the
// value is saved when a stop is picked.
function SliderSettingRow({
  setting,
  value,
  disabled,
  save,
  row,
}: {
  setting: Extract<ExtensionSetting, { type: 'number' }>
  value: number
  disabled?: boolean
  save: (value: number) => void
  row: (control: ReactNode, below?: ReactNode, wide?: boolean) => ReactNode
}) {
  const [shown, setShown] = useSliderValue(value)
  return row(
    <Slider
      label={setting.label}
      value={shown}
      min={setting.min ?? setting.slider?.steps?.[0] ?? 0}
      max={setting.max ?? setting.slider?.steps?.at(-1) ?? 100}
      steps={setting.slider?.steps}
      disabled={disabled}
      onInput={setShown}
      onCommit={(next) => {
        setShown(next)
        if (next !== value) save(next)
      }}
    />,
    <SliderWarning warn={setting.warn} value={shown} />,
    true,
  )
}

// A number setting's box: empty when the value is the one an empty box stands for (ExtensionSetting's empty).
const shown = (setting: ExtensionSetting, value: ExtensionSettingProps['value']) =>
  setting.type === 'number' && setting.empty && value === setting.empty.value ? '' : String(value)

// One extension setting. Its description's first sentence shows in the row and the whole of it on hover; one with a
// link shows whole, so the link can be clicked.
/** An extension setting's description, as one short line and the rest: a long one keeps its first sentence inline. */
export function firstSentence(text?: string): [string | undefined, string | undefined] {
  if (!text || text.length <= HINT_SHORT) return [text, undefined]
  const m = /^(.+?[.!?])\s+([A-Z"“‘(][\s\S]*)$/.exec(text)
  return m ? [m[1], m[2]] : [text, undefined]
}
const HINT_SHORT = 90

export function ExtensionSettingRow({ id, setting, value, disabled, blocked, hint, more: moreRow, save, below: belowRow }: ExtensionSettingProps) {
  const [draft, setDraft] = useState(shown(setting, value))
  const [was, setWas] = useState(value)
  if (value !== was) {
    setWas(value)
    setDraft(shown(setting, value))
  }
  const [text, rest] = firstSentence(setting.description?.trim())
  const show = (t: string) => (HAS_LINK.test(t) ? linked(t) : t)
  const shownText = text && show(text)
  // The rest of a long description, then the extension's own hint, under ⓘ.
  const more = [rest, setting.hint, moreRow].filter(Boolean).join(' ')
  const row = (control: ReactNode, below?: ReactNode, wide?: boolean) => (
    <SettingRow
      id={id}
      wide={wide}
      name={setting.label}
      hint={hint}
      more={more ? show(more) : undefined}
      description={
        (text || blocked) && (
          <>
            {shownText}
            {blocked && <BlockedLine text={blocked} />}
          </>
        )
      }
      below={below || belowRow ? <>{below}{belowRow}</> : undefined}
    >
      {control}
    </SettingRow>
  )
  if (setting.type === 'boolean') {
    return row(<Switch label={setting.label} checked={value === true} disabled={disabled} onChange={save} />)
  }
  if (setting.type === 'text') {
    const reset = () => backToDefault(setting, draft.trim() ? draft : typeof value === 'string' ? value : '', setDraft, () => save(''), save)
    const commit = () => {
      if (!draft.trim()) reset()
      else if (draft !== value) save(draft)
    }
    const box = {
      'aria-label': setting.label,
      spellCheck: false,
      value: draft,
      disabled,
      onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
      onBlur: commit,
    }
    return row(
      <ResetButton shown={draft !== setting.default} disabled={disabled} reset={reset} />,
      setting.rows === 1 ? (
        <input
          {...box}
          className="block w-full px-8 py-6 font-mono text-sm focus:border-accent disabled:text-muted"
          type="text"
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && commit()}
        />
      ) : (
        <textarea {...box} className={TEXT_BOX} rows={setting.rows ?? 4} />
      ),
    )
  }
  if (setting.type === 'select') {
    return row(
      <Select
        label={setting.label}
        value={String(value)}
        disabled={disabled}
        options={setting.options.map((option) => ({ value: String(option.value), label: option.label }))}
        onChange={(picked) => {
          const option = setting.options.find((o) => String(o.value) === picked)
          if (option) save(option.value)
        }}
      />,
    )
  }
  if (setting.slider) return <SliderSettingRow setting={setting} value={typeof value === 'number' ? value : setting.default} disabled={disabled} save={save} row={row} />
  const commit = () => {
    const next = draft.trim() ? Number(draft) : setting.empty?.value
    if (next !== undefined && !settingProblem(setting, next) && next !== value) save(next)
    else setDraft(shown(setting, value))
  }
  return row(
    <input
      className={setting.empty ? 'w-120' : 'w-72'}
      aria-label={setting.label}
      type="number"
      placeholder={setting.empty?.placeholder}
      min={setting.min}
      max={setting.max}
      step={setting.integer ? 1 : 'any'}
      value={draft}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />,
  )
}
