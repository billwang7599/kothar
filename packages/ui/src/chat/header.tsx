// The bar across the top of a chat: the panel toggles, its name and its folders button (space-folders.tsx), a sandbox warning, what its engines used
// and the account's usage-limit ring (usage-meter.tsx), the account menu (account-menu.tsx), and extensions' header buttons (header-panels.tsx). The Inbox is the left sidebar's first row.
import { allowsAll, editsAnywhere, type AccountLimits, type ClientMessage, type ContextItem, type EngineAccounts, type PanelTab, type WorkFolder } from '@kothar/core/shared'
import { memo } from 'react'
import { Hint, PanelToggle } from '../controls.tsx'
import { useNow } from '../inbox.ts'
import type { SettingsPage } from '../settings.tsx'
import { type ChatView, type State } from '../state.ts'
import { openPermissionMenu } from '../panel-tab.ts'
import { AccountMenu } from './account-menu.tsx'
import { finishRename, useRenaming } from './chat-actions.tsx'
import { NameField } from '../name-field.tsx'
import { formatBinding, useBindings } from '../shortcuts.ts'
import { HEADER_GIVES_WAY } from './header-gives-way.ts'
import { usePhone } from '../layout.ts'
import { HeaderPanelButton } from './header-panels.tsx'
import { SpaceFolders } from './space-folders.tsx'
import type { Pickers } from '../context-parts.tsx'
import { UsageTotal, type usageFor } from '../usage.tsx'
import { activeAccount } from '../usage-limits.ts'
import { UsageMeter } from './usage-meter.tsx'

const WARNING_CHIP =
  'inline-flex min-h-24 shrink-0 items-center rounded-full bg-warning-bg px-8 text-xs text-amber transition-shadow'
export const EDITS_ANYWHERE_HINT =
  'This chat runs without the work folder’s sandbox: its agents may edit files anywhere, asking you first. Click to ' +
  'change it from the shield in the chat’s message box.'
export const EDITS_ANYWHERE_ALL_HINT =
  'Every chat runs without the work folder’s sandbox: agents may edit files anywhere, asking you first. Click to ' +
  'change it from the shield in the chat’s message box, or for every chat in Settings → Permissions.'
export const ALLOW_ALL_HINT =
  'Allow all is on: this chat runs without the sandbox, and every request is approved without asking, logins and ' +
  'keys included. Click to change it from the shield in the chat’s message box, or for every chat in Settings → ' +
  'Permissions.'
// Short, as every tooltip is: the cause, then where to change it.
export const NOT_SANDBOXED_HINT =
  'Kothar can’t sandbox engines here yet, so agents can write anywhere. Change it from the shield in the chat’s message box.'

type ChatHeaderProps = {
  chat: ChatView
  // The chat and the chats above it, up to its space.
  line: ChatView[]
  folder?: string
  // Every chat, and this one's context items, for its folders panel (space-folders.tsx).
  chats?: ChatView[]
  items?: ContextItem[]
  readOnly?: boolean
  terminalErrors?: State['terminalErrors']
  pickers?: Pickers
  workFolder: WorkFolder
  accounts?: EngineAccounts
  // The account picker shows only while the chat's model can run.
  engineOff: boolean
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
  // The message box's shield is on screen: it says Allow all itself (amber-filled), so the header doesn't say it again.
  // Without the box (a subagent's view, an engine that's off), the header's chip is the only place it shows.
  shieldShown?: boolean
}

/**
 * The cost and the usage-limit ring, once an engine has said where the chat's account stands. Only then does the clock
 * run: read every half minute, so a limit whose reset time passes stops showing as close or reached.
 */
function AccountUsage(props: { usage?: ReturnType<typeof usageFor>; accounts?: EngineAccounts; limits: AccountLimits; open: () => void }) {
  const now = new Date(useNow())
  return (
    <>
      <UsageTotal usage={props.usage} limits={props.limits} now={now} />
      <UsageMeter accounts={props.accounts} open={props.open} now={now} />
    </>
  )
}

