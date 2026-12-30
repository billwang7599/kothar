// The Inbox's message box: start something in any space without leaving. It only carries words to the space it names,
// whose chat takes them as if typed there; the Inbox itself is no agent and has no chat.
import { useCallback, useContext, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { ClientMessage, SpaceGroup } from '@kothar/core/shared'
import { BOX, BOX_READY, BOX_ROW, BOX_TEXT, CANT_SEND_YET, knownCommands, SEND_HINT, SendOrStop } from './chat/composer.tsx'
import { replyOutcome } from './chat/reply-actions.tsx'
import { useSlashSkills } from './chat/slash-skills.tsx'
import { takeComposerFocus } from './composer-focus.ts'
import { Button, Select } from './controls.tsx'
import { draftOf, saveDraft, saveDraftSoon, useDraftOffers } from './drafts.ts'
import { EngineBlockContext } from './engine-state.tsx'
import { useFilesOver } from './file-drop.ts'
import { answerTo, entersSend } from './inbox-reply.tsx'
import { inboxSendId, lastWroteTo, setInboxTo, useInboxTo } from './inbox-to.ts'
import { INBOX_TARGET } from './inbox.ts'
import { typesByTouch } from './layout.ts'
import { spaceOrder } from './nav.ts'
import { isOnline } from './online.ts'
import { useSteady } from './quiet.ts'
import { ScrollbarRoom } from './scrollbar-room.tsx'
import { folderName, type ChatView } from './state.ts'
import { Text } from './text-row.tsx'

export type InboxComposeProps = {
  chats: ChatView[]
  /** The core's first list of chats is in: until then a space that isn't there may only be on its way. */
  loaded: boolean
  groups?: readonly SpaceGroup[]
  connected: boolean
  send: (m: ClientMessage) => void
  select: (chatId: string) => void
  /** Opens New space; what it makes is what the box is set to next, with the user still here. */
  newSpace: () => void
}

/** What a space is called in the picker: two of one name are told apart by their folder, else by the day they were made. */
export function spaceLabel(space: ChatView, spaces: readonly ChatView[]) {
  if (!spaces.some((s) => s !== space && s.name === space.name)) return space.name
  const [folder] = space.folders
  return `${space.name} · ${folder ? folderName(folder) : new Date(space.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

// The picker's last row, which no space has for its id.
const NEW = ':new'
const SEARCH = { label: 'Search spaces', empty: 'No spaces match' }

const lastRow = () => [...document.querySelectorAll<HTMLElement>('[data-inbox-row]')].at(-1)
const stop = () => {}
function focusIn(what: string) {
  const at = document.querySelector<HTMLElement>(`[data-inbox-compose] ${what}`)
  at?.focus()
  return !!at
}

type Props = InboxComposeProps & {
  /** A row's reply box is open: this one steps aside, to a line that opens it again. */
  aside: boolean
  /** Opens it again: closes that row. */
  back: () => void
  /** The user is in the box: nothing that comes in by itself may take its place. */
  used: () => void
  /** The Inbox's list, over it. */
  children: ReactNode
}

/**
 * The list with the message box under it, where a chat has its own (PATTERNS.md → The Inbox's message box). What it says
 * after a send, or when it can't, floats just over the box, so nothing moves.
 */
export function InboxCompose({ chats, loaded, groups, connected, send, select, newSpace, aside, back, used, children }: Props) {
  const spaces = spaceOrder(chats, { groups: groups ?? [], collapsed: new Set() })
  const to = useInboxTo()
  const space = to ? spaces.find((s) => s.id === to.id) : (spaces.find((s) => s.id === lastWroteTo()) ?? spaces[0])
  const name = space ? spaceLabel(space, spaces) : undefined
  const none = loaded && !spaces.length
  const gone = loaded && !none && to && !space ? to : undefined
  // A refused message coming back starts the box afresh, and ends what it said of sending it.
  const offers = useDraftOffers(INBOX_TARGET)
  const [note, setNote] = useState<{ words: string; chatId?: string; offers: number }>()
  const say = (words: string, chatId?: string) => setNote({ words, chatId, offers })
  const quiet = () => note && setNote(undefined)
  const block = useContext(EngineBlockContext)(space?.run?.engine ?? space?.engine)
  const { skills } = useSlashSkills()

  /** Why the text can't go to the space from here, said over the box. */
  const cannot = (target: ChatView, text: string) => {
    if (!connected) return say(CANT_SEND_YET), true
    if (block && target.status === 'idle') return say(`${block.name} isn’t ${block.state === 'missing' ? 'installed' : 'signed in'}. Your message stays here.`, target.id), true
    // Kothar's own commands (/model) work the chat's message box. One sent as text would reach the agent: /plan would
    // even let it edit.
    const [, command] = /^\/([a-z-]+)(?=\s|$)/.exec(text) ?? []
    if (!command || skills.some((s) => s.name === command)) return false
    const known = knownCommands.get()?.KNOWN_COMMANDS.find((c) => c.name === command)
    if (known ? known.action !== 'plan' && /\s\S/.test(text) : command !== 'plan') return false
    return say(`/${command} works in the chat’s own message box.`, target.id), true
  }
  /** Whether the text went. */
  const submit = (text: string) => {
    if (none) newSpace()
    else if (!space) focusIn('[role="combobox"]')
    if (!space || cannot(space, text)) return false
    const where = isOnline() ? `${replyOutcome(space) === 'Queued' ? 'Queued in' : 'Sent to'} ${name}` : `Goes to ${name} when you’re back online`
    send({ ...answerTo(space, text), id: inboxSendId() })
    setInboxTo()
    say(where, space.id)
    return true
  }
  const refuseFiles = () => say('Pictures and files go in the chat itself. Your text stays here.', space?.id)
  const { handlers } = useFilesOver(refuseFiles)
  const shown = aside ? undefined : note?.offers === offers ? note : gone && { words: `${gone.name} is ${chats.some((c) => c.id === gone.id) ? 'archived' : 'gone'}. Choose another space.`, chatId: undefined }
  return (
    <div className="flex min-h-0 flex-1 flex-col" {...handlers}>
      {children}
      <div className="relative flex shrink-0 px-24 pb-16" data-pane-x="" data-toasts-above="" data-inbox-compose>
        <ScrollbarRoom />
        <div className="min-w-0 flex-1">
          <div data-composer="inbox" className="relative mx-auto max-w-column">
            <div data-compose-note={shown ? '' : undefined}>
              <span role="status">{shown?.words}</span>
              {shown?.chatId && (
                <Button size="small" variant="ghost" onClick={() => select(shown.chatId!)}>
                  Open chat
                </Button>
              )}
            </div>
            <Box
              key={offers}
              name={name}
              ready={none || !!space}
              aside={aside}
              back={back}
              used={used}
              typed={(text) => {
                quiet()
                // From the first letter on it's to this space, whatever the user writes elsewhere meanwhile.
                if (!to && space && name && text) setInboxTo({ id: space.id, name })
              }}
              submit={submit}
              refuseFiles={refuseFiles}
              picker={
                none ? (
                  <Button size="small" variant="ghost" onClick={newSpace}>
                    New space…
                  </Button>
                ) : (
                  <Picker
                    value={space?.id ?? ''}
                    options={[...spaces.map((s) => ({ value: s.id, label: spaceLabel(s, spaces) })), { value: NEW, label: 'New space…', disabled: !connected }]}
                    placeholder={loaded ? 'Choose a space' : (to?.name ?? '…')}
                    pick={(option) => {
                      quiet()
                      setInboxTo({ id: option.value, name: option.label })
                    }}
                    newSpace={newSpace}
                  />
                )
              }
            />
          </div>
        </div>
        <ScrollbarRoom />
      </div>
    </div>
  )
}

type BoxProps = {
  /** The space it writes to, as the picker names it. */
  name?: string
  /** There's a space to send to, or none at all, when Send makes one. */
  ready: boolean
  aside: boolean
  back: () => void
  used: () => void
  typed: (text: string) => void
  submit: (text: string) => boolean
  refuseFiles: () => void
  picker: ReactNode
}

/** The box itself. It keeps what's typed in its own state, so a keystroke draws only this, and saves it as its own draft. */
function Box({ name, ready, aside, back, used, typed, submit, refuseFiles, picker }: BoxProps) {
  const [text, setText] = useState(() => draftOf(INBOX_TARGET))
  const touched = useRef(false)
  const box = useRef<HTMLTextAreaElement>(null)
  // A space just made for it, or picked: the cursor goes in here (composer-focus.ts).
  const attach = useCallback((node: HTMLTextAreaElement | null) => {
    box.current = node
    if (node) return takeComposerFocus(INBOX_TARGET, () => box.current, () => touched.current)
  }, [])
  knownCommands.use(text.startsWith('/'))
  const { go } = useSteady({
    go: () => {
      if (!text.trim() || !submit(text)) return
      saveDraft(INBOX_TARGET, '')
      setText('')
    },
  })
  /** ↑ goes back to the rows, as ↓ came from them; with words in the box it's the cursor's. */
  const upToRows = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowUp' || (text && !aside) || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    e.preventDefault()
    lastRow()?.focus()
  }
  if (aside) {
    return (
      <Button
        variant="ghost"
        className="flex w-full min-w-0 items-center"
        onClick={() => {
          flushSync(back)
          box.current?.focus()
        }}
        onKeyDown={upToRows}
        data-inbox-aside
      >
        <Text kind="preview">{text.trim() ? `Unsent message${name ? ` to ${name}` : ''}…` : 'New message…'}</Text>
      </Button>
    )
  }
  const label = name ? `Message ${name}` : 'Message'
  return (
    <div className={`${BOX} ${BOX_READY}`} data-hairline="outline">
      <textarea
        ref={attach}
        aria-label={label}
        placeholder={label}
        dir="auto"
        rows={1}
        className={BOX_TEXT}
        value={text}
        onFocus={() => {
          touched.current = true
          used()
        }}
        onChange={(e) => {
          setText(e.target.value)
          saveDraftSoon(INBOX_TARGET, e.target.value)
          typed(e.target.value)
        }}
        onPaste={(e) => {
          const { types, files } = e.clipboardData
          if (types.includes('text/plain') || !files.length) return
          e.preventDefault()
          refuseFiles()
        }}
        onKeyDown={(e) => {
          upToRows(e)
          if (!entersSend(e)) return
          e.preventDefault()
          go()
        }}
      />
      <div className={BOX_ROW} data-composer-toolbar>
        {picker}
        <span className="ml-auto flex shrink-0 items-center gap-4" data-composer-right>
          <SendOrStop stopping={false} keepStop={false} status="idle" hint={SEND_HINT} canSend={ready && !!text.trim()} canStop={false} send={go} stop={stop} />
        </span>
      </div>
    </div>
  )
}

type PickerProps = {
  value: string
  options: { value: string; label: string; disabled?: boolean }[]
  placeholder: string
  pick: (space: { value: string; label: string }) => void
  newSpace: () => void
}

/** Which space it goes to, always by name. After a pick the cursor is back in the box; by touch it stays, with no keyboard. */
function Picker({ value, options, placeholder, pick, newSpace }: PickerProps) {
  return (
    <span className="flex min-w-0 items-center" data-composer-to>
      <span className="pl-6 text-sm text-faint" aria-hidden="true">
        To
      </span>
      <Select
        variant="chip"
        label="Space it goes to"
        value={value}
        options={options}
        placeholder={placeholder}
        search={SEARCH}
        onChange={(id) => id !== NEW && pick(options.find((o) => o.value === id)!)}
        // The dialog opens once the menu has closed, so the two never fight over focus.
        afterPick={(id) => {
          const moved = focusIn(typesByTouch() ? '[role="combobox"]' : 'textarea')
          if (id === NEW) newSpace()
          return moved
        }}
      />
    </span>
  )
}
