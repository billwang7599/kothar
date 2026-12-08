// The update notice at the top of the chat pane (updates.ts): Kothar X.Y.Z is available, with Update and Not now; then
// the download's progress; then Restart, or Restart later, which installs on the next quit. The desktop shell decides
// when it shows, at most once per version. It's the shared info Banner (banners.tsx), like every top-of-pane notice.
import { Banner } from './banners.tsx'
import { Button } from './controls.tsx'
import { releaseNotesUrl, updateNotice, updatesBridge, type UpdateInfo } from './updates.ts'

export function UpdateNotice({ info, running }: { info: UpdateInfo | undefined; running: number }) {
  const notice = updateNotice(info, running)
  const updates = updatesBridge()
  if (!notice || !updates) return null
  const action =
    notice.actions === 'offer' ? (
      <>
        <Button variant="primary" size="small" onClick={() => updates.download()}>
          Update
        </Button>
        <Button variant="ghost" size="small" onClick={() => updates.decline()}>
          Not now
        </Button>
      </>
    ) : notice.actions === 'restart' ? (
      <>
        <Button variant="primary" size="small" onClick={() => updates.restart()}>
          Restart
        </Button>
        <Button variant="ghost" size="small" onClick={() => updates.later()}>
          Restart later
        </Button>
      </>
    ) : undefined
  return (
    <Banner tone="info" aria-label="Update" action={action}>
      {notice.text}{' '}
      {notice.actions === 'offer' && (
        <a className="text-accent hover:underline" href={releaseNotesUrl(notice.version)} target="_blank" rel="noreferrer">
          What’s new
        </a>
      )}
      {notice.warning && <span className="text-amber"> {notice.warning}</span>}
    </Banner>
  )
}