// Memoized: the chat it gets stays the same object while a reply streams (quiet.ts).
export const ChatHeader = memo(function ChatHeader(props: ChatHeaderProps) {
  const { chat, line, folder, workFolder, accounts, engineOff, send, openSettings } = props
  const { sidebarOpen, toggleSidebar, contextOpen, toggleContext } = props
  // The usage limits are the account's, so only the chat's own engine's accounts count.
  const ownAccounts = accounts?.engine === chat.engine ? accounts : undefined
  const limits = activeAccount(ownAccounts?.accounts, ownAccounts?.active)?.limits
  const renaming = useRenaming(chat.id)
  // A phone shows the list and the chat one at a time, so the left toggle goes back to the list (DESIGN.md → Touch).
  const phone = usePhone()
  // ⌘K's keys, in the name's tooltip only (never as text in the header).
  const actionKeys = formatBinding(useBindings().actions ?? null)
  return (
    // Sized by its own width (a container), not the window's: with both sidebars open the chat column is narrow in a wide
    // window. As it narrows, the secondary items give way in turn (HEADER_GIVES_WAY), so the name keeps its minimum width
    // and nothing is pushed past the column's edge, over the right sidebar. Clipped as a last resort only.
    <header className="@container/header flex h-44 min-w-0 shrink-0 items-center gap-6 overflow-hidden border-b px-12" data-chat-header data-hairline="bottom">
      <PanelToggle side="left" label="Left sidebar" noun="left sidebar" open={sidebarOpen} toggle={toggleSidebar} action="toggleSidebar" back={phone ? 'Spaces' : undefined} />
      <div className="flex min-w-64 flex-1 items-center gap-10 pl-2 whitespace-nowrap">
        {renaming ? (
          // ⌘K's Rename (chat-actions.tsx): the name turns into its field where it stood.
          <NameField label={`Rename ${chat.name}`} initial={chat.name} className="max-w-[min(32ch,100%)] font-semibold" done={(name) => finishRename(chat.id, send, name)} cancel={() => finishRename(chat.id, send)} />
        ) : (
        <Hint
          text={
            <span className="flex flex-col gap-2" data-header-hint>
              <span className="font-semibold break-words">{chat.name}</span>
              {!chat.extension && <span className="font-mono break-all opacity-80">{folder ?? 'Not tied to a folder'}</span>}
              {actionKeys && <span className="opacity-80">{actionKeys} Actions</span>}
            </span>
          }
          side="bottom"
          align="start"
        >
          {/* As wide as the name itself, so the folders button sits right after it. It never shrinks for the items
              beside it: the folders button's words give way first, at any width. Past the row less the folder icon it
              wraps between words onto a second line, and only then is cut (HEADER_GIVES_WAY). */}
          <span
            className={`shrink-0 font-semibold ${chat.extension ? 'max-w-full' : HEADER_GIVES_WAY.name} ${HEADER_GIVES_WAY.nameWraps}`}
            data-chat-name
          >
            {chat.name}
          </span>
        </Hint>
        )}
        {!chat.extension && (
          // Clipped inside (its padding leaves room for the focus ring), so its icon and +N count never spill onto the
          // chips after it while it narrows.
          <span className={`-m-4 flex min-w-0 self-center overflow-hidden p-4 ${HEADER_GIVES_WAY.folders}`} data-header-folders>
            <SpaceFolders
              chat={chat}
              chats={props.chats ?? line}
              items={props.items}
              readOnly={props.readOnly ?? !!chat.archived}
              connected={!!props.connected}
              send={send}
              terminalErrors={props.terminalErrors}
              pickers={props.pickers}
              narrows
            />
          </span>
        )}
      </div>
      {allowsAll(...line, workFolder) ? (
        !props.shieldShown && <Hint text={ALLOW_ALL_HINT}>
          <button className={WARNING_CHIP} data-warning-chip aria-label="Allow all is on: change permissions" onClick={openPermissionMenu}>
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
            data-warning-chip
            aria-label={`${workFolder.canSandbox ? 'Edits anywhere' : 'Not sandboxed'}: change permissions`}
            onClick={openPermissionMenu}
          >
            {workFolder.canSandbox ? 'Edits anywhere' : 'Not sandboxed'}
          </button>
        </Hint>
      )}
      {limits ? (
        <AccountUsage usage={props.usage} accounts={ownAccounts} limits={limits} open={() => openSettings('usage')} />
      ) : (
        <UsageTotal usage={props.usage} />
      )}
      {accounts && !engineOff && (
        <AccountMenu accounts={accounts} connected={!!props.connected} send={send} manage={() => openSettings('accounts')} />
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
})
