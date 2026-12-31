// How an engine's saved accounts are named and listed in Settings, the chat header's account menu and Usage. Accounts
// have no names of their own: each is called by the email it's signed in as, or the end of its API key.
import { accountName, type Account, type EngineAccounts } from '@kothar/core/shared'

export { accountName }

/**
 * The grey line under an account's name: its plan and where it came from ("Claude Max · signed in on this computer"), or why
 * it can't be used now. provider: the provider's name, on engines that sign in to many.
 */
export function accountDetail(account: Account, provider?: string): string {
  if (account.note) return account.note
  if (account.expired) return 'Sign-in expired'
  if (account.signedIn === false) {
    if (account.kind === 'apiKey') return 'Key file missing'
    return account.id === 'default' ? 'Not signed in' : 'Signed out'
  }
  const from = account.id === 'default' ? 'signed in on this computer' : 'added in Kothar'
  const what = account.plan ?? provider
  return what ? `${what} · ${from}` : `${from[0]!.toUpperCase()}${from.slice(1)}`
}

export function listedAccounts({ active, accounts }: EngineAccounts) {
  const own = accounts.find((a) => a.id === 'default')
  // A label names the person signed in, except on engines with providers, where it names the provider.
  const sameLogin = (a: Account) =>
    a !== own && a.kind === 'login' && !a.provider && a.signedIn && a.label === own?.label
  const twin = own?.signedIn && own.label && accounts.find(sameLogin)
  if (!own || !twin) return { active, accounts }
  return { active: active === own.id ? twin.id : active, accounts: accounts.filter((a) => a !== own) }
}
