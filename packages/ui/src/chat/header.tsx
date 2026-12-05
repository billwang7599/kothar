// The bar across the top of a chat: the panel toggles, its name and folder, a sandbox warning, what its engines used
// and the account picker.
import { allowsAll, editsAnywhere, type ClientMessage, type EngineAccounts, type WorkFolder } from '@kothar/core/shared'
import { Hint, PanelToggle, Select } from '../controls.tsx'
import { usePathsShown } from '../paths.ts'
import { InboxCountBadge } from '../inbox-badge.tsx'
import { sidebarToggleLabel, useWaiting } from '../inbox.ts'
import type { SettingsPage } from '../settings.tsx'
import { type ChatView, type State } from '../state.ts'
import { openPermissionMenu } from '../panel-tab.ts'
import { AccountMenu } from './account-menu.tsx'
import { HeaderPanelButton } from './header-panels.tsx'
import { SpaceFolders } from './space-folders.tsx'
import type { Pickers } from '../context-panel.tsx'
import { UsageTotal, type usageFor } from '../usage.tsx'

const MANAGE_ACCOUNTS = '__manage'
const WARNING_CHIP =
  'inline-flex min-h-24 shrink-0 items-center rounded-full bg-warning-bg px-8 text-xs text-amber hover:brightness-95'
export const EDITS_ANYWHERE_HINT =
  'This chat runs without the work folder’s sandbox: its agents may edit files anywhere, asking you first. Click to ' +
  'change it under Permissions in the chat’s General tab.'
export const EDITS_ANYWHERE_ALL_HINT =
  'Every chat runs without the work folder’s sandbox: agents may edit files anywhere, asking you first. Click to ' +
  'change it under Permissions in the chat’s General tab, or for every chat in Settings → Permissions.'
export const ALLOW_ALL_HINT =
  'Allow all is on: this chat runs without the sandbox, and every request is approved without asking, logins and ' +
  'keys included. Click to change it under Permissions in the chat’s General tab, or for every chat in Settings → ' +
  'Permissions.'
export const NOT_SANDBOXED_HINT =
  'Kothar can’t sandbox engines on this system yet, so a chat runs only with Allow edits outside the work folder, asking ' +
  'first, on, and its agents can write anywhere. Click to see it under Permissions in the chat’s General tab.'

type ChatHeaderProps = {
  chat: ChatView
  // The chat and the chats above it, up to its space.
  line: ChatView[]
  folder?: string
  workFolder: WorkFolder
  accounts?: EngineAccounts
  // The account picker shows only while the chat's model can run, and works only while a message could be sent.
  engineOff: boolean
  canSend: boolean
  send: (m: ClientMessage) => void
  openSettings: (page?: SettingsPage) => void
  sidebarOpen: boolean
  toggleSidebar: () => void
  contextOpen: boolean
  toggleContext: () => void
  // What its engines reported (usage.tsx usageFor): a space's with its workers'.
  usage?: ReturnType<typeof usageFor>
  // Extensions' header buttons for this chat (placement 'header'), with what their popovers draw.
  headerPanels?: PanelTab[]
  panelViews?: State['panelViews']
  connected?: boolean
}

export function ChatHeader(props: ChatHeaderProps) {
  const { chat, line, folder, workFolder, accounts, engineOff, canSend, send, openSettings } = props
  const { sidebarOpen, toggleSidebar, contextOpen, toggleContext } = props
  const paths = usePathsShown()
  const waiting = useWaiting()
  const listed = accounts && listedAccounts(accounts)
  const openPermission = (name: 'allowAll' | 'editAnywhere') => {
    showPanelTab('general')
    showPermission(name)
  }
  return (
    <header className="flex h-44 shrink-0 items-center gap-6 border-b px-12">
      <span className="relative flex shrink-0">
        <PanelToggle
          side="left"
          label={sidebarToggleLabel('Left sidebar', sidebarOpen, waiting)}
          noun="left sidebar"
          open={sidebarOpen}
          toggle={toggleSidebar}
          action="toggleSidebar"
        />
        {!sidebarOpen && <InboxCountBadge waiting={waiting} />}
      </span>
      <div className="flex min-w-64 flex-1 items-baseline gap-10 pl-2 whitespace-nowrap">
        <Hint
          text={
            <span className="flex flex-col gap-2" data-header-hint>
              <span className="font-semibold break-words">{chat.name}</span>
              {!chat.extension && <span className="font-mono break-all opacity-80">{folder ?? 'Not tied to a folder'}</span>}
            </span>
          }
          side="bottom"
          align="start"
        >
          <span className="max-w-[50%] shrink-0 truncate font-semibold max-[900px]:max-w-full">{chat.name}</span>
        </Hint>
        {!chat.extension && paths.header && (
          <span className="min-w-0 truncate font-mono text-sm leading-[normal] text-faint max-[900px]:hidden">
            {folder ?? 'Not tied to a folder'}
          </span>
        )}
      </div>
      {allowsAll(...line, workFolder) ? (
        <Hint text={ALLOW_ALL_HINT}>
          <button className={WARNING_CHIP} aria-label="Allow all is on: show the setting" onClick={() => openPermission('allowAll')}>
            Allow all
          </button>
        </Hint>
      ) : (editsAnywhere(...line, workFolder) || !workFolder.canSandbox) && (
        <Hint
          text={
            !workFolder.canSandbox
              ? NOT_SANDBOXED_HINT
              : line.every((c) => c.editAnywhere === undefined)
                ? EDITS_ANYWHERE_ALL_HINT
                : EDITS_ANYWHERE_HINT
          }
        >
          <button
            className={WARNING_CHIP}
            aria-label={`${workFolder.canSandbox ? 'Edits anywhere' : 'Not sandboxed'}: show the setting`}
            onClick={() => openPermission('editAnywhere')}
          >
            {workFolder.canSandbox ? 'Edits anywhere' : 'Not sandboxed'}
          </button>
        </Hint>
      )}
      <UsageTotal usage={props.usage} />
      {accounts && listed && !engineOff && (
        <Select
          variant="chip"
          label="Account"
          value={listed.active}
          disabled={!canSend}
          options={[
            ...listed.accounts.map((a) => ({ value: a.id, label: accountLabel(a) })),
            { value: MANAGE_ACCOUNTS, label: 'Manage accounts…' },
          ]}
          onChange={(accountId) =>
            accountId === MANAGE_ACCOUNTS
              ? openSettings('accounts')
              : send({ type: 'account.use', engine: accounts.engine, accountId })
          }
        />
      )}
      {props.headerPanels?.map((panel) => (
        <HeaderPanelButton
          key={`${panel.extension}:${panel.id}`}
          chatId={chat.id}
          panel={panel}
          panelViews={props.panelViews}
          connected={!!props.connected}
          send={send}
        />
      ))}
      <InboxButton />
      <PanelToggle
        side="right"
        label="Right sidebar"
        noun="right sidebar"
        open={contextOpen}
        toggle={toggleContext}
        action="toggleContextPanel"
      />
    </header>
  )
}
