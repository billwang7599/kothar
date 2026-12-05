// Settings → General (the work folder, what opens files and terminals, notifications, updates, Full Disk Access, the
// largest attachment), Settings → Permissions (the permission profiles, profiles.tsx), and the dialog that
// picks the work folder (also shown before the first space).
import { useState, type FormEvent } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import {
  ATTACHMENT_LIMITS,
  attachmentLimitOf,
  DEFAULT_ATTACHMENT_LIMIT,
  formatBytes,
  sshHostsOf,
  switchedOn,
  type ClientMessage,
  type PermissionSwitch,
  type WorkFolder,
} from '@kothar/core/shared'
import {
  ALLOW_ALL_GROUP,
  ALLOW_ALL_ON,
  FOLDED_SWITCHES,
  MORE_SWITCHES,
  PERMISSIONS,
  setAllowAll,
  switchesShown,
} from '../context-panel.tsx'
import { Button, CHAT_NOUN, ErrorText, GROUP, MOTION, Select, Switch, useReturnFocus, type ToastItem } from '../controls.tsx'
import { Advanced, Section, SettingRow } from './rows.tsx'
import { NotificationsSection } from './notifications.tsx'
import { UpdatesSection } from './updates.tsx'
import { ANCHORS, settingAnchor } from './search.ts'
import { SSH_HOSTS_ABOUT, SshHostsEditor } from '../ssh-hosts.tsx'
import type { PageProps } from './types.ts'
import { FullDiskAccessSection } from './full-disk-access.tsx'

const WORK_FOLDER_TITLE = 'Choose a work folder'
const WORK_FOLDER_HINT = `Agents and subagents do all their work here, each ${CHAT_NOUN.one} in a folder of its own.`
const WORK_FOLDER_MORE = `They can write nowhere else unless you allow it, in Permissions or for a ${CHAT_NOUN.one}.`

const GIT_MODE_SETTING_HINT = 'Whether agents edit your git folder directly, or on a separate branch you merge.'
const GIT_MODE_SETTING_MORE =
  'In the folder: agents edit and commit in your git folder directly, as in Claude Code. On a separate branch: they ' +
  'work on a git worktree in the work folder, and you merge when ready. A space can pick per folder in its folders panel.'

const TERMINAL_ABOUT = 'What Open in Terminal opens.'
const TERMINAL_MORE = 'Automatic uses the app macOS opens shell scripts with, else Terminal.'

const EDITOR_ABOUT = 'What a file path in a chat opens with when you click it.'
const COMMAND_HINT =
  'Runs without a shell. {file}, {line} and {col} are filled in; without {file}, the file goes at the end.'

const ATTACHMENT_LIMIT_HINT = 'Files bigger than this are refused when you attach them.'
const ATTACHMENT_LIMIT_MORE =
  'The core refuses them too. Under it, files over 20 MB (or 75 MB together) still get a warning by the message box.'

export const PERMISSIONS_INTRO = `The default for every ${CHAT_NOUN.one} and worker. Each can choose otherwise in its General tab.`

// Settings → General.
export function GeneralPage({ workFolder, chooseWorkFolder, connected, send }: PageProps) {
  return (
    <>
      <Section title="Work folder">
        <SettingRow
          id={ANCHORS.workFolder}
          name="Work folder"
          hint={WORK_FOLDER_HINT}
          more={WORK_FOLDER_MORE}
          description={<span className="font-mono">{workFolder.path ?? 'Not chosen'}</span>}
        >
          <Button disabled={!connected} onClick={chooseWorkFolder}>
            Change…
          </Button>
        </SettingRow>
        <EditorRow workFolder={workFolder} connected={connected} send={send} />
        {workFolder.terminals && (
          <SettingRow id={ANCHORS.terminal} name="Terminal" hint={TERMINAL_ABOUT} more={TERMINAL_MORE}>
            <Select
              label="Terminal"
              value={workFolder.terminal ?? 'auto'}
              disabled={!connected}
              options={[
                { value: 'auto', label: 'Automatic' },
                ...workFolder.terminals.map((t) => ({ value: t.id, label: t.name })),
              ]}
              onChange={(terminal) => send({ type: 'terminal.set', terminal })}
            />
          </SettingRow>
        )}
      </Section>
      <NotificationsSection />
      <UpdatesSection />
      <FullDiskAccessSection />
      <Advanced page="general">
        <div className={GROUP}>
          <AttachmentLimitRow workFolder={workFolder} connected={connected} send={send} />
        </div>
      </Advanced>
    </>
  )
}

