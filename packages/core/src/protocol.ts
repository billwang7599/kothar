// The UI's messages (ClientMessage), one handler each: a handler checks what came in, calls the core through deps and
// replies. Nothing here keeps state; the core passes in what the handlers reach as plain functions. They're grouped by
// what they act on, each group beside the deps it takes; openProtocol puts them in one table.
import { join } from 'node:path'
import type { Extension, ExtensionAction, ExtensionFileSpot, ExtensionWaitAnswer } from '@kothar/extension-api'
import type { openAccounts } from './accounts.ts'
import type { Chat } from './chat.ts'
import { type Asks, asksOf } from './extension-asks.ts'
import { withTokens } from './instructions.ts'
import { readJson } from './chat-store.ts'
import { pageAfter, pageOf } from './history.ts'
import type { openMarketplace } from './marketplace.ts'
import { MOVED_OUT } from './moved-out.ts'
import type { openFileLinks } from './file-links.ts'
import type { openModels } from './models.ts'
import { findInChat, searchChats } from './search.ts'
import {
  type ChatEntry,
  isUnread,
  MAX_SETUP_SCRIPT,
  type ChatInfo,
  type ClientMessage,
  type ConfirmedUpdate,
  type ContextItem,
  type ContextRestore,
  type CopyChange,
  type CoreMessage,
  type MarketEntry,
  type MarketKind,
  type NewChat,
  type QueuedMessage,
  type SuggestedFolder,
  type DetectedSetup,
  type SetupImported,
  type CarryOver,
  type ToolCost,
  type Upload,
  type UpgradeAction,
  SUGGESTED_EXTENSIONS,
  isExample,
  isExtensionUse,
  isRecord,
  UPGRADE_ACTIONS,
  PANEL_PLACES,
} from './shared.ts'
import { isReviewAction, type ReviewAction } from './worker-checkouts.ts'
import { checkSwitch } from './settings.ts'
import { hasSend, sendIdOf, tookSend } from './sends.ts'
import { checkSshHosts } from './ssh-hosts.ts'
import { unusedFiles } from './message-edits.ts'
import { deleteCopies } from './take-back.ts'
import type { HandBacks } from './hand-backs.ts'
import { WITH_ENGINE } from './turn-queue.ts'
import { messageOf } from './util.ts'
import { AgentsChanged } from './context.ts'
import { checkChoice, type SetupChoice } from './import-setup.ts'
import { plainFsError } from './fs-errors.ts'
import type { Workers } from './workers.ts'
import type { ToolFrames } from './tool-frames.ts'
import type { GroupActions, Groups } from './groups.ts'
import type { EngineTools } from './engine-tools.ts'
import type { CorePrompts } from './core-prompts.ts'

// Answers false when the window that asked is gone, so nothing reached it.
export type Reply = (message: CoreMessage) => unknown

type Marketplace = ReturnType<typeof openMarketplace>
type Accounts = ReturnType<typeof openAccounts>

type Handlers = {
  [T in ClientMessage['type']]: (message: Extract<ClientMessage, { type: T }>, reply: Reply) => unknown
}

// What a window says the user confirmed, or undefined when it isn't whole: then an update confirms nothing.
const confirmedUpdate = (value: unknown): ConfirmedUpdate | undefined =>
  isRecord(value) && typeof value.main === 'string' && Array.isArray(value.added) ? (value as ConfirmedUpdate) : undefined

// What a window says the user was shown an extension to ask for, or undefined when it isn't whole.
const confirmedAsks = (value: unknown): Asks | undefined =>
  isRecord(value) && Array.isArray(value.uses) ? asksOf({ uses: value.uses.filter(isExtensionUse), background: value.background === true }) : undefined

// What more than one group's handlers reach. Each group's own deps name the ones it takes.
type SharedDeps = {
  broadcast: (message: CoreMessage) => void
  chatFor: (chatId: string) => Chat
  extensionFor: (id: string) => Extension
  /** confirmed: what the user was shown it asks for; turning it on is refused if it asks for more. */
  setExtensionEnabled: (extension: Extension, enabled: boolean, confirmed?: Asks) => void
  setCommunityExtensions: (enabled: boolean) => void
}

// Chats and the groups they sit in.
type ChatDeps = Pick<SharedDeps, 'broadcast' | 'chatFor'> & {
  /** A turn's file diff from its kept copies (turn-files.ts), for the changes line; undefined once they're gone. */
  changesPatch?: (chat: Chat, key: string, diff: number, name: string) => string | undefined
  /** The time, for when a chat was read. */
  now: () => Date
  shownChats: () => Chat[]
  createChat: (spec: NewChat) => ChatInfo
  renameChat: (chat: Chat, name: unknown) => void
  /** Opens a space whose files couldn't be read at start, once they read; throws saying why while they don't. */
  reopenSpace: (chatId: string) => void
  archiveChat: (chat: Chat, archived: boolean) => void
  moveChat: (chat: Chat, pinned: boolean, index: unknown, group?: unknown) => void
  groups: Pick<Groups, 'rename' | 'move'>
  groupActions: Pick<GroupActions, 'create' | 'remove'>
  deleteChat: (chat: Chat) => void
  updateChat: (chat: Chat, change: Partial<ChatInfo>, options?: { later?: boolean }) => void
  /** Takes back that chat may message the space with this id without asking (send-consent.ts). */
  askBeforeMessaging: (chat: Chat, to: unknown) => void
  /** The words of an extension's live card in the chat, for Search. */
  cardText: (chat: Chat, entry: ChatEntry) => string | undefined
  checkActive: (chat: Chat) => void
  setModel: (chat: Chat, engine?: string, model?: string, thinking?: string) => void
  profiles: {
    setChatProfile: (chat: Chat, profile: unknown) => void
    dismissNotice: (chat: Chat) => void
  }
  // A worker's changes, waiting on its space: Merge, Squash, Discard or Keep (worker-checkouts.ts).
  reviewWorker: (space: Chat, workerId: string, action: ReviewAction) => Promise<string>
}

