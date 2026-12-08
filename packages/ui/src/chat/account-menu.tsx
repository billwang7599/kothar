// The chat header's account picker: a small icon that opens a menu of the engine's accounts, styled like the
// permission menu. The header no longer spells out the email; the menu shows each account as Settings does, its email
// over what it is. With one account there's nothing to switch to, so the icon hides (Settings → Accounts still shows it).
import { CircleUserRound } from 'lucide-react'
import type { Account, ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button } from '../controls.tsx'
import { Menu } from '../menu.tsx'
import { accountDetail, accountName, listedAccounts } from '../accounts.ts'

/** An account as two lines: its email (or the end of its key), then what it is or why it can't be used. */
export function accountLines(account: Account): { name: string; detail?: string } {
  return { name: accountName(account), detail: accountDetail(account) }
}

type Props = {
  accounts: EngineAccounts
  /** Greyed out while the chat can't send a message. */
  disabled: boolean
  send: (m: ClientMessage) => void
  manage: () => void
}

export function AccountMenu({ accounts, disabled, send, manage }: Props) {
  const listed = listedAccounts(accounts)
  if (listed.accounts.length < 2) return null
  const active = listed.accounts.find((a) => a.id === listed.active)
  const activeName = active ? accountLines(active).name : 'none'
  return (
    <Menu
      hint="Account"
      disabled={disabled}
      align="end"
      wide
      items={[
        { type: 'heading', label: 'Account' },
        ...listed.accounts.map((a) => {
          const { name, detail } = accountLines(a)
          return {
            label: name,
            checked: a.id === listed.active,
            ...(detail && { detail }),
            data: { 'data-account': a.id },
            run: () => a.id !== listed.active && send({ type: 'account.use', engine: accounts.engine, accountId: a.id }),
          }
        }),
        { type: 'separator' },
        { label: 'Manage accounts…', data: { 'data-account': 'manage' }, run: manage },
      ]}
    >
      <Button variant="ghost" size="icon" className="grid shrink-0 place-items-center" aria-label={`Account: ${activeName}`} data-account-menu>
        <CircleUserRound aria-hidden size={16} strokeWidth={1.75} />
      </Button>
    </Menu>
  )
}