// Settings → Permissions: the switches most people set, Allow all in its own group below them, then the rest (and the
// SSH hosts) under Advanced, which says how many of them are on so none is on unseen.
export function PermissionsPage({ workFolder, connected, send }: PageProps) {
  const allowAll = switchedOn('allowAll', workFolder)
  const row = (name: PermissionSwitch) => {
    const { label, about, amberWhileOn } = PERMISSIONS[name]
    const on = switchedOn(name, workFolder)
    const apply = (enabled: boolean) => send({ type: 'permission.setDefault', name, enabled })
    return (
      <SettingRow
        key={name}
        id={settingAnchor('permission', name)}
        name={<span className={amberWhileOn && on ? 'text-amber' : ''}>{label}</span>}
        hint={about}
        description={name === 'allowAll' && on && <span className="text-amber">{ALLOW_ALL_ON}</span>}
      >
        <Switch
          label={label}
          checked={on}
          disabled={!connected}
          onChange={(enabled) =>
            name === 'allowAll' ? void setAllowAll(enabled, `for every ${CHAT_NOUN.one} and worker`, apply) : apply(enabled)
          }
        />
      </SettingRow>
    )
  }
  const moreOn = MORE_SWITCHES.filter((name) => switchedOn(name, workFolder)).length
  return (
    <>
      <div id={ANCHORS.permissions} className="scroll-mt-12">
        {allowAll ? (
          <p className="text-sm text-muted">{FOLDED_SWITCHES}</p>
        ) : (
          <div className={GROUP}>{switchesShown(allowAll).map(row)}</div>
        )}
      </div>
      <section aria-label={ALLOW_ALL_GROUP} className="flex flex-col pt-24">
        <h3 className="pb-8 label-k text-muted">{ALLOW_ALL_GROUP}</h3>
        <div className={`${GROUP} ${allowAll ? 'border-l-3 border-l-amber' : ''}`}>{row('allowAll')}</div>
      </section>
      {!allowAll && (
        <Advanced page="permissions" note={moreOn > 0 ? `${moreOn} on` : undefined}>
          <div className={GROUP}>
            {MORE_SWITCHES.map(row)}
            <div id={ANCHORS.sshHosts} className="scroll-mt-12 rounded-sm border-t py-12 transition-[background-color,box-shadow]">
              <SshHostsEditor
                hosts={sshHostsOf(workFolder)}
                about={SSH_HOSTS_ABOUT}
                disabled={!connected}
                onChange={(hosts) => send({ type: 'permission.setSshHosts', hosts })}
              />
            </div>
          </div>
        </Advanced>
      )}
    </>
  )
}

// The largest file a message may carry; the Select's values are byte counts as text, '0' for no limit.
function AttachmentLimitRow({ workFolder, connected, send }: Pick<PageProps, 'workFolder' | 'connected' | 'send'>) {
  const bytes = attachmentLimitOf(workFolder) ?? 0
  // A size saved by hand in settings.json shows as a choice of its own.
  const choices = ATTACHMENT_LIMITS.includes(bytes) ? ATTACHMENT_LIMITS : [...ATTACHMENT_LIMITS.slice(0, -1), bytes, 0]
  const labelOf = (b: number) => (b === 0 ? 'No limit' : `${formatBytes(b)}${b === DEFAULT_ATTACHMENT_LIMIT ? ' (default)' : ''}`)
  return (
    <SettingRow id={ANCHORS.attachments} name="Largest attachment" hint={ATTACHMENT_LIMIT_HINT} more={ATTACHMENT_LIMIT_MORE}>
      <Select
        label="Largest attachment"
        value={String(bytes)}
        disabled={!connected}
        options={choices.map((b) => ({ value: String(b), label: labelOf(b) }))}
        onChange={(value) => send({ type: 'attachmentLimit.set', bytes: Number(value) })}
      />
    </SettingRow>
  )
}