function chatHandlers(deps: ChatDeps) {
  const { broadcast, chatFor } = deps
  return {
    'chat.create': (message, reply) => {
      try {
        deps.createChat({ name: message.name, engine: optionalText(message.engine), folders: message.folders, files: message.files })
      } catch (error) {
        if (typeof message.request !== 'number') throw error
        reply({ type: 'error', message: messageOf(error), request: message.request })
      }
    },
    'chat.rename': (message) => deps.renameChat(chatFor(message.chatId), message.name),
    'chat.reopen': (message) => deps.reopenSpace(String(message.chatId)),
    'chat.show': (message) => broadcast({ type: 'chat.show', chatId: chatFor(message.chatId).info.id }),
    'chat.archive': (message) => deps.archiveChat(chatFor(message.chatId), message.archived === true),
    'chat.move': (message) =>
      deps.moveChat(chatFor(message.chatId), message.pinned === true, message.index, message.group),
    'group.create': (message) =>
      void deps.groupActions.create(message.name, message.chatId, message.restore && {
        id: message.restore.id,
        index: message.restore.index,
        chatIds: Array.isArray(message.restore.chatIds) ? message.restore.chatIds : [],
      }),
    'group.rename': (message) => deps.groups.rename(message.groupId, message.name),
    'group.move': (message) => deps.groups.move(message.groupId, message.index),
    'group.delete': (message) => deps.groupActions.remove(message.groupId),
    'chat.delete': (message) => deps.deleteChat(chatFor(message.chatId)),
    'chat.read': (message) => {
      const chat = chatFor(message.chatId)
      return isUnread(chat.info) ? deps.updateChat(chat, { readAt: deps.now().toISOString() }, { later: true }) : undefined
    },
    'chat.history': (message, reply) => {
      const { chatId } = message
      const { entries } = chatFor(chatId)
      if ('after' in message) {
        const after = Number(message.after)
        const page = pageAfter(entries, after)
        return reply({ type: 'chat.history', chatId, before: page.from + page.entries.length, ...page, after })
      }
      const page = pageOf(entries, Number(message.before), message.to === undefined ? undefined : Number(message.to))
      return reply({ type: 'chat.history', chatId, before: page.from + page.entries.length, ...page })
    },
    'chat.setModel': (message) =>
      deps.setModel(
        chatFor(message.chatId),
        optionalText(message.engine),
        optionalText(message.model),
        optionalText(message.thinking),
      ),
    'chat.setPermission': (message) => {
      const chat = chatFor(message.chatId)
      const name = checkSwitch(message.name)
      deps.checkActive(chat)
      // A switch changed by hand: the chat is no longer on its profile.
      return deps.updateChat(chat, {
        [name]: typeof message.enabled === 'boolean' ? message.enabled : undefined,
        profile: undefined,
        profileNotice: undefined,
      })
    },
    'chat.setProfile': (message) => {
      const chat = chatFor(message.chatId)
      deps.checkActive(chat)
      return deps.profiles.setChatProfile(chat, message.profile)
    },
    'chat.dismissProfileNotice': (message) => deps.profiles.dismissNotice(chatFor(message.chatId)),
    'chat.setSshHosts': (message) => {
      const chat = chatFor(message.chatId)
      const hosts = message.hosts === undefined ? undefined : checkSshHosts(message.hosts)
      deps.checkActive(chat)
      return deps.updateChat(chat, { sshHosts: hosts, profile: undefined, profileNotice: undefined })
    },
    'chat.askBeforeMessaging': (message) => deps.askBeforeMessaging(chatFor(message.chatId), message.to),
    'worker.review': (message, reply) => {
      const chat = chatFor(message.chatId)
      if (typeof message.workerId !== 'string') throw new Error('Which subagent?')
      if (!isReviewAction(message.action)) throw new Error('Merge, squash, discard, keep or done')
      deps.checkActive(chat)
      return void deps.reviewWorker(chat, message.workerId, message.action).catch((error) =>
        reply({ type: 'error', message: messageOf(error) }),
      )
    },
    'chat.setSetupScript': (message) => {
      const chat = chatFor(message.chatId)
      if (chat.info.parentId !== undefined || chat.info.extension) throw new Error('Only a space has a setup script')
      if (message.script !== undefined && typeof message.script !== 'string') throw new Error('A setup script is text')
      if ((message.script?.length ?? 0) > MAX_SETUP_SCRIPT) throw new Error(`A setup script is at most ${MAX_SETUP_SCRIPT} characters`)
      deps.checkActive(chat)
      return deps.updateChat(chat, { setupScript: message.script?.trim() ? message.script : undefined })
    },
    search: (message, reply) => {
      const spaces = deps.shownChats().filter((c) => !c.info.worker)
      const hits = searchChats(
        spaces.map((c) => ({ id: c.info.id, name: c.info.name, entries: c.entries, cardText: (entry) => deps.cardText(c, entry) })),
        String(message.query ?? ''),
      )
      return reply({ type: 'search.results', id: Number(message.id), query: String(message.query ?? ''), hits })
    },
    'changes.diff': (message, reply) => {
      const chat = chatFor(message.chatId)
      const key = String(message.key ?? '')
      const diff = Number(message.diff)
      const patch = deps.changesPatch?.(chat, key, diff, String(message.name ?? 'file'))
      return reply({ type: 'changes.diffed', id: Number(message.id), chatId: message.chatId, key, diff, ...(patch === undefined ? { gone: true } : { patch }) })
    },
    find: (message, reply) => {
      const query = String(message.query ?? '')
      const found = findInChat(chatFor(message.chatId).entries, query)
      return reply({ type: 'find.results', id: Number(message.id), chatId: message.chatId, query, ...found })
    },
  } satisfies Partial<Handlers>
}

// Turns: messages, the queue, and the cards a running turn waits on.
type TurnDeps = Pick<SharedDeps, 'chatFor'> & {
  sendMessage: (chat: Chat, text: unknown, uploads: unknown, steering?: boolean, modes?: unknown, id?: string) => void
  /** A chat that can't be opened just now, though it wasn't deleted: damaged, or its extension is off or gone. */
  notOpen: (chatId: string) => { name?: string } | undefined
  /** Whether a streamed file is still staged (uploads.ts), so a refused message can hand it back. */
  uploadStaged: (id: string) => boolean
  handBacks: HandBacks
  retryFailed: (chat: Chat, entry: number) => void
  // A long chat's take a moment and give a promise (message-edits.ts); undefined when the chat was deleted meanwhile.
  deleteMessage: (chat: Chat, entry: unknown) => unknown
  editMessage: (chat: Chat, entry: unknown, text: unknown) => unknown
  undoMessage: (chat: Chat, entry: unknown, reply: Reply, undo?: unknown) => unknown
  setQueue: (chat: Chat, queue: QueuedMessage[]) => void
  editQueued: (chat: Chat, id: string, text?: string, hold?: boolean) => void
  interrupt: (chat: Chat, force: boolean) => void
  respond: (chat: Chat, requestId: string, allow: boolean, trust?: unknown, always?: unknown) => void
  answer: (chat: Chat, requestId: string, answers: unknown) => void
  /** Whether the card was answered already (another window got there first). */
  answeredAlready: (chat: Chat, requestId: string, kind: 'permission' | 'question') => boolean
}

const notOpenWords = (name?: string) => `${name ? `“${name}”` : 'That space'} can’t be opened just now`
const NOT_OPEN_DETAIL = 'Your message wasn’t sent. It waits in your message box until it opens again.'

