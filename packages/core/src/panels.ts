// Extensions in a chat: which panels and commands it gets, the panels the UI has open and their views, actions on them,
// and answers to an extension's wait. The core passes in its chats and extensions; open panels are kept here.
import type {
  ChatDetail,
  Extension,
  ExtensionAction,
  ExtensionContext,
  ExtensionFileSpot,
  ExtensionPanel,
  ExtensionValues,
  ExtensionView,
  ExtensionWait,
  ExtensionWaitAnswer,
} from '@kothar/extension-api'
import type { Chat } from './chat.ts'
import { panelTabOf } from './panel-tab.ts'
import { withOwnIcons } from './icons.ts'
import { isToggled, toggleInfo, toggleOf, withOnly } from './composer-toggles.ts'
import { messageActionInfo, messageAt, messageDetailInfo } from './message-actions.ts'
import type {
  ChatEntry,
  ChatInfo,
  CommandInfo,
  StatusLineInfo,
  ComposerToggleInfo,
  CoreMessage,
  FileOpenerInfo,
  MessageActionInfo,
  MessageDetailInfo,
  NoteViewInfo,
  PanelTab,
} from './shared.ts'
import { messageOf } from './util.ts'

type Failed = { action: string; message: string; field?: string }
const remember = (sets: Map<string, Set<string>>, chatId: string, id: string) => {
  const set = sets.get(chatId)
  if (set) set.add(id)
  else sets.set(chatId, new Set([id]))
}

// Puts a failed action's message into the form whose submit sent it, under the field the error names if any.
// buttons: else under the row of buttons with the button that sent it (a live card's Approve). placed: whether some
// form (or row) sends that action.
export function withFormError(view: ExtensionView, failed: Failed, { buttons = false } = {}): { view: ExtensionView; placed: boolean } {
  let placed = false
  const sends = (node: ExtensionView) => node.type === 'button' && node.action.name === failed.action
  const walk = (node: ExtensionView): ExtensionView => {
    if (placed) return node
    if (buttons && node.type === 'row' && node.children.some(sends)) {
      placed = true
      return { type: 'stack', children: [node, { type: 'text', text: failed.message, tone: 'error', small: true }] }
    }
    switch (node.type) {
      case 'form': {
        if (node.submit.action !== failed.action) return node
        placed = true
        if (failed.field && node.fields.some((f) => f.name === failed.field)) {
          return { ...node, fields: node.fields.map((f) => (f.name === failed.field ? { ...f, error: failed.message } : f)) }
        }
        return { ...node, error: failed.message }
      }
      case 'stack':
      case 'row':
      case 'card':
      case 'section':
        return { ...node, children: node.children.map(walk) }
      case 'split':
        return { ...node, side: walk(node.side), main: walk(node.main) }
      default:
        return node
    }
  }
  const result = walk(view)
  return { view: result, placed }
}

type Annotation = NonNullable<Extract<ExtensionView, { type: 'diff' }>['annotations']>[number]
const SEVERITIES = new Set(['error', 'warning', 'info'])
export const MAX_ANNOTATIONS = 2000

// A diff's annotations with the malformed ones left out: a line that isn't a whole number from 1, an unknown severity,
// or a message or source that isn't text. At most MAX_ANNOTATIONS.
export function checkedAnnotations(annotations: unknown): Annotation[] {
  if (!Array.isArray(annotations)) return []
  const whole = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1
  const text = (t: unknown) => typeof t === 'string' && t.length > 0
  return annotations
    .filter((a: Partial<Annotation> | null) => {
      if (!a || typeof a !== 'object' || !whole(a.line) || !SEVERITIES.has(a.severity as string)) return false
      if (!text(a.message) || !text(a.source)) return false
      if (a.column !== undefined && !whole(a.column)) return false
      return (a.rule === undefined || typeof a.rule === 'string') && (a.id === undefined || typeof a.id === 'string')
    })
    .slice(0, MAX_ANNOTATIONS)
}

const fieldOf = (error: unknown) => {
  const field = (error as { field?: unknown } | null)?.field
  return typeof field === 'string' ? field : undefined
}

