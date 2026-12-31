// Settings → General → Notifications. They live in this window, not the garage.
import { useState } from 'react'
import { CHAT_NOUN, Switch } from '../controls.tsx'
import {
  askNotificationLeave,
  notificationsAllowed,
  setNotificationPref,
  useNotificationPrefs,
  type NotifyKind,
} from '../notifications.ts'
import { Section, SettingRow } from './rows.tsx'
import { ANCHORS, settingAnchor } from './search.ts'

const NOTIFY_KINDS: { kind: NotifyKind; name: string; hint: string }[] = [
  { kind: 'needsYou', name: 'Needs you', hint: 'A permission request, a question, or an extension waiting on you' },
  { kind: 'finished', name: 'Finished', hint: `A ${CHAT_NOUN.one} finished a turn. Subagents report to their ${CHAT_NOUN.one} instead.` },
  { kind: 'errors', name: 'Errors', hint: 'A turn ended with an error, a subagent\'s too' },
]

const NOTIFY_HINT = `Only while you aren't looking at that ${CHAT_NOUN.one}.`
const NOTIFY_MORE = `With Kothar in front, only what needs you or failed in another ${CHAT_NOUN.one} shows. Several at once show as one; clicking it opens the ${CHAT_NOUN.one}.`

export function NotificationsSection() {
  const prefs = useNotificationPrefs()
  // In a browser tab (development), the browser asks before a page may notify.
  const [allowed, setAllowed] = useState(notificationsAllowed)
  const allow = async () => setAllowed((await askNotificationLeave()) === 'granted')
  return (
    <Section id={ANCHORS.notifications} title="Notifications" hint={NOTIFY_HINT} more={NOTIFY_MORE}>
      <SettingRow
        id={settingAnchor('notifications')}
        name="Show notifications"
        // On but blocked by the browser (a browser tab, in development): a quiet status line under the name says so,
        // rather than a button beside a switch that already reads on. It's the row's description, so the switch stays
        // centred beside both lines, as on every other row.
        description={
          prefs.enabled && !allowed && (
            <span data-notify-blocked>
              Your browser blocks them.{' '}
              <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => void allow()}>
                Allow…
              </button>
            </span>
          )
        }
      >
        <Switch label="Show notifications" checked={prefs.enabled} onChange={(on) => setNotificationPref('enabled', on)} />
      </SettingRow>
      {/* Which kinds counts only while they're on, so they show only then; what was picked is kept. */}
      {prefs.enabled && NOTIFY_KINDS.map(({ kind, name, hint }) => (
        <SettingRow key={kind} id={settingAnchor('notify', kind)} name={name} hint={hint}>
          <Switch
            label={`Notify: ${name}`}
            checked={prefs[kind]}
            onChange={(on) => setNotificationPref(kind, on)}
          />
        </SettingRow>
      ))}
    </Section>
  )
}
