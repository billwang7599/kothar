// Settings → Paired devices: one switch that lets the user's phone or tablet open Kothar from this computer over their
// own Tailscale network (core phone-access.ts), the code to pair it with, and the devices that can open it. Off until
// turned on; nothing is shared or sent before. Off again takes down only Kothar's own entry in Tailscale and shuts
// every phone out at once; signing one out cuts it off for good. A device's name changes in place.
//
// Only this computer's own window may turn it on or make codes. A window showing a server, or a phone, says where to
// do it instead.
import { useRef, useState, useSyncExternalStore } from 'react'
import { agoSentence, type DeviceInfo } from '@kothar/core/shared'
import { Button, confirm, CopyButton, ErrorText, Hint, Switch } from '../controls.tsx'
import { MoreMenu } from '../menu.tsx'
import { NameField, renameKeys } from '../name-field.tsx'
import { onServer } from '../connection.ts'
import { onPairedDevice } from '../paired-device.ts'
import { lateView } from '../late.ts'
import { Section, SettingRow } from './rows.tsx'
import { Steady } from '../steady.tsx'
import { ANCHORS, settingAnchor } from './search.ts'
import { newCode, pairLink, read, renameDevice, signOutDevice, subscribe, turn, type PhoneState } from './phone-store.ts'

// Late code, with Try again in its place if it doesn't load (late.ts).
const QrCode = lateView(() => import('./phone-qr.tsx').then((m) => m.default), { fallback: () => <div style={{ width: 176, height: 176 }} /> })
// Only a phone loads it: the way to its Home Screen, after it chose the browser.
const AddLater = lateView(() => import('./add-later.tsx').then((m) => m.default), { fallback: () => null })

export const PHONE_PAGE_INTRO = 'Devices that can open Kothar on this computer, such as your phone or tablet, over your own Tailscale network.'
// The switch's own words: "Paired devices" off would sound as if they were signed out. The phone's first screen and the
// core's messages name it too (phone/start.tsx, core phone-access.ts).
const SWITCH = 'Let paired devices open Kothar'
const SERVER_STEPS = 'On a server, run kothar server expose --tailscale there, then kothar server pair for a code.'

export function PhonePage() {
  // Only the computer itself turns it on (a device's token can't open the door wider), so elsewhere nothing is asked.
  if (onServer() || onPairedDevice()) {
    return (
      <Section id={ANCHORS.phone}>
        <SettingRow name="Change this on the computer" description={onPairedDevice() ? 'Open Settings → Paired devices on the computer this device is paired with.' : SERVER_STEPS} />
        {onPairedDevice() && (
          <AddLater />
        )}
      </Section>
    )
  }
  return <ThisComputer />
}

function ThisComputer() {
  const state = useSyncExternalStore(subscribe, read)
  const on = state.busy ? state.busy === 'on' : state.on === true
  return (
    <>
      <Section id={ANCHORS.phone}>
        <SettingRow
          id={settingAnchor('phone')}
          name={SWITCH}
          description={
            <Steady status room={state.busy || state.on === undefined ? NEEDS : undefined}>
              {state.busy === 'on' ? 'Turning on…' : state.busy === 'off' ? 'Turning off…' : statusLine(state)}
            </Steady>
          }
          below={<Problems state={state} />}
        >
          <Switch label={SWITCH} checked={on} disabled={!!state.busy || state.on === undefined} onChange={turn} />
        </SettingRow>
        {state.on && !state.busy && state.url && (
          <SettingRow id={settingAnchor('phone', 'pair')} name="Pair a phone or tablet" below={<Pairing state={state} url={state.url} />} />
        )}
      </Section>
      {!!state.devices?.length && <Devices devices={state.devices} notRenamed={state.notRenamed} />}
    </>
  )
}

const NEEDS = 'Needs Tailscale on this computer and the device, signed in to the same account.'

function statusLine(state: PhoneState) {
  if (state.on === undefined) return 'Checking…'
  if (!state.on) return NEEDS
  return state.url ? `On at ${state.url.replace(/^https:\/\/|\/$/g, '')}` : 'On'
}