function turnHandlers(deps: TurnDeps) {
  const { chatFor } = deps
  return {
    // A refused draft goes back to its sender, text and files, to put back in the composer; any other send that's
    // refused throws, as before.
    'chat.send': (message, reply) => {
      const id = sendIdOf(message.id)
      const take = () => {
        const chat = chatFor(message.chatId)
        if (id === undefined || !hasSend(chat, id)) deps.sendMessage(chat, message.text, message.attachments, message.steer === true, message.modes, id)
        if (id === undefined) return
        tookSend(chat, id)
        reply({ type: 'chat.accepted', chatId: chat.info.id, id })
      }
      if (message.draft !== true) return take()
      try {
        take()
      } catch (error) {
        const chatId = String(message.chatId)
        // Held while its window was offline: the window puts it in that chat's box and keeps it there (ui away-chats.ts).
        const closed = deps.notOpen(chatId)
        const detail = closed ? NOT_OPEN_DETAIL : (error as { detail?: unknown }).detail
        reply({
          type: 'chat.refused',
          chatId,
          text: typeof message.text === 'string' ? message.text : '',
          attachments: keptUploads(message.attachments, deps.uploadStaged),
          error: closed ? notOpenWords(closed.name) : messageOf(error),
          ...(typeof detail === 'string' && { detail }),
          ...(message.modes?.length && { modes: message.modes }),
          ...(id !== undefined && { id }),
        })
      }
    },
    'chat.unqueue': (message, reply) => {
      const chat = chatFor(message.chatId)
      const removed = chat.queue.find((q) => q.id === message.id)
      if (!removed) return
      // The user's own words go back to the window that asked, only once they're out of the queue (take-back.ts), and are
      // kept until it says it has them (hand-backs.ts). Nobody typed any other message, so its files just go, once it's
      // out of the queue: those of one tried again stay, as the message it copies is still in the chat.
      const { id, text, attachments: files = [] } = removed
      const giveBack = () => {
        if (!removed.byUser) return
        try {
          deps.handBacks.keep(chat, { id, text, files, confirms: message.confirms === true }, reply)
        } catch (error) {
          // A full disk: it's given back all the same, and kept in memory.
          console.error(`Kothar couldn't save what it gave back: ${messageOf(error)}`)
        }
        deps.handBacks.give(chat, id)
      }
      const dropFiles = () => {
        if (!removed.byUser && files.length) deleteCopies(unusedFiles(chat, files.map((a) => a.path)))
      }
      if (removed.steering) {
        if (!removed.takeBack || !chat.session?.unsteer) throw new Error(WITH_ENGINE)
        const over = (landed: boolean) => {
          if (landed) return deps.handBacks.drop(chat, id)
          deps.handBacks.turnOver(chat, id)
          dropFiles()
        }
        ;(chat.takenBack ??= new Map()).set(id, { ...removed, returned: giveBack, over })
        return chat.session.unsteer(id)
      }
      giveBack()
      deps.setQueue(chat, chat.queue.filter((q) => q !== removed))
      dropFiles()
    },
    'chat.handedBack': (message, reply) => {
      const chat = chatFor(message.chatId)
      const id = String(message.id)
      if (message.saved === true) deps.handBacks.saved(chat, id)
      else deps.handBacks.again(chat, id, reply)
    },
    // A save hears how it went: one that can't land (sent or removed meanwhile, from another window or the phone)
    // goes back to the window that made it, which keeps what was typed. A cancel that finds it gone has nothing to do.
    'chat.editQueued': (message, reply) => {
      const chat = chatFor(message.chatId)
      const id = String(message.id)
      const text = optionalString(message.text)
      try {
        deps.editQueued(chat, id, text, message.hold === true)
        if (text !== undefined) reply({ type: 'chat.queueEdited', chatId: chat.info.id, id })
      } catch (error) {
        if (text !== undefined || message.hold === true) reply({ type: 'chat.queueEdited', chatId: chat.info.id, id, error: messageOf(error) })
      }
    },
    'chat.deleteMessage': (message) => deps.deleteMessage(chatFor(message.chatId), message.entry),
    'chat.editMessage': (message) => deps.editMessage(chatFor(message.chatId), message.entry, message.text),
    'chat.undoMessage': (message, reply) => deps.undoMessage(chatFor(message.chatId), message.entry, reply, message.undo),
    'chat.interrupt': (message) => deps.interrupt(chatFor(message.chatId), message.force === true),
    'chat.retry': (message) => deps.retryFailed(chatFor(message.chatId), Number(message.entry)),
    // A card another window answered first: this window's click is a step behind, so it hears that, only it, and
    // nothing changes. Its card turns into the answer as the other window's broadcast lands.
    'permission.respond': (message, reply) => {
      const chat = chatFor(message.chatId)
      if (deps.answeredAlready(chat, message.requestId, 'permission')) return reply({ type: 'request.answered', chatId: chat.info.id, requestId: message.requestId })
      return deps.respond(chat, message.requestId, message.allow === true, message.trustHost, message.always)
    },
    'question.respond': (message, reply) => {
      const chat = chatFor(message.chatId)
      if (deps.answeredAlready(chat, message.requestId, 'question')) return reply({ type: 'request.answered', chatId: chat.info.id, requestId: message.requestId })
      return deps.answer(chat, message.requestId, message.answers)
    },
  } satisfies Partial<Handlers>
}

// A chat's context: its folders, files and instructions.
type ContextDeps = Pick<SharedDeps, 'chatFor'> & {
  contextItems: (chat: Chat) => ContextItem[]
  addContext: (chat: Chat, section: 'folders' | 'files', path: unknown, restore?: ContextRestore) => void
  removeContext: (chat: Chat, section: 'folders' | 'files', path: unknown) => void
  setFolderMode: (chat: Chat, path: unknown, mode: unknown) => void
  setChatGitMode: (chat: Chat, path: unknown, mode: unknown) => void
  copyChanges: (chat: Chat, path: unknown) => Promise<CopyChange[]>
  copyBack: (chat: Chat, path: unknown, files: unknown, overwrite: boolean) => Promise<number>
  writeInstructions: (text: string, base?: string) => void
  extensionsOf: (chat: Chat) => Extract<CoreMessage, { type: 'chat.extensions' }>
  unlinkInstructions: (path: unknown) => void
}

