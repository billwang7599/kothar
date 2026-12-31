// Settings → General (notifications, updates, Full Disk Access and the work folder; under More, what opens files
// (open-with.tsx), the terminal, where agents edit, the largest attachment and Debug mode), Settings → Permissions (the permission profiles, profiles.tsx, and whether spaces see each
// other), and the dialog that
// picks the work folder (also shown before the first space).
import { useState, type FormEvent } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import {
  ATTACHMENT_LIMITS,
  attachmentLimitOf,
  DEFAULT_ATTACHMENT_LIMIT,
  formatBytes,
  GIT_MODES,
  MAX_SPACE_HOPS,
  type ClientMessage,
  type GitMode,
  type WorkFolder,
} from '@kothar/core/shared'
import { Button, CHAT_NOUN, ErrorText, MOTION, Select, Switch, useReturnFocus, type ToastItem } from '../controls.tsx'
import { Advanced, Section, SettingRow } from './rows.tsx'
import { NotificationsSection } from './notifications.tsx'
import { UpdatesSection } from './updates.tsx'
import { FullDiskAccessSection } from './full-disk-access.tsx'
import { ANCHORS } from './search.ts'
import type { PageProps } from './types.ts'
import { ProfilesSection } from './profiles.tsx'
import { DIALOG_PAD } from './pad.ts'
import { OpenWithSection } from './open-with.tsx'
import { GIT_MODE_UI } from '../context-panel.tsx'
import { onPairedDevice } from '../paired-device.ts'

const WORK_FOLDER_TITLE = 'Choose a work folder'
const WORK_FOLDER_HINT = `Agents and subagents do all their work here, each ${CHAT_NOUN.one} in a folder of its own.`
const WORK_FOLDER_MORE = `They can write nowhere else unless you allow it, in Permissions or for a ${CHAT_NOUN.one}.`

const GIT_MODE_SETTING_HINT = 'Agents edit your git folder itself, or a branch you merge.'

const TERMINAL_ABOUT = 'What Open in Terminal opens.'
const TERMINAL_MORE = 'Automatic uses the app macOS opens shell scripts with, else Terminal.'

const ATTACHMENT_LIMIT_HINT = 'Files bigger than this are refused when you attach them.'
const ATTACHMENT_LIMIT_MORE =
  'The core refuses them too. Under it, files over 20 MB (or 75 MB together) still get a warning by the message box.'

const DEBUG_MODE_HINT = 'Show background errors that fix themselves.'
const DEBUG_MODE_MORE =
  'Such as Memory retrying a summary. Off, Kothar retries them quietly and writes them to its log. Errors you need to act on, like a sign-in or a usage limit, always show.'

export const PERMISSIONS_INTRO = `What agents may do without asking. A ${CHAT_NOUN.one} picks its profile from the shield in its message box.`

// Settings → General. On a paired device, without what's the computer's own: its work folder, terminal and apps
// (ON_COMPUTER in search-index.ts leaves the same out of search).
export function GeneralPage({ workFolder, chooseWorkFolder, connected, send }: PageProps) {
  const away = onPairedDevice()
  return (
    <>
      <NotificationsSection />
      <UpdatesSection />
      <FullDiskAccessSection />
      {!away && (
        <Section title="Files">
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
        </Section>
      )}
      <Advanced page="general">
        {!away && <OpenWithSection workFolder={workFolder} connected={connected} send={send} />}
        <Section title={away ? undefined : 'Other'}>
          {!away && workFolder.terminals && (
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
          <SettingRow id={ANCHORS.gitMode} name="Where agents edit" hint={GIT_MODE_SETTING_HINT}>
            <Select
              label="Where agents edit"
              value={workFolder.gitMode ?? 'worktree'}
              disabled={!connected}
              options={GIT_MODES.map((value) => ({ value, label: GIT_MODE_UI[value].label }))}
              onChange={(mode) => send({ type: 'gitMode.set', mode: mode as GitMode })}
            />
          </SettingRow>
          <AttachmentLimitRow workFolder={workFolder} connected={connected} send={send} />
          <SettingRow id={ANCHORS.debugMode} name="Debug mode" hint={DEBUG_MODE_HINT} more={DEBUG_MODE_MORE}>
            <Switch
              label="Debug mode"
              checked={workFolder.debugMode === true}
              disabled={!connected}
              onChange={(on) => send({ type: 'debugMode.set', on })}
            />
          </SettingRow>
        </Section>
      </Advanced>
    </>
  )
}

// Settings → Permissions: the profile new spaces start on, and what each one allows (profiles.tsx).
/** What the switch lets agents do; what Off means and the limits go under ⓘ, so the line never reads as its state. */
export const SPACES_SEE_HINT = 'A space’s agent can read and search your other spaces, and ask them things.'
const SPACES_SEE_MORE =
  'The other space shows the message as from this one, never as yours, and its reply comes back on its own. A space ' +
  `never stops another space or reaches its subagents, and a chain stops after ${MAX_SPACE_HOPS} messages. Off: each ` +
  'space reaches only its own subagents.'

export function PermissionsPage({ workFolder, connected, send }: PageProps) {
  return (
    <>
      <ProfilesSection workFolder={workFolder} connected={connected} send={send}>
        <Section id={ANCHORS.spaces} title="Spaces">
          <SettingRow id={ANCHORS.spacesSeeEachOther} name="Spaces can see each other" hint={SPACES_SEE_HINT} more={SPACES_SEE_MORE}>
            <Switch
              label="Spaces can see each other"
              checked={workFolder.spacesApart !== true}
              disabled={!connected}
              onChange={(on) => send({ type: 'spacesSeeEachOther.set', on })}
            />
          </SettingRow>
        </Section>
      </ProfilesSection>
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
                className={`fixed inset-0 m-auto flex h-fit max-h-[calc(100vh-32px)] w-[min(520px,calc(100vw-32px))] flex-col gap-12 scroll-inset overflow-y-auto rounded-xl border bg-elevated pt-14 pb-16 text-text shadow-overlay ${DIALOG_PAD}`}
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
