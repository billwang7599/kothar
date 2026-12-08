import type { ReactNode } from 'react'
import type { Account, EngineInfo } from '@kothar/core/shared'
import { Button } from './controls.tsx'
import { accountName } from './accounts.ts'
import { ENGINE_STATUS } from './engine-state.tsx'
import { engineName } from './state.ts'

const BANNER_TONES = { warning: 'bg-warning-bg text-amber', error: 'bg-error-bg text-red' }

type BannerProps = {
  tone: keyof typeof BANNER_TONES
  children: ReactNode
  action?: ReactNode
  // Work is stopped until it changes, so screen readers hear it at once (an alert) rather than when idle (a status).
  urgent?: boolean
}

/** A line across the top of the chat column, for something about the whole app. */
export function Banner({ tone, children, action, urgent }: BannerProps) {
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      className={`flex min-h-32 items-center gap-8 border-b py-4 pr-12 pl-16 text-sm before:size-7 before:shrink-0 before:rounded-full before:bg-current ${BANNER_TONES[tone]}`}
    >
      <span className="flex-1 text-text">{children}</span>
      {action && <span className="shrink-0 text-text">{action}</span>}
    </div>
  )
}

/** The open chat's engine can't run: not installed, or not signed in (as its active account). */
export function EngineBanner({ engine, account, openEngines }: { engine: EngineInfo; account?: Account; openEngines: () => void }) {
  const named = engine.installed && account && account.id !== 'default' ? ` as ${accountName(account)}` : ''
  return (
    <Banner
      tone="warning"
      action={
        <Button size="small" onClick={openEngines}>
          Open Engines
        </Button>
      }
    >
      {engineName(engine)} · {ENGINE_STATUS[engine.installed ? 'signedOut' : 'missing'].text}
      {named}.{engine.detail && ` ${engine.detail}`}
    </Banner>
  )
}
