// Settings → Paired devices on a phone or tablet in the browser: one quiet row with the way to the Home Screen, for
// someone who chose Continue in browser before pairing (phone/home-screen.tsx). Loaded only on a phone page
// (settings/phone.tsx); gone in the Home Screen app, on a computer, and once added from here.
import { Button } from '../controls.tsx'
import { install, isApple, offersHomeScreen, platformNow, useInstall, type Platform } from '../phone/install.ts'
import { SettingRow } from './rows.tsx'

/** Settings → Paired devices on a phone in the browser: the way to the Home Screen after choosing the browser. */
export default function AddLater({ platform = platformNow() }: { platform?: Platform }) {
  const state = useInstall()
  if (!offersHomeScreen(platform) || state === 'installed') return null
  if (isApple(platform)) {
    return <SettingRow name="Add to Home Screen" description="Tap Share, then Add to Home Screen. The Home Screen app needs its own code." />
  }
  if (state === 'offer') {
    return (
      <SettingRow name="Add to Home Screen" description="It opens full screen, like an app.">
        <Button size="small" onClick={() => void install()} data-home-install>
          Install
        </Button>
      </SettingRow>
    )
  }
  return <SettingRow name="Add to Home Screen" description="Open your browser’s menu ⋮, then tap Add to Home screen." />
}