function Problems({ state }: { state: PhoneState }) {
  const { problem, warnings, error } = state
  if (!problem && !warnings?.length && !error) return null
  return (
    <div className="flex flex-col gap-6" data-phone-problem={problem?.kind}>
      {problem && (
        <ErrorText>
          {/* Kothar's own sentence; a link it carries shows once, as a link. */}
          {problem.link ? problem.message.replace(`: ${problem.link}`, '.').replace(problem.link, '') : problem.message}
        </ErrorText>
      )}
      {problem?.link && (
        <a href={problem.link} target="_blank" rel="noreferrer" className="w-fit text-sm text-accent underline-offset-2 hover:underline">
          {problem.kind === 'https-off' ? 'Turn on HTTPS in Tailscale' : problem.kind === 'signed-out' ? 'Sign in to Tailscale' : 'Open Tailscale'}
        </a>
      )}
      {problem?.command && (
        <div className="flex items-center gap-6">
          <code className="min-w-0 rounded bg-wash px-6 py-2 font-mono text-sm wrap-break-word">{problem.command}</code>
          <CopyButton text={problem.command} label="Copy command" />
        </div>
      )}
      {problem?.kind === 'not-installed' && (
        <a href="https://tailscale.com/download" target="_blank" rel="noreferrer" className="w-fit text-sm text-accent underline-offset-2 hover:underline">
          Get Tailscale
        </a>
      )}
      {warnings?.map((warning) => (
        <p key={warning} className="text-sm text-amber">
          {warning}
        </p>
      ))}
      {error && <ErrorText>{error}</ErrorText>}
    </div>
  )
}

function Pairing({ state, url }: { state: PhoneState; url: string }) {
  const code = state.code && !state.expired ? state.code : undefined
  return (
    <div className="flex flex-col gap-12 pt-4" data-phone-pairing>
      {code ? (
        <QrCode text={pairLink(url, code.code)} label="QR code to pair a phone" />
      ) : null}
      <div className="flex flex-col gap-8">
        <ol className="flex list-decimal flex-col gap-4 pl-16 text-sm text-muted">
          <li>On your phone, turn on Tailscale with the same account.</li>
          <li>Scan the code with its camera, or open {url.replace(/\/$/, '')}.</li>
          <li>On iPhone or iPad, add it to your Home Screen, open it there, then enter the code.</li>
        </ol>
        {code ? (
          <div className="flex flex-col gap-2">
            <span className="font-mono text-lead" data-phone-code>
              {code.code}
            </span>
            <span className="text-sm text-faint">Works once, for 10 minutes.</span>
          </div>
        ) : (
          state.expired && <p className="text-sm text-muted">That code ran out.</p>
        )}
        <Button size="small" className="w-fit" onClick={newCode}>
          {code ? 'New code' : 'Show a code'}
        </Button>
      </div>
    </div>
  )
}

function Devices({ devices, notRenamed }: { devices: DeviceInfo[]; notRenamed: PhoneState['notRenamed'] }) {
  const [renaming, setRenaming] = useState<string>()
  // The device whose name takes focus back as it's drawn again after its field closed (a ref, so no effect).
  const refocus = useRef<string>(undefined)
  // Enter and Esc close the field while it still has focus; a click away has already moved it.
  const close = (id: string) => {
    if (document.activeElement?.hasAttribute('data-name-field')) refocus.current = id
    setRenaming(undefined)
  }
  const out = async (device: DeviceInfo) => {
    const ok = await confirm({
      text: `Sign out ${device.name}?`,
      body: 'It can’t open Kothar again until it’s paired again.',
      ok: 'Sign out',
      danger: true,
    })
    if (ok) signOutDevice(device.id)
  }
  return (
    <Section id={settingAnchor('phone', 'devices')} title="Devices">
      {devices.map((device) => (
        <SettingRow
          key={device.id}
          name={
            renaming === device.id ? (
              // One line of the name tall, the field centred over it, so nothing in the row moves.
              <div className="-ml-5 flex h-[1lh] items-center">
                <NameField
                  label={`Rename ${device.name}`}
                  initial={device.name}
                  className="text-ui"
                  done={(name) => {
                    close(device.id)
                    renameDevice(device.id, name)
                  }}
                  cancel={() => close(device.id)}
                />
              </div>
            ) : (
              <Hint text={device.name} whenCut align="start">
                <span
                  tabIndex={0}
                  aria-keyshortcuts="F2"
                  className="w-fit max-w-full cursor-default truncate rounded-sm"
                  data-device-name={device.id}
                  ref={(el) => {
                    if (!el || refocus.current !== device.id) return
                    refocus.current = undefined
                    el.focus({ preventScroll: true })
                  }}
                  {...renameKeys<HTMLSpanElement>(() => setRenaming(device.id), undefined, true)}
                >
                  {device.name}
                </span>
              </Hint>
            )
          }
          description={device.lastSeenAt === null ? 'Never connected' : `Last seen ${agoSentence(device.lastSeenAt)}`}
          below={notRenamed?.id === device.id && <ErrorText>{notRenamed.message}</ErrorText>}
        >
          <MoreMenu
            label={`More for ${device.name}`}
            data={{ 'data-device': device.id }}
            items={[
              { label: 'Rename', focuses: true, run: () => setRenaming(device.id) },
              { label: 'Sign out…', danger: true, run: () => void out(device) },
            ]}
          />
        </SettingRow>
      ))}
    </Section>
  )
}
