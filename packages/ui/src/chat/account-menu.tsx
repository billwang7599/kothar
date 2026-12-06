// The chat header's account picker: a small icon that opens a menu of the engine's accounts, styled like the
// permission menu. The header no longer spells out the email; the menu shows each account's name and who it's signed
// in as. With one account there's nothing to switch to, so the icon hides (Settings → Accounts still shows it).
import { DropdownMenu } from 'radix-ui'
import { CircleUserRound } from 'lucide-react'
import type { Account, ClientMessage, EngineAccounts } from '@kothar/core/shared'
import { Button, Hint } from '../controls.tsx'
import { listedAccounts } from '../accounts.ts'

const ITEM =
  'flex min-h-26 cursor-default items-start gap-8 rounded-sm py-4 pr-12 pl-8 text-sm outline-none data-disabled:text-faint data-highlighted:bg-raised'

/** An account as two lines: its name, then who it's signed in as (or why it can't be used). */
export function accountLines(account: Account): { name: string; detail?: string } {
  if (account.id === 'default') {
    return account.signedIn && account.label
      ? { name: account.label, detail: 'The engine’s own login' }
      : { name: 'Not signed in', detail: 'The engine’s own login' }
  }
  if (account.signedIn === false) return { name: account.name, detail: account.kind === 'apiKey' ? 'Key file missing' : 'Signed out' }
  return { name: account.name, detail: account.label }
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
    <DropdownMenu.Root modal={false}>
      <Hint text="Account">
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <Button variant="ghost" size="icon" className="grid shrink-0 place-items-center" aria-label={`Account: ${activeName}`} data-account-menu>
            <CircleUserRound aria-hidden size={16} strokeWidth={1.75} />
          </Button>
        </DropdownMenu.Trigger>
      </Hint>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          side="bottom"
          sideOffset={4}
          collisionPadding={8}
          className="z-40 flex max-h-[min(520px,calc(100vh-120px))] max-w-[min(320px,calc(100vw-16px))] min-w-220 flex-col overflow-y-auto rounded-lg border bg-panel p-4 text-text shadow-floating outline-none"
        >
          <DropdownMenu.Label className="flex h-22 items-center px-8 text-xs text-faint">Account</DropdownMenu.Label>
          {listed.accounts.map((a) => {
            const { name, detail } = accountLines(a)
            return (
              <DropdownMenu.Item
                key={a.id}
                className={ITEM}
                data-account={a.id}
                onSelect={() => a.id !== listed.active && send({ type: 'account.use', engine: accounts.engine, accountId: a.id })}
              >
                <span className="w-12 shrink-0 pt-2 text-accent">{a.id === listed.active ? '✓' : ''}</span>
                <span className="flex min-w-0 flex-col">
                  {/* The name wraps between words; the email or status under it gives way first. */}
                  <span className="wrap-break-word">{name}</span>
                  {detail && <span className="truncate text-xs text-muted">{detail}</span>}
                </span>
              </DropdownMenu.Item>
            )
          })}
          <DropdownMenu.Separator className="my-4 h-px bg-border" />
          <DropdownMenu.Item className={ITEM} data-account="manage" onSelect={manage}>
            <span className="w-12 shrink-0" />
            Manage accounts…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