function contextHandlers(deps: ContextDeps) {
  const { chatFor } = deps
  return {
    'context.get': (message, reply) => {
      const chat = chatFor(message.chatId)
      reply({ type: 'chat.context', chatId: chat.info.id, items: withTokens(deps.contextItems(chat)) })
      return reply(deps.extensionsOf(chat))
    },
    'context.add': (message, reply) =>
      answered(message.requestId, reply, () => deps.addContext(chatFor(message.chatId), addable(message.section), message.path, message.restore)),
    'context.remove': (message) => deps.removeContext(chatFor(message.chatId), addable(message.section), message.path),
    'context.folderMode': (message) => deps.setFolderMode(chatFor(message.chatId), message.path, message.mode),
    'context.gitMode': (message) => deps.setChatGitMode(chatFor(message.chatId), message.path, message.mode),
    'context.copyChanges': (message, reply) => {
      const chat = chatFor(message.chatId)
      const answer = { type: 'context.copyChanges' as const, chatId: chat.info.id, path: String(message.path ?? '') }
      return void deps.copyChanges(chat, message.path).then(
        (changes) => reply({ ...answer, changes }),
        (error) => reply({ ...answer, changes: [], error: messageOf(error) }),
      )
    },
    'context.copyBack': (message, reply) => {
      const chat = chatFor(message.chatId)
      const answer = { type: 'context.copyChanges' as const, chatId: chat.info.id, path: String(message.path ?? '') }
      // The changes are sent again either way, so the list the user sees is never stale.
      return void deps.copyBack(chat, message.path, message.files, message.overwrite === true).then(
        async (copied) => reply({ ...answer, changes: await deps.copyChanges(chat, message.path), copied }),
        async (error) => {
          const changes = await deps.copyChanges(chat, message.path).catch(() => [])
          reply({ ...answer, changes, error: messageOf(error) })
        },
      )
    },
    'instructions.write': (message, reply) =>
      answered(message.requestId, reply, () => {
        if (typeof message.text !== 'string') throw new Error('Instructions text is missing')
        deps.writeInstructions(message.text, optionalString(message.base))
      }),
    'instructions.unlink': (message) => deps.unlinkInstructions(message.path),
  } satisfies Partial<Handlers>
}

// Import projects, and what an old agent knows.
type ImportDeps = {
  // Import projects (import-projects.ts)
  scanSetup: () => Promise<{ folders: SuggestedFolder[]; setup: DetectedSetup }>
  importSetup: (choice: SetupChoice) => Promise<SetupImported>
  // Bring what your old agent knows: its pasted answer, read (carryover.ts).
  parseCarryover: (text: string) => CarryOver
}

function importHandlers(deps: ImportDeps) {
  return {
    'projects.suggest': (_message, reply) =>
      void deps.scanSetup().then(
        ({ folders, setup }) => reply({ type: 'projects.suggested', folders, setup }),
        (error) => reply({ type: 'error', message: messageOf(error) }),
      ),
    'setup.import': (message, reply) =>
      void deps.importSetup(checkChoice(message as unknown as Record<string, unknown>)).then(
        (imported) => reply({ type: 'setup.imported', ...imported }),
        (error) => reply({ type: 'error', message: messageOf(error) }),
      ),
    'carryover.parse': (message, reply) => reply({ type: 'carryover.parsed', carryover: deps.parseCarryover(String(message.text ?? '')) }),
  } satisfies Partial<Handlers>
}

// Extensions in a chat: panels, commands, message actions, pages and waits.
type ExtensionInChatDeps = Pick<SharedDeps, 'broadcast' | 'chatFor' | 'extensionFor'> & {
  openPanel: (chat: Chat, extensionId: unknown, panelId: unknown, opened?: boolean) => void | Promise<void>
  /** A window shows a panel, or stopped showing it (panel-holds.ts), keyed by its socket's reply. */
  panelShown?: (client: Reply, chatId: string, extensionId: string, panelId: string, place: string, shown: boolean) => void
  panelOf: (chat: Chat, extensionId: unknown, panelId: unknown) => unknown
  panelAction: (chat: Chat, extensionId: unknown, panelId: unknown, action: ExtensionAction) => Promise<void>
  setSpaceValue: (extension: Extension, chat: Chat, key: string, value: unknown) => void
  runCommand: (chat: Chat, extensionId: unknown, commandId: unknown) => void
  runMessageAction: (chat: Chat, extensionId: unknown, actionId: unknown, entry: unknown) => Promise<Extract<CoreMessage, { type: 'extension.message.naming' }> | undefined>
  nameMessage: (chat: Chat, extensionId: unknown, actionId: unknown, entry: unknown, text: unknown) => Promise<void>
  renderDetail: (chat: Chat, extensionId: unknown, detailId: unknown, entry: unknown) => Promise<Extract<CoreMessage, { type: 'extension.detail' }>>
  toolFrames: Pick<ToolFrames, 'page' | 'request'>
  renderNoteView: (chat: Chat, extensionId: unknown, viewId: unknown, key: unknown) => Promise<Extract<CoreMessage, { type: 'extension.noteView' }>>
  noteViewAction: (chat: Chat, extensionId: unknown, viewId: unknown, key: unknown, action: ExtensionAction) => Promise<void>
  flipToggle: (chat: Chat, extensionId: unknown, toggleId: unknown, on: unknown, also?: boolean) => Promise<void>
  answerWait: (chat: Chat, extensionId: string, answer: ExtensionWaitAnswer) => void
}

function extensionInChatHandlers(deps: ExtensionInChatDeps) {
  const { broadcast, chatFor } = deps
  return {
    'extension.panel.get': (message, reply) => {
      const chat = chatFor(message.chatId)
      const drawn = deps.openPanel(chat, message.extension, message.panel, message.opened === true)
      // Asked for and there: this window shows it until it says it closed it, or goes away. Held under the same strings
      // extension.panel.close takes, so a close can always let go of it.
      if (typeof message.extension === 'string' && typeof message.panel === 'string') {
        deps.panelShown?.(reply, chat.info.id, message.extension, message.panel, placeOf(message.place), true)
      }
      return drawn
    },
    'extension.panel.close': (message, reply) => {
      if (typeof message.chatId !== 'string' || typeof message.extension !== 'string' || typeof message.panel !== 'string') return
      deps.panelShown?.(reply, message.chatId, message.extension, message.panel, placeOf(message.place), false)
    },
    'extension.panel.action': (message) => {
      const chat = chatFor(message.chatId)
      deps.panelOf(chat, message.extension, message.panel)
      return void deps
        .panelAction(chat, message.extension, message.panel, message.action)
        .catch((error) => broadcast({ type: 'error', message: messageOf(error) }))
    },
    'extension.space.set': (message) =>
      deps.setSpaceValue(
        deps.extensionFor(String(message.extension)),
        chatFor(message.chatId),
        String(message.key),
        message.value,
      ),
    'extension.command': (message) => deps.runCommand(chatFor(message.chatId), message.extension, message.command),
    'extension.message.action': async (message, reply) => {
      const naming = await deps.runMessageAction(chatFor(message.chatId), message.extension, message.action, message.entry)
      if (naming) reply(naming)
    },
    'extension.message.name': (message) =>
      deps.nameMessage(chatFor(message.chatId), message.extension, message.action, message.entry, message.text),
    'extension.detail.get': async (message, reply) =>
      reply(await deps.renderDetail(chatFor(message.chatId), message.extension, message.detail, message.entry)),
    'toolFrame.get': (message, reply) => {
      const chat = chatFor(message.chatId)
      const frame = String(message.frame)
      try {
        reply({ type: 'toolFrame', chatId: chat.info.id, frame, page: deps.toolFrames.page(chat, frame) })
      } catch (error) {
        reply({ type: 'toolFrame', chatId: chat.info.id, frame, error: messageOf(error) })
      }
    },
    'toolFrame.request': async (message, reply) => {
      const requestId = String(message.requestId)
      try {
        const answer = await deps.toolFrames.request(chatFor(message.chatId), String(message.frame), String(message.method), message.params, message.approved === true)
        reply({ type: 'toolFrame.reply', requestId, ...answer })
      } catch (error) {
        reply({ type: 'toolFrame.reply', requestId, error: messageOf(error) })
      }
    },
    'extension.noteView.get': async (message, reply) =>
      reply(await deps.renderNoteView(chatFor(message.chatId), message.extension, message.noteView, message.key)),
    'extension.noteView.action': (message) =>
      deps.noteViewAction(chatFor(message.chatId), message.extension, message.noteView, message.key, message.action),
    'extension.toggle': (message) => deps.flipToggle(chatFor(message.chatId), message.extension, message.toggle, message.on, message.also === true),
    'extension.wait.answer': (message) =>
      deps.answerWait(chatFor(message.chatId), String(message.extension), { button: String(message.button) }),
  } satisfies Partial<Handlers>
}