// Open files with: the system's default app, an installed editor Kothar knows, or the user's own command.
function EditorRow({ workFolder, connected, send }: Pick<PageProps, 'workFolder' | 'connected' | 'send'>) {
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
      name="Open files with"
      hint={EDITOR_ABOUT}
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
        label="Open files with"
        value={choice}
        disabled={!connected}
        options={[
          { value: 'system', label: 'System default' },
          ...(workFolder.editors ?? []).map((e) => ({ value: e.id, label: e.name })),
          { value: 'custom', label: 'Custom command' },
        ]}
        onChange={(editor) => send({ type: 'editor.set', editor })}
      />
    </SettingRow>
  )
}

type WorkFolderDialogProps = {
  open: boolean
  workFolder: WorkFolder
  connected: boolean
  send: (m: ClientMessage) => void
  toasts: ToastItem[]
  pickFolder?: (title: string) => Promise<string | null>
  close?: () => void
}

export function WorkFolderDialog({ open, workFolder, connected, send, toasts, pickFolder, close }: WorkFolderDialogProps) {
  const [shown, setShown] = useState(false)
  const [path, setPath] = useState('')
  const [sentAfter, setSentAfter] = useState<number>()
  if (open !== shown) {
    setShown(open)
    setPath(workFolder.path || workFolder.defaultPath)
    setSentAfter(undefined)
  }
  // The core refuses a folder with an error toast, which the dialog would hide, so it shows here.
  const error = sentAfter === undefined ? undefined : toasts.findLast((t) => t.id > sentAfter && t.kind === 'error')?.message
  const focus = useReturnFocus()
  const choose = (chosen: string) => {
    setSentAfter(toasts.at(-1)?.id ?? 0)
    send({ type: 'workFolder.set', path: chosen })
  }
  const pick = async () => {
    const picked = await pickFolder?.(WORK_FOLDER_TITLE)
    if (!picked) return
    setPath(picked)
    choose(picked)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (connected && path.trim()) choose(path.trim())
  }
  return (
    <Dialog.Root open={open} onOpenChange={(open) => open || close?.()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay forceMount asChild>
              <m.div className="fixed inset-0 bg-backdrop" {...MOTION.fade} />
            </Dialog.Overlay>
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={focus.remember}
              onCloseAutoFocus={focus.restore}
            >
              <m.form
                className={`fixed inset-0 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(520px,calc(100vw-32px))] flex-col gap-12 scroll-inset overflow-y-auto rounded-xl border bg-panel pt-14 pb-16 text-text shadow-overlay ${DIALOG_PAD}`}
                {...MOTION.pop}
                onSubmit={submit}
              >
                <div className="flex flex-col gap-4">
                  <Dialog.Title className="display text-title leading-[1.2]">{WORK_FOLDER_TITLE}</Dialog.Title>
                  <p className="text-sm text-muted">{WORK_FOLDER_HINT}</p>
                </div>
                <label className="flex flex-col gap-4">
                  <span className="text-muted">Folder</span>
                  <span className="flex gap-6">
                    <input
                      className="flex-1 font-mono text-sm"
                      value={path}
                      placeholder={workFolder.defaultPath}
                      spellCheck={false}
                      onChange={(e) => setPath(e.target.value)}
                    />
                    {pickFolder && (
                      <Button type="button" disabled={!connected} onClick={() => void pick()}>
                        Choose…
                      </Button>
                    )}
                  </span>
                </label>
                {error && <ErrorText>{error}</ErrorText>}
                <div className="flex flex-wrap justify-end gap-8">
                  {close && (
                    <Dialog.Close asChild>
                      <Button type="button">Cancel</Button>
                    </Dialog.Close>
                  )}
                  <Button variant="primary" disabled={!connected || !path.trim()}>
                    Use this folder
                  </Button>
                </div>
              </m.form>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}
