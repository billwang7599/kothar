// The one-time notice that an older install moved to In the folder (Settings → General → Where agents edit;
// git-mode-migration.ts in the core): at the top of the chat pane, as the update notice is, until OK. The core keeps
// it in settings.json, so it shows once, in every window, until dismissed.
import type { ClientMessage, WorkFolder } from '@kothar/core/shared'
import { Button } from './controls.tsx'
import { ANCHORS } from './settings/search.ts'
import { Banner } from './banners.tsx'

export const GIT_MODE_NOTICE = 'Agents now edit your git folders directly, and each subagent gets its own worktree for you to review.'

/** The clause for spaces left on their worktree, or none. */
export const keptText = (kept: number) =>
  kept === 1
    ? 'One space stays on its worktree, since it holds work you haven’t merged.'
    : kept > 1
      ? `${kept} spaces stay on their worktrees, since they hold work you haven’t merged.`
      : ''

type Props = {
  workFolder: Pick<WorkFolder, 'gitModeNotice'>
  send: (message: ClientMessage) => void
  openSettings: (page: string, anchor?: string) => void
}

export function GitModeNotice({ workFolder, send, openSettings }: Props) {
  const notice = workFolder.gitModeNotice
  if (!notice) return null
  const kept = keptText(notice.kept)
  return (
    <Banner
      tone="info"
      aria-label="Where agents edit"
      data-git-mode-notice
      action={
        <>
          <Button variant="ghost" size="small" onClick={() => openSettings('general', ANCHORS.gitMode)}>
            Change…
          </Button>
          <Button variant="primary" size="small" onClick={() => send({ type: 'gitMode.dismissNotice' })}>
            OK
          </Button>
        </>
      }
    >
      {GIT_MODE_NOTICE}
      {kept && ` ${kept}`}
    </Banner>
  )
}