// Engines, their tools and the models they run.
type EngineDeps = {
  setEngineEnabled: (engine: string, enabled: boolean) => void
  detectEngines: () => Promise<void>
  acpAgents: { save: (agent: unknown) => Promise<unknown>; remove: (engine: string) => void }
  setMemory: (engine?: string, model?: string) => void
  engineTools: Pick<EngineTools, 'setEnabled' | 'setTool' | 'reset'>
  models: Pick<ReturnType<typeof openModels>, 'setList'>
  followModels: () => void
}

function engineHandlers(deps: EngineDeps) {
  return {
    'engine.setEnabled': (message) => deps.setEngineEnabled(String(message.engine), message.enabled === true),
    'engines.detect': () => deps.detectEngines(),
    'acpAgent.save': async (message) => {
      await deps.acpAgents.save(message.agent)
    },
    'acpAgent.remove': (message) => deps.acpAgents.remove(String(message.engine)),
    'memory.set': (message) => deps.setMemory(optionalText(message.engine), optionalText(message.model)),
    'engineTools.setEnabled': (message) => deps.engineTools.setEnabled(message.engine, message.enabled),
    'engineTools.setTool': (message) => deps.engineTools.setTool(message.engine, message.tool, message.on),
    'engineTools.reset': (message) => deps.engineTools.reset(message.engine),
    'models.setList': (message) => {
      deps.models.setList(message.role, message.models)
      return deps.followModels()
    },
  } satisfies Partial<Handlers>
}

// Kothar's other settings.
type SettingsDeps = {
  setWorkFolder: (path: unknown) => void
  setPermissionDefault: (name: unknown, enabled: boolean) => void
  setSshHostsDefault: (hosts: unknown) => void
  profiles: {
    setProfiles: (profiles: unknown) => void
    setDefault: (profile: unknown) => void
  }
  setGitMode: (mode: unknown) => void
  dismissGitModeNotice: () => void
  dismissMovedOut: (id: string) => void
  workers: Pick<Workers, 'set' | 'setInstructions'>
  corePrompts: Pick<CorePrompts, 'set'>
  // Settings → Tools and context (tool-cost.ts).
  toolCost: (chatId?: string) => ToolCost
  setAttachmentLimit: (bytes: unknown) => void
  setShowTokens: (shown: unknown) => void
  setDebugMode: (on: unknown) => void
  setSpacesSeeEachOther: (on: unknown) => void
  noteSetup: (what: unknown) => void
}

function settingsHandlers(deps: SettingsDeps) {
  return {
    'workFolder.set': (message) => {
      try {
        deps.setWorkFolder(message.path)
      } catch (error) {
        const plain = plainFsError(error, String(message.path))
        throw plain ? new Error(`${plain} Pick a folder Kothar can write to.`) : error
      }
    },
    'permission.setDefault': (message) => deps.setPermissionDefault(message.name, message.enabled === true),
    'permission.setSshHosts': (message) => deps.setSshHostsDefault(message.hosts),
    'profiles.set': (message) => deps.profiles.setProfiles(message.profiles),
    'profiles.setDefault': (message) => deps.profiles.setDefault(message.profile),
    'gitMode.set': (message) => deps.setGitMode(message.mode),
    'gitMode.dismissNotice': () => deps.dismissGitModeNotice(),
    'movedOut.dismiss': (message) => deps.dismissMovedOut(String(message.id)),
    'attachmentLimit.set': (message) => deps.setAttachmentLimit(message.bytes),
    'tokens.show': (message) => deps.setShowTokens(message.shown),
    'debugMode.set': (message) => deps.setDebugMode(message.on),
    'spacesSeeEachOther.set': (message) => deps.setSpacesSeeEachOther(message.on),
    'setup.note': (message) => deps.noteSetup(message.what),
    'workers.set': (message) => deps.workers.set({ start: message.start, limit: message.limit, ownCheckouts: message.ownCheckouts, pickModels: message.pickModels }),
    'workers.prompt.set': (message) => deps.workers.setInstructions(typeof message.text === 'string' ? message.text : undefined),
    'corePrompt.set': (message) => deps.corePrompts.set(String(message.id), typeof message.text === 'string' ? message.text : undefined),
    'toolCost.get': (message, reply) => {
      try {
        const chatId = typeof message.chatId === 'string' ? message.chatId : undefined
        reply({ type: 'toolCost', cost: deps.toolCost(chatId), ...(chatId && { for: chatId }) })
      } catch (error) {
        reply({ type: 'error', message: messageOf(error) })
      }
    },
  } satisfies Partial<Handlers>
}

