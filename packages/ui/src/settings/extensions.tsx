// The Extensions page's Built-in tab, an extension's setup (dialog and row), and the sub-page an extension with
// something to set gets.
import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { AlertDialog } from 'radix-ui'
import { settingProblem, type ClientMessage, type ExtensionInfo, type PromptInfo } from '@kothar/core/shared'
import type { ExtensionSetting } from '@kothar/extension-api'
import { Button, ErrorText, GROUP, Hint, MOTION, Select, showToast, Switch, useReturnFocus } from '../controls.tsx'
import { UsesList } from '../marketplace.tsx'
import { ExtensionViewer } from '../extension-view.tsx'
import { Advanced, linked, SettingRow } from './rows.tsx'
import { rememberExtensionTab } from './extension-tabs.tsx'
import { promptsOnly, settingAnchor } from './search.ts'
import type { Page, PageProps } from './types.ts'
import { ExtensionTools, useToolCost } from './tool-cost.tsx'

/** Opens an extension's sub-page; the "‹ Extensions" link there comes back to it. */
export function OptionsButton({ extension, openPage }: { extension: ExtensionInfo; openPage: (page: string) => void }) {
  return (
    <Button
      size="small"
      id={optionsId(extension.id)}
      aria-label={`${extension.name} options`}
      onClick={() => openPage(`extension:${extension.id}`)}
    >
      Options…
    </Button>
  )
}

export const optionsId = (extension: string) => `extension-options-${extension.replace(/[^a-z0-9-]/gi, '-')}`

