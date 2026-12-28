// Settings → General → Open files with: what a file in a chat opens with when it's clicked. Code and text files (an
// editor, Terminal, a command of the user's own); then PDFs, Pictures and Everything else, each the Mac's default app
// or one app; then rows the user adds for one file type (.md → Obsidian), which come before every other row. The core
// decides which row a file takes (open-with.ts); this only draws the rows and sends the picks.
import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { OpenWithApp } from '@kothar/core/shared'
import { Select, type SelectOption } from '../controls.tsx'
import { MoreMenu } from '../menu.tsx'
import { NameField } from '../name-field.tsx'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS } from './search.ts'
import type { PageProps } from './types.ts'

type Props = Pick<PageProps, 'workFolder' | 'connected' | 'send'>

export const OPEN_WITH_TITLE = 'Open files with'
export const EDITOR_NAME = 'Code and text'
const EDITOR_HINT = 'Source files, Markdown, JSON, plain text and dotfiles.'
const EDITOR_MORE = 'Terminal opens at the file’s folder; an editor opens at the line.'
const COMMAND_HINT =
  'Runs without a shell. {file}, {line} and {col} are filled in; without {file}, the file goes at the end.'
const SECTION_HINT = 'Every row starts on your Mac’s default app. A file type you add comes first.'
export const ADD_TYPE = 'Add a file type'

// The rows every install has, after Code and text, in order.
const ROWS = [
  { row: 'pdf', name: 'PDFs', anchor: ANCHORS.openPdfs },
  { row: 'image', name: 'Pictures', anchor: ANCHORS.openPictures },
  { row: 'other', name: 'Everything else', anchor: ANCHORS.openOther },
] as const

// A Select value no app path can be: Other app…, which asks macOS's own chooser.
const CHOOSE = 'choose'
const DEFAULT = 'system'
const SEARCH_APPS = { label: 'Search apps', empty: 'No apps match' }

/** An app's name as people know it, from its path: /Applications/Obsidian.app is Obsidian. */
export const appNameOf = (path: string) => path.replace(/\/+$/, '').split('/').pop()!.replace(/\.app$/i, '')

export function OpenWithSection({ workFolder, connected, send }: Props) {
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<string>()
  const types = Object.entries(workFolder.openWith?.types ?? {})
  const lists = workFolder.openWithApps ?? {}
  const appRow = (row: string, value: string | undefined) => (
    <AppSelect
      label={row.startsWith('.') ? `Open ${row} files with` : ROWS.find((r) => r.row === row)!.name}
      value={value ?? DEFAULT}
      apps={lists[row] ?? []}
      chooser={!!workFolder.chooseApp}
      disabled={!connected}
      pick={(app) => send(app === CHOOSE ? { type: 'openWith.choose', row } : { type: 'openWith.set', row, app })}
    />
  )
  return (
    <Section id={ANCHORS.openWith} title={OPEN_WITH_TITLE} hint={SECTION_HINT}>
      <EditorRow workFolder={workFolder} connected={connected} send={send} />
      {ROWS.map(({ row, name, anchor }) => (
        <SettingRow key={row} id={anchor} name={name}>
          {appRow(row, workFolder.openWith?.[row])}
        </SettingRow>
      ))}
      {types.map(([ext, app]) => (
        <SettingRow
          key={ext}
          name={
            renaming === ext ? (
              <NameField
                label={`Rename ${ext}`}
                initial={ext}
                className="max-w-160 font-mono"
                done={(to) => {
                  setRenaming(undefined)
                  send({ type: 'openWith.rename', from: ext, to })
                }}
                cancel={() => setRenaming(undefined)}
              />
            ) : (
              <span className="font-mono text-sm" data-open-with-type>
                {ext}
              </span>
            )
          }
        >
          {appRow(ext, app)}
          <MoreMenu
            label={`More for ${ext}`}
            disabled={!connected}
            items={[
              { label: 'Rename', focuses: true, run: () => setRenaming(ext) },
              { label: 'Remove', danger: true, run: () => send({ type: 'openWith.remove', ext }) },
            ]}
          />
        </SettingRow>
      ))}
      {adding ? (
        <SettingRow
          id={ANCHORS.openWithAdd}
          name={
            <NameField
              label="New file type"
              initial=""
              placeholder=".md"
              // A field on a line of its own, so as tall as every other field, not as a name renamed in its row.
              className="min-h-control max-w-160 px-8 font-mono"
              done={(ext) => {
                setAdding(false)
                send({ type: 'openWith.add', ext })
              }}
              cancel={() => setAdding(false)}
            />
          }
        />
      ) : (
        <div id={ANCHORS.openWithAdd} className="flex scroll-mt-12 border-t py-6">
          <button
            type="button"
            className="-mx-8 flex min-h-30 w-fit items-center gap-8 rounded-md px-8 text-sm text-muted enabled:hover:bg-raised enabled:hover:text-text disabled:text-faint"
            disabled={!connected}
            onClick={() => setAdding(true)}
            data-open-with-add
          >
            <Plus aria-hidden size={14} strokeWidth={2} />
            {ADD_TYPE}
          </button>
        </div>
      )}
    </Section>
  )
}