// Extensions in Settings.
type ExtensionSettingsDeps = Pick<SharedDeps, 'extensionFor' | 'setExtensionEnabled' | 'setCommunityExtensions'> & {
  setExtensionValue: (extension: Extension, key: string, value: unknown) => void
  setPrompt: (extension: Extension, id: string, text: string | undefined) => void
  install: (extension: Extension) => void
  cancelInstall: (extension: Extension) => void
  setupNotNow: (extension: Extension) => void
  setupSeen: (extension: Extension) => void
  upgrade: (extension: Extension, action: UpgradeAction) => void
  /** A window has text it hasn't sent in one of the extension's views, or none any more, keyed as reportOnline's. */
  unsentText: (client: Reply, extensionId: string, unsent: boolean) => void
  settingsViewChanged: (extension: Extension) => void
  settingsViewAction: (extension: Extension, action: ExtensionAction) => Promise<void>
  marketView: (extension: Extension, item: string) => Promise<Extract<CoreMessage, { type: 'extension.marketView' }>>
  marketAction: (extension: Extension, item: string, action: ExtensionAction) => Promise<Extract<CoreMessage, { type: 'extension.marketView' }>>
  marketUninstall: (extension: Extension, item: string) => Promise<Extract<CoreMessage, { type: 'extension.marketView' }>>
  setMarketplace: (enabled: boolean) => void
}

function extensionSettingsHandlers(deps: ExtensionSettingsDeps) {
  return {
    'extension.setEnabled': (message) =>
      deps.setExtensionEnabled(deps.extensionFor(String(message.extensionId)), message.enabled === true, confirmedAsks(message.asks)),
    'extension.setValue': (message) =>
      deps.setExtensionValue(deps.extensionFor(String(message.extensionId)), String(message.key), message.value),
    'extension.prompt.set': (message) =>
      deps.setPrompt(
        deps.extensionFor(String(message.extensionId)),
        String(message.promptId),
        typeof message.text === 'string' ? message.text : undefined,
      ),
    'extension.install': (message) => deps.install(deps.extensionFor(String(message.extensionId))),
    'extension.settingsView.get': (message) => deps.settingsViewChanged(deps.extensionFor(String(message.extensionId))),
    // A window of Kothar 0.6.1 or older says it closed one (it may be another computer's); nothing follows from it.
    'extension.settingsView.close': () => {},
    'extension.settingsView.action': (message) =>
      deps.settingsViewAction(deps.extensionFor(String(message.extensionId)), message.action),
    // By its id alone: one uninstalled meanwhile has nothing left to say.
    'extension.unsent': (message, reply) => deps.unsentText(reply, String(message.extensionId), message.unsent === true),
    'extension.market.view': (message, reply) =>
      void deps.marketView(deps.extensionFor(String(message.extensionId)), String(message.item)).then(reply, (error) => reply({ type: 'error', message: messageOf(error) })),
    'extension.market.action': (message, reply) =>
      void deps.marketAction(deps.extensionFor(String(message.extensionId)), String(message.item), message.action).then(reply, (error) => reply({ type: 'error', message: messageOf(error) })),
    'extension.market.uninstall': (message, reply) =>
      void deps.marketUninstall(deps.extensionFor(String(message.extensionId)), String(message.item)).then(reply, (error) => reply({ type: 'error', message: messageOf(error) })),
    'extension.upgrade': (message) => {
      if (UPGRADE_ACTIONS.includes(message.action)) deps.upgrade(deps.extensionFor(String(message.extensionId)), message.action)
    },
    'extension.cancelInstall': (message) => deps.cancelInstall(deps.extensionFor(String(message.extensionId))),
    'extension.setup.notNow': (message) => deps.setupNotNow(deps.extensionFor(String(message.extensionId))),
    'extension.setup.seen': (message) => deps.setupSeen(deps.extensionFor(String(message.extensionId))),
    'communityExtensions.setEnabled': (message) => deps.setCommunityExtensions(message.enabled === true),
    'marketplace.setEnabled': (message) => deps.setMarketplace(message.enabled === true),
  } satisfies Partial<Handlers>
}

// Accounts.
type AccountDeps = {
  accounts: Pick<
    Accounts,
    'login' | 'addApiKey' | 'submitCode' | 'signInAgain' | 'cancelLogin' | 'use' | 'remove' | 'saveLocalModels' | 'removeLocalModels'
  >
}

function accountHandlers({ accounts }: AccountDeps) {
  return {
    'account.login': (message) =>
      accounts.login(String(message.engine), optionalText(message.provider), optionalText(message.method), message.away === true),
    'account.addApiKey': (message) =>
      accounts.addApiKey(
        String(message.engine),
        String(message.key ?? ''),
        optionalText(message.provider),
        optionalText(message.method),
      ),
    'account.code': (message) => accounts.submitCode(String(message.engine), String(message.code ?? '')),
    'account.cancelLogin': (message) => accounts.cancelLogin(String(message.engine)),
    'account.signInAgain': (message) => accounts.signInAgain(String(message.engine), String(message.accountId), message.away === true),
    'account.use': (message) => accounts.use(String(message.engine), String(message.accountId)),
    'account.remove': (message, reply) =>
      accounts.remove(String(message.engine), String(message.accountId), reply),
    'localModels.save': (message) =>
      accounts.saveLocalModels(String(message.engine), String(message.url ?? ''), optionalText(message.apiKey)),
    'localModels.remove': (message) => accounts.removeLocalModels(String(message.engine)),
  } satisfies Partial<Handlers>
}

// The Marketplace.
type MarketDeps = Pick<SharedDeps, 'extensionFor' | 'setExtensionEnabled' | 'setCommunityExtensions'> & {
  // The catalog's tools and skills were read again: the extensions filling those tabs list them.
  marketListedChanged?: () => void
  marketplaceOn: () => boolean
  // Settings → General → Advanced → Debug mode: the Marketplace lists its developer examples too.
  debugMode: () => boolean
  marketplace: Pick<Marketplace, 'listing' | 'savedListing' | 'checkedAt' | 'installed' | 'install' | 'installLocal' | 'checkLocal' | 'uninstall'>
  builtInIds: ReadonlySet<string>
  communityChanged: (id: string, confirmed?: ConfirmedUpdate) => void
  marketChanged: (kind: MarketKind) => void
  uninstallExtension: (id: string) => void
}