export type PanelDeps = {
  extensions: readonly Extension[]
  extensionFor: (id: string) => Extension
  isOn: (extension: Extension) => boolean
  contextOf: (extension: Extension) => ExtensionContext
  extensionError: (extension: Extension, error: unknown) => void
  callExtension: (extension: Extension, run: () => unknown) => void
  /** Redraws an extension's settings view. */
  settingsViewChanged: (extension: Extension) => void
  spaceValuesOf: (extension: Extension, chat: Chat) => ExtensionValues
  chats: ReadonlyMap<string, Chat>
  chatFor: (chatId: string) => Chat
  shownChats: () => Chat[]
  detailOf: (chat: Chat) => ChatDetail
  broadcast: (message: CoreMessage) => void
  /** Sets or ends an extension's wait on a chat (turn.ts). */
  setWait: (chat: Chat, extensionId: string, wait: ExtensionWait | undefined) => void
  /** Saves a change to the chat's info (chat.json) and tells the UI. */
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
}

export function openPanels(deps: PanelDeps) {
  const {
    extensions,
    extensionFor,
    isOn,
    contextOf,
    extensionError,
    callExtension,
    settingsViewChanged,
    spaceValuesOf,
    chats,
    chatFor,
    shownChats,
    detailOf,
    broadcast,
    setWait,
    updateChat,
  } = deps
  type Offered = { shown?(chat: ChatDetail, context: ExtensionContext): boolean }
  const offeredBy = (extension: Extension, item: Offered, chat: Chat) => {
    if (!item.shown) return true
    try {
      return item.shown(detailOf(chat), contextOf(extension)) === true
    } catch (error) {
      extensionError(extension, error)
      return false
    }
  }
  // Whether a tab says it has nothing in it yet (ExtensionPanel.empty). One that throws counts as holding something, so
  // its tab stays in reach.
  const isEmpty = (extension: Extension, panel: ExtensionPanel, chat: Chat) => {
    if (!panel.empty || (panel.placement ?? 'tab') !== 'tab') return false
    try {
      return panel.empty(detailOf(chat), contextOf(extension)) === true
    } catch (error) {
      extensionError(extension, error)
      return false
    }
  }
  // The first extension on for the chat whose file opener takes its links, with the popup they open in.
  const fileOpenerOf = (chat: Chat) => {
    for (const extension of extensions) {
      const opener = extension.fileOpener
      if (!opener || !isOn(extension) || typeof opener.label !== 'string' || typeof opener.open !== 'function') continue
      const panel = extension.panels?.find((p) => p.id === opener.panel && p.placement === 'popup')
      if (panel && offeredBy(extension, opener, chat) && offeredBy(extension, panel, chat)) return { extension, panel, opener, label: opener.label }
    }
    return undefined
  }
  // Has the chat's file opener show a file the user clicked: the popup it's now in, or nothing if none took it.
  const openFileIn = async (chat: Chat, file: ExtensionFileSpot) => {
    const opener = fileOpenerOf(chat)
    if (!opener) return undefined
    const { extension, panel } = opener
    try {
      if ((await opener.opener.open(file, detailOf(chat), contextOf(extension))) !== true) return undefined
    } catch (error) {
      extensionError(extension, error)
      return undefined
    }
    if (openPanels.get(chat.info.id)?.has(`${extension.id}\n${panel.id}`)) await renderPanel(chat, extension, panel)
    return { extension: extension.id, panel: panel.id }
  }
  // Only the extensions that are on: one that's off shows no panels or commands.
  const extensionsOf = (chat: Chat): Extract<CoreMessage, { type: 'chat.extensions' }> => {
    const on = extensions.filter(isOn)
    const panels = on.flatMap((extension) =>
      (extension.panels ?? []).flatMap((p): PanelTab[] =>
        offeredBy(extension, p, chat) ? [{ ...panelTabOf(extension, p, extension.name), ...(isEmpty(extension, p, chat) && { empty: true as const }) }] : [],
      ),
    )
    const commands = on.flatMap((extension) =>
      (extension.commands ?? []).flatMap((c): CommandInfo[] =>
        offeredBy(extension, c, chat) ? [{ extension: extension.id, id: c.id, label: c.label, ...(c.hint && { hint: c.hint }) }] : [],
      ),
    )
    const statusLines = on.flatMap((extension): StatusLineInfo[] => {
      if (!extension.statusLine) return []
      try {
        const line = extension.statusLine(detailOf(chat), contextOf(extension))
        if (!line || typeof line.text !== 'string' || !line.text.trim()) return []
        return [{ extension: extension.id, text: line.text, ...(line.tone && { tone: line.tone }), ...(line.hint && { hint: line.hint }) }]
      } catch (error) {
        extensionError(extension, error)
        return []
      }
    })
    const messageActions = on.flatMap((extension) =>
      (extension.messageActions ?? []).flatMap((a): MessageActionInfo[] => {
        if (!offeredBy(extension, a, chat)) return []
        try {
          return [messageActionInfo(extension, a, a.marked?.(detailOf(chat), contextOf(extension)))]
        } catch (error) {
          extensionError(extension, error)
          return []
        }
      }),
    )
    const messageDetails = on.flatMap((extension) =>
      (extension.messageDetails ?? []).flatMap((d): MessageDetailInfo[] => {
        if (!offeredBy(extension, d, chat)) return []
        try {
          return [messageDetailInfo(extension.id, d, d.entries?.(detailOf(chat), contextOf(extension)))]
        } catch (error) {
          extensionError(extension, error)
          return []
        }
      }),
    )
    const toggles = on.flatMap((extension) =>
      (extension.composerToggles ?? []).flatMap((t): ComposerToggleInfo[] => {
        if (!offeredBy(extension, t, chat)) return []
        try {
          return [toggleInfo(extension, t, isToggled(chat.info, extension, t))]
        } catch (error) {
          extensionError(extension, error)
          return []
        }
      }),
    )
    const noteViews = on.flatMap((extension) => (extension.noteViews ?? []).map((v): NoteViewInfo => ({ extension: extension.id, id: v.id })))
    const opener = fileOpenerOf(chat)
    const fileOpener: FileOpenerInfo | undefined = opener && { extension: opener.extension.id, panel: opener.panel.id, label: opener.label }
    return {
      type: 'chat.extensions',
      chatId: chat.info.id,
      ...(fileOpener && { fileOpener }),
      ...(noteViews.length && { noteViews }),
      panels,
      commands,
      ...(statusLines.length && { statusLines }),
      ...(messageActions.length && { messageActions }),
      ...(messageDetails.length && { messageDetails }),
      ...(toggles.length && { toggles }),
    }
  }
  const openPanels = new Map<string, Set<string>>()
  const renders = new Map<string, number>()
  const drawnPanels = new Set<string>()
  // The live cards (noteViews) a window has drawn, per chat, by cardId. A refresh draws them again and sends them, as it
  // does open panels: windows hear the chat's extensions only when they change, so that alone wouldn't redraw a card.
  const drawnCards = new Map<string, Set<string>>()
  const cardId = (extension: Extension, viewId: string, key: string) => `${extension.id}\n${viewId}\n${key}`
  const panelOf = (chat: Chat, extensionId: unknown, panelId: unknown) => {
    const extension = extensionFor(String(extensionId))
    if (!isOn(extension)) throw new Error(`${extension.name} is off`)
    const panel = extension.panels?.find((p) => p.id === panelId)
    if (!panel) throw new Error(`${extension.name} has no panel "${panelId}"`)
    return { extension, panel }
  }
  // Fills in a panel's switches and pickers from the space's values and the settings they're for.
  const withControls = (extension: Extension, chat: Chat, view: ExtensionView): ExtensionView => {
    if (view.type === 'stack' || view.type === 'row' || view.type === 'card') {
      return { ...view, children: view.children.map((child) => withControls(extension, chat, child)) }
    }
    if (view.type === 'section') {
      const children = view.children.map((child) => withControls(extension, chat, child))
      const buttons = view.buttons?.map((child) => withControls(extension, chat, child))
      return { ...view, children, ...(buttons && { buttons }) }
    }
    if (view.type === 'split') {
      return { ...view, side: withControls(extension, chat, view.side), main: withControls(extension, chat, view.main) }
    }
    if (view.type === 'diff' && view.annotations !== undefined) return { ...view, annotations: checkedAnnotations(view.annotations) }
    if (view.type !== 'switch' && view.type !== 'picker') return view
    const setting = extension.spaceSettings?.find((s) => s.key === view.setting)
    const kind = view.type === 'switch' ? 'boolean' : 'select'
    if (setting?.type !== kind) throw new Error(`${extension.name} has no ${kind} space setting "${view.setting}"`)
    const value = spaceValuesOf(extension, chat)[setting.key]!
    const label = view.label ?? setting.label
    if (view.type === 'switch') return { ...view, label, value: value === true }
    const options = setting.type === 'select' ? setting.options : []
    return { ...view, label, value: value as string | number, options }
  }
  // failed: an action that just threw, shown in the form that sent it, or else as a notice.
  const renderPanel = async (chat: Chat, extension: Extension, panel: ExtensionPanel, failed?: Failed & { error: unknown }) => {
    const key = `${chat.info.id}\n${extension.id}\n${panel.id}`
    const turn = (renders.get(key) ?? 0) + 1
    renders.set(key, turn)
    const base = { type: 'extension.panel' as const, chatId: chat.info.id, extension: extension.id, panel: panel.id }
    let shownView: Extract<CoreMessage, { type: 'extension.panel' }>
    try {
      let view = withOwnIcons(extension, withControls(extension, chat, await panel.render(detailOf(chat), contextOf(extension))))
      if (failed) {
        const shown = withFormError(view, failed)
        if (shown.placed) view = shown.view
        else extensionError(extension, failed.error)
      }
      shownView = { ...base, view }
    } catch (error) {
      if (failed) extensionError(extension, failed.error)
      shownView = { ...base, error: messageOf(error) }
    }
    // An older render that finishes late doesn't replace a newer one. A panel's first view shows even so: a slow panel
    // asked again (Retry) is still blank, and its first answer is nearer than its second.
    const first = !!shownView.view && !drawnPanels.has(key)
    if ((renders.get(key) !== turn && !first) || !chats.has(chat.info.id)) return
    drawnPanels.add(key)
    broadcast(shownView)
  }
  // opened: the user opened it from its launcher or keys, which onOpen hears before it draws.
  const openPanel = (chat: Chat, extensionId: unknown, panelId: unknown, opened = false) => {
    const { extension, panel } = panelOf(chat, extensionId, panelId)
    const open = openPanels.get(chat.info.id) ?? new Set()
    open.add(`${extension.id}\n${panel.id}`)
    openPanels.set(chat.info.id, open)
    const hear = opened && panel.onOpen && (panel.placement === 'popup' || panel.placement === 'dock')
    if (!hear) return renderPanel(chat, extension, panel)
    return (async () => {
      try {
        await panel.onOpen!(detailOf(chat), contextOf(extension))
      } catch (error) {
        extensionError(extension, error)
      }
      await renderPanel(chat, extension, panel)
    })()
  }
  // failedCard: the card whose button just failed, drawn with the failure under that button.
  const refreshExtension = (extension: Extension, chatId?: string, failedCard?: { id: string; failed: Failed & { error: unknown } }) => {
    if (chatId === undefined) settingsViewChanged(extension)
    if (!isOn(extension)) return
    const targets = chatId === undefined ? shownChats() : [chatFor(chatId)]
    for (const chat of targets) {
      broadcast(extensionsOf(chat))
      for (const panel of extension.panels ?? []) {
        if (openPanels.get(chat.info.id)?.has(`${extension.id}\n${panel.id}`)) void renderPanel(chat, extension, panel)
      }
      for (const id of drawnCards.get(chat.info.id) ?? []) {
        const [owner, viewId, key] = id.split('\n') as [string, string, string]
        if (owner === extension.id) void drawCard(chat, extension, viewId, key, failedCard?.id === id ? failedCard.failed : undefined)
      }
    }
  }
  const panelAction = async (chat: Chat, extensionId: unknown, panelId: unknown, action: ExtensionAction) => {
    const { extension, panel } = panelOf(chat, extensionId, panelId)
    if (typeof action?.name !== 'string') throw new Error('A panel action needs a name')
    let failed: (Failed & { error: unknown }) | undefined
    try {
      await panel.onAction?.(action, detailOf(chat), contextOf(extension))
    } catch (error) {
      failed = { action: action.name, message: messageOf(error), field: fieldOf(error), error }
    }
    if (chats.has(chat.info.id)) await renderPanel(chat, extension, panel, failed)
    else if (failed) extensionError(extension, failed.error)
  }
  const answerWait = (chat: Chat, extensionId: string, answer: ExtensionWaitAnswer) => {
    const wait = chat.waits.get(extensionId)
    if (!wait) throw new Error('Nothing is waiting there any more')
    const button = 'button' in answer ? wait.buttons.find((b) => b.id === answer.button) : undefined
    if ('button' in answer && !button) throw new Error(`No button "${answer.button}"`)
    const extension = extensionFor(extensionId)
    // A closing button ends the wait first: the bar goes now, and a second click finds nothing waiting.
    if (button?.closes) setWait(chat, extensionId, undefined)
    callExtension(extension, () => extension.onWaitAction?.(detailOf(chat), answer, contextOf(extension)))
  }
  const checkWait = (wait: ExtensionWait): ExtensionWait => {
    if (typeof wait?.text !== 'string' || !Array.isArray(wait.buttons)) throw new Error('A wait needs text and buttons')
    for (const b of wait.buttons) {
      if (typeof b?.id !== 'string' || typeof b.label !== 'string') throw new Error('Each button needs an id and a label')
    }
    return {
      text: wait.text,
      buttons: wait.buttons.map(({ id, label, primary, hint, closes, inbox, confirm }) => ({
        id,
        label,
        ...(primary && { primary }),
        ...(hint && { hint }),
        ...(closes && { closes }),
        ...(inbox && { inbox }),
        ...(typeof confirm?.text === 'string' && { confirm }),
      })),
      ...(wait.goesOn === true && { goesOn: true }),
      ...(wait.keep === true && { keep: true }),
    }
  }
  const runCommand = (chat: Chat, extensionId: unknown, commandId: unknown) => {
    const extension = extensionFor(String(extensionId))
    if (!isOn(extension)) throw new Error(`${extension.name} is off`)
    const command = extension.commands?.find((c) => c.id === commandId)
    if (!command || !offeredBy(extension, command, chat)) throw new Error(`${extension.name} has no command "${commandId}" here`)
    callExtension(extension, () => command.run(detailOf(chat), contextOf(extension)))
  }
  // One of an extension's message actions and the message it's for, checked.
  const messageActionOf = (chat: Chat, extensionId: unknown, actionId: unknown, entry: unknown) => {
    const extension = extensionFor(String(extensionId))
    if (!isOn(extension)) throw new Error(`${extension.name} is off`)
    const action = extension.messageActions?.find((a) => a.id === actionId)
    if (!action || !offeredBy(extension, action, chat)) throw new Error(`${extension.name} has no message action "${actionId}" here`)
    const message = messageAt(chat.entries, Number(entry))
    if (!message) throw new Error('That message isn’t in the chat')
    if (action.kinds && !action.kinds.includes(message.kind)) throw new Error(`${action.label} isn’t offered on that message`)
    return { extension, action, message }
  }
  // Runs one of an extension's message actions on a message, then draws the chat's extensions again (its marks and
  // open panels). When the action names what it marks (naming) and the run left the message marked, returns what the
  // asking window needs to open the name field.
  const runMessageAction = async (chat: Chat, extensionId: unknown, actionId: unknown, entry: unknown) => {
    const { extension, action, message } = messageActionOf(chat, extensionId, actionId, entry)
    try {
      await action.run(message, detailOf(chat), contextOf(extension))
    } catch (error) {
      extensionError(extension, error)
      return undefined
    }
    if (chats.has(chat.info.id)) refreshExtension(extension, chat.info.id)
    const naming = action.naming
    if (!naming || typeof naming.save !== 'function' || !chats.has(chat.info.id)) return undefined
    try {
      const marked = action.marked?.(detailOf(chat), contextOf(extension))
      if (!Array.isArray(marked) || !marked.includes(message.entry)) return undefined
      const placeholder = naming.placeholder?.(message, detailOf(chat), contextOf(extension))
      return {
        type: 'extension.message.naming' as const,
        chatId: chat.info.id,
        extension: extension.id,
        action: action.id,
        entry: message.entry,
        label: typeof naming.label === 'string' && naming.label ? naming.label : action.label,
        placeholder: typeof placeholder === 'string' ? placeholder : '',
      }
    } catch (error) {
      extensionError(extension, error)
      return undefined
    }
  }
  // Saves the name the user typed in a message action's field (naming), then draws the chat's extensions again.
  const nameMessage = async (chat: Chat, extensionId: unknown, actionId: unknown, entry: unknown, text: unknown) => {
    const { extension, action, message } = messageActionOf(chat, extensionId, actionId, entry)
    const words = typeof text === 'string' ? text.trim() : ''
    if (!action.naming || !words) return
    try {
      await action.naming.save(message, words, detailOf(chat), contextOf(extension))
    } catch (error) {
      extensionError(extension, error)
    }
    if (chats.has(chat.info.id)) refreshExtension(extension, chat.info.id)
  }
  // Draws one of an extension's message details for a message the user unfolded, for the asking window only: nothing
  // is drawn while it's folded.
  const renderDetail = async (chat: Chat, extensionId: unknown, detailId: unknown, entry: unknown) => {
    const extension = extensionFor(String(extensionId))
    const base = { type: 'extension.detail' as const, chatId: chat.info.id, extension: extension.id, detail: String(detailId), entry: Number(entry) }
    try {
      if (!isOn(extension)) throw new Error(`${extension.name} is off`)
      const detail = extension.messageDetails?.find((d) => d.id === detailId)
      if (!detail || !offeredBy(extension, detail, chat)) throw new Error(`${extension.name} has no message detail "${detailId}" here`)
      const message = messageAt(chat.entries, Number(entry))
      if (!message) throw new Error('That message isn’t in the chat')
      if (detail.kinds && !detail.kinds.includes(message.kind)) throw new Error(`${detail.label} isn’t offered on that message`)
      return { ...base, view: withOwnIcons(extension, withControls(extension, chat, await detail.render(message, detailOf(chat), contextOf(extension)))) }
    } catch (error) {
      return { ...base, error: messageOf(error) }
    }
  }
  // Draws one of an extension's live cards in the chat's transcript (ExtensionNoteView), for the asking window.
  const noteViewOf = (chat: Chat, extensionId: unknown, viewId: unknown) => {
    const extension = extensionFor(String(extensionId))
    if (!isOn(extension)) throw new Error(`${extension.name} is off`)
    const view = extension.noteViews?.find((v) => v.id === viewId)
    if (!view) throw new Error(`${extension.name} has no note view "${String(viewId)}"`)
    return { extension, view }
  }
  // A live card's words for Search, as they are now; none for any other entry, or a card that can't say (its extension is
  // off, or fails).
  const cardText = (chat: Chat, entry: ChatEntry): string | undefined => {
    if (entry.type !== 'extension.note' || !entry.view) return undefined
    try {
      const { extension, view } = noteViewOf(chat, entry.extension, entry.view.id)
      const text = view.searchText?.(entry.view.key, detailOf(chat), contextOf(extension))
      return typeof text === 'string' ? text : undefined
    } catch {
      return undefined
    }
  }
  const renderNoteView = async (chat: Chat, extensionId: unknown, viewId: unknown, key: unknown, failed?: Failed & { error: unknown }) => {
    const base = { type: 'extension.noteView' as const, chatId: chat.info.id, extension: String(extensionId), noteView: String(viewId), key: String(key) }
    try {
      const { extension, view } = noteViewOf(chat, extensionId, viewId)
      remember(drawnCards, chat.info.id, cardId(extension, view.id, String(key)))
      let shown = withOwnIcons(extension, withControls(extension, chat, await view.render(String(key), detailOf(chat), contextOf(extension))))
      const waiting = view.waiting?.(String(key), detailOf(chat), contextOf(extension)) === true
      if (failed) {
        const placed = withFormError(shown, failed, { buttons: true })
        if (placed.placed) shown = placed.view
        else extensionError(extension, failed.error)
      }
      return { ...base, view: shown, ...(waiting && { waiting }) }
    } catch (error) {
      if (failed) extensionError(extensionFor(String(extensionId)), failed.error)
      return { ...base, error: messageOf(error) }
    }
  }
  // A card drawn again for every window; an older draw that finishes late doesn't replace a newer one.
  const drawCard = async (chat: Chat, extension: Extension, viewId: string, key: string, failed?: Failed & { error: unknown }) => {
    const id = `${chat.info.id}\n${cardId(extension, viewId, key)}`
    const turn = (renders.get(id) ?? 0) + 1
    renders.set(id, turn)
    const shown = await renderNoteView(chat, extension.id, viewId, key, failed)
    if (renders.get(id) === turn && chats.has(chat.info.id)) broadcast(shown)
  }
  // A button in a live card: the extension acts, then its open panels and cards draw again, this card first, with
  // what went wrong under the button that sent it (else as an error). The window is waiting on this card's next draw.
  const noteViewAction = async (chat: Chat, extensionId: unknown, viewId: unknown, key: unknown, action: ExtensionAction) => {
    const { extension, view } = noteViewOf(chat, extensionId, viewId)
    if (typeof action?.name !== 'string') throw new Error('A card action needs a name')
    let failed: (Failed & { error: unknown }) | undefined
    try {
      await view.onAction?.(action, String(key), detailOf(chat), contextOf(extension))
    } catch (error) {
      failed = { action: action.name, message: messageOf(error), field: fieldOf(error), error }
    }
    if (!chats.has(chat.info.id)) {
      if (failed) extensionError(extension, failed.error)
      return
    }
    const id = cardId(extension, view.id, String(key))
    remember(drawnCards, chat.info.id, id)
    refreshExtension(extension, chat.info.id, failed && { id, failed })
  }
  // The user picked (or cleared) one of an extension's composer modes in the chat: saved, with any other mode turned
  // off, as only one is on at a time; then onChange, for each mode that changed; then the picker redraws.
  const flipToggle = async (chat: Chat, extensionId: unknown, toggleId: unknown, on: unknown, also = false) => {
    const extension = extensionFor(String(extensionId))
    if (!isOn(extension)) throw new Error(`${extension.name} is off`)
    const toggle = toggleOf(extension, toggleId)
    if (!offeredBy(extension, toggle, chat)) throw new Error(`${extension.name} has no composer toggle "${toggleId}" here`)
    if (typeof on !== 'boolean') throw new Error('A composer toggle is on or off')
    const { toggles, others } = withOnly(chat.info, also ? [] : extensions, extension, toggle, on)
    updateChat(chat, { toggles })
    for (const changed of [...others.map((o) => ({ ...o, on: false })), { extension, toggle, on }]) {
      if (!isOn(changed.extension)) continue
      try {
        await changed.toggle.onChange?.(changed.on, detailOf(chat), contextOf(changed.extension))
      } catch (error) {
        extensionError(changed.extension, error)
      }
    }
    if (!chats.has(chat.info.id)) return
    for (const changed of new Set([extension, ...others.map((o) => o.extension)])) {
      if (isOn(changed)) refreshExtension(changed, chat.info.id)
    }
  }

  return {
    extensionsOf,
    runMessageAction,
    nameMessage,
    renderDetail,
    renderNoteView,
    cardText,
    noteViewAction,
    flipToggle,
    panelOf,
    openPanel,
    openFileIn,
    panelAction,
    refreshExtension,
    answerWait,
    checkWait,
    runCommand,
    // No window shows the chat's panel any more: host.refresh stops drawing it until a window asks for it again. A tab
    // the user closed went on being drawn on every refresh, so its extension kept reading for a view nobody saw.
    panelClosed: (chatId: string, extensionId: string, panelId: string) => {
      const open = openPanels.get(chatId)
      if (!open?.delete(`${extensionId}\n${panelId}`)) return
      if (!open.size) openPanels.delete(chatId)
    },
    // A removed chat has no panels open.
    forgetChat: (chatId: string) => {
      openPanels.delete(chatId)
      drawnCards.delete(chatId)
    },
  }
}