export function BuiltInSection({ extensions: all, connected, send, openPage }: PageProps) {
  // Always-on ones (Home) are part of Kothar, with no switch: their pages sit under Options.
  const extensions = all.filter((m) => !m.community && !m.alwaysOn)
  const [setupFor, setSetupFor] = useState<string>()
  const [setupShown, setSetupShown] = useState(false)
  const extension = extensions.find((m) => m.id === setupFor && m.enabled)
  const status = extension?.setup?.status
  const settled = !status || status === 'ready'
  if (setupFor && settled && status !== undefined) setSetupFor(undefined)
  const open = !settled && (setupShown || status !== 'checking')
  if (open !== setupShown) setSetupShown(open)
  const close = () => {
    setSetupFor(undefined)
    setSetupShown(false)
  }
  return (
    // The tab says Built-in, so no title of its own.
    <section id="section-built-in-extensions" aria-label="Built-in extensions" className="flex scroll-mt-12 flex-col rounded transition-colors">
      <div className={GROUP}>
      {extensions.map((m) => (
        <SettingRow
          key={m.id}
          id={settingAnchor('extension', m.id)}
          name={m.name}
          description={
            <>
              {m.description.trim()}
              {/* One with a page shows it there, beside its kind; one without, here. */}
              {m.docs && !hasPage(m) && (
                <span className="block">
                  <DocsLink extension={m} />
                </span>
              )}
              {m.enabled && m.setup?.status === 'missing' && <span className="block text-amber">{setupTitle(m)}</span>}
              {m.enabled && m.needs && <NeedsLine text={m.needs} open={hasPage(m) && openPage ? () => openPage(`extension:${m.id}`) : undefined} />}
              {m.blocked && <BlockedLine text={m.blocked} />}
            </>
          }
          below={m.loadError && <ErrorText>Couldn't load: {m.loadError}</ErrorText>}
        >
          {hasPage(m) && openPage && <OptionsButton extension={m} openPage={openPage} />}
          <Switch
            label={m.name}
            checked={m.enabled}
            disabled={!connected || m.loadError !== undefined || (!m.enabled && m.blocked !== undefined)}
            onChange={(enabled) => {
              send({ type: 'extension.setEnabled', extensionId: m.id, enabled })
              if (enabled && m.setup) setSetupFor(m.id)
            }}
          />
        </SettingRow>
      ))}
      </div>
      {extension?.setup && <ExtensionSetupDialog open={open} extension={extension} connected={connected} send={send} close={close} />}
    </section>
  )
}


const setupTitle = (extension: ExtensionInfo) => extension.setup?.message ?? `${extension.name} isn't set up`

type SetupProps = { extension: ExtensionInfo; connected: boolean; send: (m: ClientMessage) => void }

function SetupStatus({ extension }: { extension: ExtensionInfo }) {
  const setup = extension.setup!
  const percent = Math.round((setup.progress ?? 0) * 100)
  return (
    <>
      {setup.status === 'installing' && (
        <div className="flex flex-col gap-6">
          <div
            role="progressbar"
            aria-label={`Installing ${extension.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-6 overflow-hidden rounded-full bg-raised shadow-sunken"
          >
            <div className="h-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <span className="text-sm text-muted">{setup.progressText ?? 'Installing…'}</span>
        </div>
      )}
      {setup.status === 'checking' && <span className="text-sm text-muted">Checking…</span>}
      {setup.error && <ErrorText>{setup.error}</ErrorText>}
    </>
  )
}

function ExtensionSetupDialog({ open, extension, connected, send, close }: SetupProps & { open: boolean; close: () => void }) {
  const focus = useReturnFocus()
  const installing = extension.setup?.status === 'installing'
  const cancel = () => {
    if (installing) send({ type: 'extension.cancelInstall', extensionId: extension.id })
    close()
  }
  return (
    <AlertDialog.Root open={open} onOpenChange={(open) => open || close()}>
      <AnimatePresence>
        {open && (
          <AlertDialog.Portal forceMount>
            <AlertDialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 bg-backdrop" {...MOTION.fade} />
            </AlertDialog.Overlay>
            <AlertDialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={focus.remember}
              onCloseAutoFocus={focus.restore}
            >
              <m.div
                className="fixed inset-0 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(420px,calc(100vw-32px))] flex-col gap-16 scroll-inset overflow-y-auto rounded-xl border bg-panel pt-14 pr-2 pb-16 pl-16 text-text shadow-overlay"
                {...MOTION.pop}
              >
                <div className="flex flex-col gap-4">
                  <AlertDialog.Title className="display text-title leading-[1.2]">{setupTitle(extension)}</AlertDialog.Title>
                  {extension.setup?.description && <p className="text-sm text-muted">{linked(extension.setup.description)}</p>}
                </div>
                <SetupStatus extension={extension} />
                <div className="flex justify-end gap-8">
                  <Button onClick={cancel}>Cancel</Button>
                  <Button
                    variant="primary"
                    disabled={!connected || extension.setup?.status !== 'missing'}
                    onClick={() => send({ type: 'extension.install', extensionId: extension.id })}
                  >
                    {installing ? 'Installing…' : 'Install'}
                  </Button>
                </div>
              </m.div>
            </AlertDialog.Content>
          </AlertDialog.Portal>
        )}
      </AnimatePresence>
    </AlertDialog.Root>
  )
}

function ExtensionSetupRow({ extension, connected, send }: SetupProps) {
  const status = extension.setup!.status
  return (
    <SettingRow
      name={<span className={status === 'ready' ? '' : 'text-amber'}>{setupTitle(extension)}</span>}
      description={linked(extension.setup!.description)}
      below={(status === 'installing' || status === 'checking' || extension.setup!.error) && <SetupStatus extension={extension} />}
    >
      {status === 'ready' && <span className="rounded-full bg-green/14 px-8 py-2 text-xs text-green">Ready</span>}
      {status === 'missing' && (
        <Button variant="primary" disabled={!connected} onClick={() => send({ type: 'extension.install', extensionId: extension.id })}>
          Install
        </Button>
      )}
      {status === 'installing' && (
        <Button disabled={!connected} onClick={() => send({ type: 'extension.cancelInstall', extensionId: extension.id })}>
          Cancel
        </Button>
      )}
    </SettingRow>
  )
}

// The extension's own part of its page (Extension.settingsView), drawn by the core. Opening the page asks for a fresh
// one, as what it shows (such as disk use) may have changed since.
function ExtensionSettingsView({ extension, connected, send }: SetupProps) {
  const { id } = extension
  useEffect(() => {
    if (connected) send({ type: 'extension.settingsView.get', extensionId: id })
  }, [connected, id, send])
  const shown = extension.settingsView
  if (!shown) return null
  return (
    <div className="flex flex-col py-12 not-first:border-t">
      <ExtensionViewer
        view={shown.view}
        error={shown.error}
        act={(action) => connected && send({ type: 'extension.settingsView.action', extensionId: id, action })}
        reveal={(path) => connected && send({ type: 'reveal', path })}
      />
    </div>
  )
}

// An extension with something to set (settings, a setup, a settings view or prompts) gets a page, as in Obsidian, reached
// from its row's Options… whether it's on or off; a community one's while community extensions are on. An always-on
// one's page is in the nav, as part of Kothar, with no switch; one with only prompts has none (see promptsOnly).
export const hasPage = (extension: ExtensionInfo) =>
  !!(extension.setup || extension.settings.length || extension.settingsView || extension.prompts?.length) && !promptsOnly(extension)

export const extensionPages = (extensions: ExtensionInfo[], communityExtensions: boolean): Page[] =>
  extensions
    .filter((extension) => (!extension.community || communityExtensions) && hasPage(extension))
    .map((extension) => ({
      id: `extension:${extension.id}`,
      sub: !extension.alwaysOn,
      title: extension.name,
      body: ({ connected, send, openMarketplace }: PageProps) => (
        <ExtensionPage extension={extension} connected={connected} send={send} openMarketplace={openMarketplace} />
      ),
    }))

const TAB_NAMES = { tool: 'Tools', skill: 'Skills' } as const

// The extension's docs page (Extension.docs), opened in the browser: a new tab, or the desktop app's default browser.
export function DocsLink({ extension }: { extension: ExtensionInfo }) {
  return (
    <a
      className="text-accent underline-offset-2 hover:underline"
      href={extension.docs}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${extension.name} docs, opens in your browser`}
      data-testid="extension-docs"
    >
      Docs ↗
    </a>
  )
}

function ExtensionPage({ extension, connected, send, openMarketplace }: SetupProps & { openMarketplace?: PageProps['openMarketplace'] }) {
  const { enabled, community, alwaysOn } = extension
  // A community extension's settings view draws only while it runs; a built-in's, while off too.
  const shownOff = !!extension.settingsView && !community
  const uses = community?.uses ?? extension.uses
  const cost = useToolCost(send, connected, [extension])
  // ‹ Extensions comes back to the tab this extension's row is on.
  useEffect(() => {
    if (!alwaysOn) rememberExtensionTab(community ? 'community' : 'built-in')
  }, [alwaysOn, community])
  return (
    <>
    <div className={GROUP}>
      <SettingRow
        id={settingAnchor('extension-page', extension.id)}
        name={extension.name}
        description={
          <>
            {extension.description}
            <span className="block text-faint" data-testid="extension-kind">
              {community
                ? `Community extension · ${community.version}${community.author ? ` by ${community.author}` : ''}`
                : alwaysOn
                  ? 'Part of Kothar'
                  : 'Built-in extension'}
              {extension.docs && (
                <>
                  {' · '}
                  <DocsLink extension={extension} />
                </>
              )}
            </span>
            {enabled && extension.needs && <NeedsLine text={extension.needs} />}
            {extension.blocked && <BlockedLine text={extension.blocked} />}
          </>
        }
        below={extension.loadError && <ErrorText>Couldn't load: {extension.loadError}</ErrorText>}
      >
        {!alwaysOn && <Switch
          label={`${extension.name} on`}
          checked={enabled}
          disabled={!connected || (!community && extension.loadError !== undefined) || (!enabled && extension.blocked !== undefined)}
          onChange={(on) => send({ type: 'extension.setEnabled', extensionId: extension.id, enabled: on })}
        />}
      </SettingRow>
      {uses && <SettingRow name={community ? 'Uses' : 'What it does'} description={<UsesList uses={uses} />} />}
      {enabled && extension.market && openMarketplace && (
        <SettingRow
          name={`Your ${TAB_NAMES[extension.market.kind].toLowerCase()}`}
          description={`See, add and remove them in the ${TAB_NAMES[extension.market.kind]} tab, whether or not the Marketplace is on.`}
        >
          <Button size="small" data-open-market-tab onClick={() => openMarketplace(extension.market!.kind)}>
            Open {TAB_NAMES[extension.market.kind]}
          </Button>
        </SettingRow>
      )}
      {enabled && extension.setup && <ExtensionSetupRow extension={extension} connected={connected} send={send} />}
      {enabled && extension.settings.filter((setting) => !belongsUnder(extension, setting)).map((setting) => {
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
                savePrompt={(id, text) => send({ type: 'extension.prompt.set', extensionId: extension.id, promptId: id, ...(text !== undefined && { text }) })}
              />
            }
          />
        )
      })}
      {extension.settingsView && <ExtensionSettingsView extension={extension} connected={connected} send={send} />}
      {!enabled && !shownOff && (
        <p className="py-12 text-sm text-faint">Turn {extension.name} on to change its settings.</p>
      )}
    </div>
    <ExtensionTools extension={extension} cost={cost} />
    {extension.prompts?.some((prompt) => !promptUnder(extension, prompt)) ? (
      <Advanced page={`extension:${extension.id}`}>
        <PromptsSection extension={extension} connected={connected} send={send} />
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
      {prompts.map((prompt) => (
        <PromptRow
          key={prompt.id}
          prompt={prompt}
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
function PromptsSection({ extension, connected, send }: SetupProps) {
  return (
    <section aria-label="Prompts" className="flex flex-col">
      <h3 className="text-ui font-semibold">Prompts</h3>
      <p className="pb-4 text-sm text-muted">
        What {extension.name} tells agents. Your edits are sent instead of the defaults; the Inspector shows each where
        it’s sent.
      </p>
      {extension.fixedInstructions && (
        <p className="pb-4 text-sm text-faint">It also adds instructions it doesn’t name as prompts, so they can’t be edited.</p>
      )}
      {extension.prompts!.filter((prompt) => !promptUnder(extension, prompt)).map((prompt) => (
        <PromptRow
          key={prompt.id}
          prompt={prompt}
          anchor={promptAnchor(extension.id, prompt.id)}
          disabled={!connected}
          save={(text) => send({ type: 'extension.prompt.set', extensionId: extension.id, promptId: prompt.id, ...(text !== undefined && { text }) })}
        />
      ))}
    </section>
  )
}

export const promptAnchor = (extension: string, prompt: string) => `prompt-${extension}-${prompt.replace(/[^a-z0-9-]/gi, '-')}`

export function PromptRow({ prompt, anchor, disabled, save }: { prompt: PromptInfo; anchor: string; disabled: boolean; save: (text?: string) => void }) {
  const [draft, setDraft] = useState(prompt.text)
  const [was, setWas] = useState(prompt.text)
  if (prompt.text !== was) {
    setWas(prompt.text)
    setDraft(prompt.text)
  }
  const reset = (yours: string) => {
    setDraft(prompt.default)
    save()
    if (yours.trim() && yours !== prompt.default) {
      showToast({ message: `${prompt.label}: back to the default`, action: { label: 'Undo', run: () => save(yours) } })
    }
  }
  const commit = () => {
    if (!draft.trim()) {
      if (prompt.edited) reset(prompt.text)
      else setDraft(prompt.default)
    } else if (draft !== prompt.text) save(draft)
  }
  return (
    <div id={anchor} className="flex scroll-mt-12 flex-col gap-6 py-10">
      <div className="flex items-center gap-8">
        <span className="text-sm font-medium">{prompt.label}</span>
        {prompt.edited && <span className="rounded-full bg-accent/14 px-6 py-1 text-xs text-accent">Edited</span>}
        {prompt.updatedDefault && (
          <span className="rounded-full bg-amber/14 px-6 py-1 text-xs text-amber">
            Updated default
          </span>
        )}
        <span className="ml-auto text-xs text-faint">{WHERE[prompt.where]}</span>
        {(prompt.edited || draft !== prompt.default) && (
          <Button
            size="small"
            disabled={disabled}
            onClick={() => reset(draft.trim() ? draft : prompt.text)}
          >
            Reset to default
          </Button>
        )}
      </div>
      {prompt.description && <span className="text-sm text-muted">{linked(prompt.description)}</span>}
      <textarea
        className="block w-full resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent disabled:text-muted"
        aria-label={prompt.label}
        rows={Math.min(12, Math.max(3, Math.ceil(draft.length / 90)))}
        spellCheck={false}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
      />
      {!draft.trim() && <span className="text-sm text-muted">Empty: the default is used once you leave the box.</span>}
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
  save: (value: string | number | boolean) => void
  // Drawn inside the row, under it, such as a switch's checkboxes and prompt.
  below?: ReactNode
}

const HAS_LINK = /https:\/\//

// Why an extension, or one of its settings, can't be used now, such as "Needs the Browser extension".
// What an extension that's on still needs before it works (ExtensionInfo.needs). In the list, a link to its page, where
// its settings say how to set it up.
function NeedsLine({ text, open }: { text: string; open?: () => void }) {
  return (
    <span className="block text-amber" data-testid="extension-needs">
      {text}
      {open && (
        <>
          {' · '}
          <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={open}>
            How to set it up
          </button>
        </>
      )}
    </span>
  )
}

function BlockedLine({ text }: { text: string }) {
  return (
    <span className="block text-faint" data-testid="extension-blocked">
      {text}
    </span>
  )
}

// A number setting's box: empty when the value is the one an empty box stands for (ExtensionSetting's empty).
const shown = (setting: ExtensionSetting, value: ExtensionSettingProps['value']) =>
  setting.type === 'number' && setting.empty && value === setting.empty.value ? '' : String(value)

// One extension setting. Its description's first sentence shows in the row and the whole of it on hover; one with a
// link shows whole, so the link can be clicked.
export function ExtensionSettingRow({ id, setting, value, disabled, blocked, hint, save, below: belowRow }: ExtensionSettingProps) {
  const [draft, setDraft] = useState(shown(setting, value))
  const [was, setWas] = useState(value)
  if (value !== was) {
    setWas(value)
    setDraft(shown(setting, value))
  }
  const text = setting.description?.trim()
  const withLink = !!text && HAS_LINK.test(text)
  const shownText = withLink ? linked(text) : text
  const row = (control: ReactNode, below?: ReactNode) => (
    <SettingRow
      id={id}
      name={setting.label}
      hint={hint}
      description={
        (text || blocked) && (
          <>
            {text && setting.hint ? (
              <Hint text={setting.hint}>
                <span className="w-fit" tabIndex={0}>
                  {shownText}
                </span>
              </Hint>
            ) : (
              shownText
            )}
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
    const reset = () => {
      const yours = draft.trim() ? draft : typeof value === 'string' ? value : ''
      setDraft(setting.default)
      save('')
      if (yours.trim() && yours !== setting.default) {
        showToast({ message: `${setting.label}: back to the default`, action: { label: 'Undo', run: () => save(yours) } })
      }
    }
    const commit = () => {
      if (!draft.trim()) reset()
      else if (draft !== value) save(draft)
    }
    return row(
      draft !== setting.default && (
        <Button size="small" disabled={disabled} onClick={reset}>
          Reset to default
        </Button>
      ),
      setting.rows === 1 ? (
        <input
          className="block w-full px-8 py-6 font-mono text-sm focus:border-accent disabled:text-muted"
          aria-label={setting.label}
          type="text"
          spellCheck={false}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && commit()}
        />
      ) : (
        <textarea
          className="block w-full resize-y px-8 py-6 font-mono text-sm leading-[1.5] focus:border-accent disabled:text-muted"
          aria-label={setting.label}
          rows={setting.rows ?? 4}
          spellCheck={false}
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
        />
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