function marketHandlers(deps: MarketDeps) {
  const { marketplace } = deps

  // After the user confirmed (the moved-out notice's Install, a switch in Home's first welcome): installs a community
  // extension from the Marketplace and turns it on, community extensions too, as the Marketplace's Install and Turn on
  // would.
  // shown: what the question said it asks for. Without it nothing is installed: the user can't have agreed to it.
  const installAndTurnOn = (id: string, shown: unknown, reply: Reply) => {
    const kind = 'extension'
    if (!deps.marketplaceOn()) return reply({ type: 'market.installFailed', kind, id, error: MARKETPLACE_OFF })
    const asks = confirmedAsks(shown)
    if (!asks) return reply({ type: 'market.installFailed', kind, id, error: 'This window didn’t say what it asks for. Reload Kothar, then install it again.' })
    return void marketplace
      .install(kind, id, asks)
      .then(() => {
        deps.communityChanged(id)
        deps.marketChanged(kind)
        const extension = deps.extensionFor(id)
        try {
          deps.setCommunityExtensions(true)
          deps.setExtensionEnabled(extension, true, asks)
        } catch (error) {
          // Its files are in, so it isn't a failed install: it's installed and off, and the user hears why.
          reply({ type: 'error', message: `${extension.name} is installed, but couldn't be turned on: ${messageOf(error)}` })
        }
      })
      .catch((error) => reply({ type: 'market.installFailed', kind, id, error: messageOf(error) }))
  }

  // A folder whose manifest takes a core extension's id is refused; a broken manifest is the marketplace's to explain.
  const refuseBuiltInId = (path: string) => {
    const id = (() => {
      try {
        return (readJson(join(path.trim(), 'manifest.json')) as { id?: unknown }).id
      } catch {
        return undefined
      }
    })()
    if (typeof id === 'string' && deps.builtInIds.has(id)) throw new Error(`A built-in extension is already called "${id}"`)
  }

  return {
    // While the Marketplace is off it can't be browsed or installed from; uninstalling still works.
    'marketplace.list': (message, reply) => {
      const shown = (entries: MarketEntry[]) => (deps.debugMode() ? entries : entries.filter((entry) => !isExample(entry)))
      const checkedAt = () => ({ checkedAt: marketplace.checkedAt() })
      if (message.saved === true) {
        if (!deps.marketplaceOn()) return
        return void marketplace.savedListing().then(
          (entries) => entries && reply({ type: 'marketplace.catalog', entries: shown(entries), ...checkedAt(), saved: true }),
          (error) => console.error(`Couldn't read the saved Marketplace listing: ${messageOf(error)}`),
        )
      }
      if (!deps.marketplaceOn()) return reply({ type: 'marketplace.catalog', error: MARKETPLACE_OFF })
      return void marketplace.listing().then(
        (entries) => {
          reply({ type: 'marketplace.catalog', entries: shown(entries), ...checkedAt() })
          deps.marketListedChanged?.()
        },
        (error) => reply({ type: 'marketplace.catalog', error: messageOf(error) }),
      )
    },
    'market.install': (message, reply) => {
      const { kind } = message
      const id = String(message.id)
      if (!deps.marketplaceOn()) return reply({ type: 'market.installFailed', kind, id, error: MARKETPLACE_OFF })
      if (kind === 'extension' && deps.builtInIds.has(id)) {
        return reply({ type: 'market.installFailed', kind, id, error: `A built-in extension is already called "${id}"` })
      }
      // The Marketplace's Install, after the user confirmed: installs it and turns it on, as setup's suggestions do. For
      // one that's installed it counts for nothing: an update stays on only as what the user confirmed (confirmed).
      const update = marketplace.installed().some((item) => item.kind === kind && item.id === id)
      if (kind === 'extension' && message.turnOn === true && !update) return installAndTurnOn(id, message.asks, reply)
      return void marketplace
        .install(kind, id)
        .then(() => {
          try {
            if (kind === 'extension') deps.communityChanged(id, confirmedUpdate(message.confirmed))
          } finally {
            // Its files are in, even if it couldn't be turned off just now (one of its chats is running).
            deps.marketChanged(kind)
          }
        })
        .catch((error) => reply({ type: 'market.installFailed', kind, id, error: messageOf(error) }))
    },
    // Install on the notice that an extension is now in the Marketplace (moved-out.ts), after the user confirmed it:
    // installs it and turns it on, community extensions too, as the Marketplace's Install and Turn on would. It has
    // the settings and files it had.
    'movedOut.install': (message, reply) => {
      const id = String(message.id)
      if (!MOVED_OUT.some((moved) => moved.id === id)) return reply({ type: 'market.installFailed', kind: 'extension', id, error: `"${id}" didn't leave Kothar` })
      installAndTurnOn(id, message.asks, reply)
    },
    // A switch in Home's first welcome, after the user confirmed: only the few Kothar suggests (SUGGESTED_EXTENSIONS),
    // installed and turned on the same way.
    'market.installSuggested': (message, reply) => {
      const id = String(message.id)
      if (!SUGGESTED_EXTENSIONS.some((s) => s.id === id)) return reply({ type: 'market.installFailed', kind: 'extension', id, error: `"${id}" isn't one Kothar suggests` })
      installAndTurnOn(id, message.asks, reply)
    },
    'market.checkLocal': (message, reply) => {
      const path = String(message.path ?? '')
      if (!deps.marketplaceOn()) return reply({ type: 'market.localChecked', path, error: MARKETPLACE_OFF })
      try {
        refuseBuiltInId(path)
        return reply({ type: 'market.localChecked', path, ...marketplace.checkLocal(path) })
      } catch (error) {
        return reply({ type: 'market.localChecked', path, error: messageOf(error) })
      }
    },
    'market.installLocal': (message, reply) => {
      const path = String(message.path ?? '')
      if (!deps.marketplaceOn()) return reply({ type: 'market.localFailed', path, error: MARKETPLACE_OFF })
      let result: ReturnType<typeof marketplace.installLocal>
      try {
        refuseBuiltInId(path)
        result = marketplace.installLocal(path)
      } catch (error) {
        return reply({ type: 'market.localFailed', path, error: messageOf(error) })
      }
      const { kind, ids } = result
      if (kind === 'extension') deps.communityChanged(ids[0]!)
      deps.marketChanged(kind)
      return reply({ type: 'market.localInstalled', path, kind, ids })
    },
    'market.uninstall': (message) => {
      if (message.kind === 'extension') deps.uninstallExtension(String(message.id))
      else marketplace.uninstall(message.kind, message.id)
      return deps.marketChanged(message.kind)
    },
  } satisfies Partial<Handlers>
}

// The computer: opening files and folders, and the apps they open with.
type ComputerDeps = Pick<SharedDeps, 'chatFor'> & {
  setTerminal: (terminal: unknown) => void
  openFileIn: (chat: Chat, file: ExtensionFileSpot) => Promise<{ extension: string; panel: string } | undefined>
  reveal: (path: unknown) => Promise<void>
  terminalFor: (chat: Chat, path: unknown) => Promise<void>
  fileLinks: ReturnType<typeof openFileLinks>
  setEditor: (editor: unknown, command?: unknown) => void
  setOpenWith: (row: unknown, app: unknown) => void
  chooseOpenWith: (row: unknown) => Promise<void>
  addOpenWithType: (ext: unknown) => void
  renameOpenWithType: (from: unknown, to: unknown) => void
  removeOpenWithType: (ext: unknown) => void
}