type AppSelectProps = {
  label: string
  value: string
  apps: OpenWithApp[]
  chooser: boolean
  disabled: boolean
  pick: (app: string) => void
}

// The default app, the apps macOS says open the type, the picked one if it isn't among them, and Other app….
function AppSelect({ label, value, apps, chooser, disabled, pick }: AppSelectProps) {
  const options: SelectOption[] = [
    { value: DEFAULT, label: 'Default app' },
    ...apps.map((app) => ({ value: app.path, label: app.name })),
    ...(value !== DEFAULT && !apps.some((app) => app.path === value) ? [{ value, label: appNameOf(value) }] : []),
    ...(chooser ? [{ value: CHOOSE, label: 'Other app…' }] : []),
  ]
  return <Select label={label} value={value} disabled={disabled} options={options} search={SEARCH_APPS} onChange={pick} />
}

// Code and text: the system's default app, an installed editor Kothar knows, a terminal at the file's folder, or the
// user's own command. The same editor / editorCommand settings as before the other rows came.
function EditorRow({ workFolder, connected, send }: Props) {
  const choice = workFolder.editor ?? 'system'
  const saved = workFolder.editorCommand ?? ''
  const [command, setCommand] = useState(saved)
  const [shownSaved, setShownSaved] = useState(saved)
  if (saved !== shownSaved) {
    setShownSaved(saved)
    setCommand(saved)
  }
  const save = () => {
    if (command.trim() !== saved) send({ type: 'editor.set', editor: 'custom', command })
  }
  return (
    <SettingRow
      id={ANCHORS.editor}
      name={EDITOR_NAME}
      hint={EDITOR_HINT}
      more={EDITOR_MORE}
      below={
        choice === 'custom' && (
          <div className="flex flex-col gap-4">
            <input
              className="w-full font-mono text-sm"
              aria-label="Command to open files"
              value={command}
              placeholder="nvim-qt +{line} {file}"
              spellCheck={false}
              disabled={!connected}
              onChange={(e) => setCommand(e.target.value)}
              onBlur={save}
              onKeyDown={(e) => e.key === 'Enter' && save()}
            />
            <p className="text-xs text-muted">{COMMAND_HINT}</p>
          </div>
        )
      }
    >
      <Select
        label="Code and text files"
        value={choice}
        disabled={!connected}
        options={[
          { value: 'system', label: 'Default app' },
          ...(workFolder.editors ?? []).map((e) => ({ value: e.id, label: e.name })),
          { value: 'terminal', label: 'Terminal' },
          { value: 'custom', label: 'Custom command' },
        ]}
        onChange={(editor) => send({ type: 'editor.set', editor })}
      />
    </SettingRow>
  )
}