function computerHandlers(deps: ComputerDeps) {
  const { chatFor } = deps
  return {
    // Show in Finder, from an extension's view (a text with reveal). Refused paths come back as an error.
    reveal: (message, reply) =>
      void deps.reveal(message.path).catch((error) => reply({ type: 'error', message: messageOf(error) })),
    'terminal.open': (message, reply) => {
      const chat = chatFor(message.chatId)
      const path = String(message.path ?? '')
      return void deps.terminalFor(chat, message.path).then(
        () => reply({ type: 'terminal.result', chatId: chat.info.id, path }),
        (error) => reply({ type: 'terminal.result', chatId: chat.info.id, path, error: messageOf(error) }),
      )
    },
    'files.check': (message, reply) => {
      const chat = chatFor(message.chatId)
      const { paths, outside } = deps.fileLinks.check(chat, message.paths)
      return reply({ type: 'files.checked', chatId: chat.info.id, paths, ...(outside.length > 0 && { outside }) })
    },
    'file.open': (message, reply) => {
      const chat = chatFor(message.chatId)
      if (message.in === 'viewer') {
        return void (async () => {
          const path = deps.fileLinks.checked(chat, message.path)
          const line = wholeFrom1(message.line)
          const col = line === undefined ? undefined : wholeFrom1(message.col)
          const shown = await deps.openFileIn(chat, { path, ...(line !== undefined && { line }), ...(col !== undefined && { col }) })
          if (shown) return reply({ type: 'file.shown', chatId: chat.info.id, ...shown })
          await deps.fileLinks.openFile(chat, message.path, message.line, message.col)
        })().catch((error) => reply({ type: 'error', message: messageOf(error) }))
      }
      const opened =
        message.in === 'terminal'
          ? deps.fileLinks.openTerminalAtFile(chat, message.path)
          : message.in === 'finder'
            ? deps.fileLinks.revealFile(chat, message.path)
            : deps.fileLinks.openFile(chat, message.path, message.line, message.col, message.in === 'app' ? 'default' : undefined, message.outside === true)
      return void opened.catch((error) => reply({ type: 'error', message: messageOf(error) }))
    },
    'terminal.set': (message) => deps.setTerminal(message.terminal),
    'editor.set': (message) => deps.setEditor(message.editor, message.command),
    'openWith.set': (message) => deps.setOpenWith(message.row, message.app),
    // macOS's chooser waits on the user, so the reply doesn't: a failure comes back as an error toast.
    'openWith.choose': (message, reply) =>
      void deps.chooseOpenWith(message.row).catch((error) => reply({ type: 'error', message: messageOf(error) })),
    'openWith.add': (message) => deps.addOpenWithType(message.ext),
    'openWith.rename': (message) => deps.renameOpenWithType(message.from, message.to),
    'openWith.remove': (message) => deps.removeOpenWithType(message.ext),
  } satisfies Partial<Handlers>
}

// The window and the app itself.
type AppDeps = {
  /** A window's navigator.onLine (connectivity.ts), keyed by its socket's reply, which the server keeps per socket. */
  reportOnline?: (client: Reply, online: boolean) => void
  isQuitting: () => boolean
  /** Restarts Kothar; without it, the user restarts it themselves. */
  restart?: () => void
  /** Debug mode's scroll recorder: keeps a chat's batch of lines in its folder (scroll-debug.ts). */
  scrollDebug: (chatId: unknown, lines: unknown) => void
}

function appHandlers(deps: AppDeps) {
  return {
    'connectivity.report': (message, reply) => void deps.reportOnline?.(reply, message.online === true),
    'app.restart': () => {
      if (!deps.restart) throw new Error('This Kothar can\'t restart itself. Stop it and start it again.')
      if (deps.isQuitting()) return
      return deps.restart()
    },
    'debug.scroll': (message) => deps.scrollDebug(message.chatId, message.lines),
  } satisfies Partial<Handlers>
}

/** What the core passes in: every group's deps. */
export type ProtocolDeps = ChatDeps &
  TurnDeps &
  ContextDeps &
  ImportDeps &
  ExtensionInChatDeps &
  EngineDeps &
  SettingsDeps &
  ExtensionSettingsDeps &
  AccountDeps &
  MarketDeps &
  ComputerDeps &
  AppDeps

export function openProtocol(deps: ProtocolDeps) {
  // A new message goes in one group, which says what it needs.
  const handlers = {
    ...chatHandlers(deps),
    ...turnHandlers(deps),
    ...contextHandlers(deps),
    ...importHandlers(deps),
    ...extensionInChatHandlers(deps),
    ...engineHandlers(deps),
    ...settingsHandlers(deps),
    ...extensionSettingsHandlers(deps),
    ...accountHandlers(deps),
    ...marketHandlers(deps),
    ...computerHandlers(deps),
    ...appHandlers(deps),
  } satisfies Handlers

  type Handled = ReturnType<(typeof handlers)[keyof typeof handlers]>

  return (message: ClientMessage, reply: Reply): Handled => {
    const { type } = message
    if (typeof type !== 'string' || !Object.hasOwn(handlers, type)) {
      throw new Error(`Unknown message type "${(message as { type: unknown }).type}"`)
    }
    const handler = handlers[type] as (message: ClientMessage, reply: Reply) => Handled
    return handler(message, reply)
  }
}

const wholeFrom1 = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined)
// The files of a refused message that can be sent again: inline ones, and streamed ones still staged.
function keptUploads(attachments: unknown, staged: (id: string) => boolean): Upload[] {
  if (!Array.isArray(attachments)) return []
  return attachments.flatMap((a: Record<string, unknown> | undefined): Upload[] => {
    const { name, mimeType, base64, uploadId, size } = a ?? {}
    if (typeof name !== 'string' || typeof mimeType !== 'string') return []
    if (typeof base64 === 'string') return [{ name, mimeType, base64 }]
    if (typeof uploadId === 'string' && staged(uploadId)) return [{ name, mimeType, uploadId, size: typeof size === 'number' ? size : 0 }]
    return []
  })
}

// Where a window shows a panel (shared.ts PanelPlace); '' for a window from before places, so it holds one as before.
const placeOf = (value: unknown): string => (PANEL_PLACES as readonly unknown[]).includes(value) ? (value as string) : ''
const optionalText = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
const optionalString = (value: unknown) => (typeof value === 'string' ? value : undefined)

// With a requestId, the sender hears context.reply (done, or the error) instead of a thrown global error.
function answered(requestId: unknown, reply: Reply, run: () => void) {
  if (typeof requestId !== 'string' || !requestId) return run()
  try {
    run()
  } catch (error) {
    const current = error instanceof AgentsChanged ? { current: error.current } : {}
    return reply({ type: 'context.reply', requestId, error: messageOf(error), ...current })
  }
  reply({ type: 'context.reply', requestId })
}

const addable = (section: unknown) => {
  if (section !== 'folders' && section !== 'files') {
    throw new Error(`Only folders and files can be added, not "${section}"`)
  }
  return section
}

// What the Marketplace's handlers answer while its switch is off.
const MARKETPLACE_OFF = 'The Marketplace is off. Turn it on in Settings → Marketplace.'
