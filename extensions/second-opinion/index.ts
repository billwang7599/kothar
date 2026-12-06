import type { ChatDetail, ChatSummary, Extension, ExtensionHost, ExtensionPrompt } from '@kothar/extension-api'

// Second opinion: a subagent on another engine reviews a finished change or answer, and reports back like any
// subagent. It runs on the Review model list (Settings → Models), on the first model there whose engine isn't the
// asking chat's (NewChatSpec.avoidEngine); only when none is does it run on the same engine, and says so. Its turns are
// read only (turnOptions), so it reviews and never edits.

export const ROLE = 'review'
export const TOOL = 'second_opinion'
export const COMMAND = 'second-opinion'
// Before reviewers were marked in their own chat folders: the list of them, in the extension's own storage.
const REVIEWERS = 'reviewers.json'
// The mark in a reviewer's chat folder.
const REVIEWER_MARK = 'second-opinion/reviewer.json'
const NAME = 'Second opinion'

export const LAST_TURN = 'the last turn in this chat: the user’s latest message and the reply to it, with any changes it made'

export const PROMPTS: ExtensionPrompt[] = [
  {
    id: 'reviewer',
    label: 'What the reviewer is asked',
    where: 'message',
    description: 'The reviewer subagent’s task. {what} is what to review; {focus} is the line about what to look at, if one was given.',
    text:
      'You are giving a second opinion, as a reviewer on a different model from the one that did the work. Your view of ' +
      'the chat above (as it was when you started) shows what was asked and done.\n\n' +
      'Review: {what}{focus}\n\n' +
      'This turn is read only: read the files, diffs and output you need, but don’t change anything. Reply with a one-line ' +
      'verdict (looks right, or has problems), then the problems you found, most serious first, each with where it is ' +
      '(file:line when there is one) and why it matters, then anything you would do differently. If it looks right, ' +
      'say so plainly; don’t invent problems.',
  },
  {
    id: 'read-only-reason',
    label: 'Told the reviewer when it tries to change something',
    where: 'message',
    text: 'You are reviewing for a second opinion: this turn is read only. Report what you find instead of changing it.',
  },
]

const promptOf = (host: ExtensionHost, id: string) =>
  typeof host.prompt === 'function' ? host.prompt(id) : PROMPTS.find((p) => p.id === id)!.text

/** The reviewer's task: the prompt with what to review and the focus filled in. */
export function reviewTask(template: string, what: string, focus?: string): string {
  const about = focus?.trim() ? `\nFocus on: ${focus.trim()}` : ''
  return template.replaceAll('{what}', what.trim()).replaceAll('{focus}', about)
}

// The reviewer chats this extension started, so their turns stay read only: a mark in each reviewer's own chat folder
// (host.chatStorage), which goes with the chat. Reviewers marked before that are in the extension's own REVIEWERS list,
// read until they're gone.
const reviewers = (host: ExtensionHost) => {
  const legacy = (): string[] => {
    try {
      const ids = JSON.parse(host.storage.read(REVIEWERS) ?? '[]') as unknown
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  }
  const marked = (id: string) => {
    try {
      return host.chatStorage(id).read(REVIEWER_MARK) !== undefined
    } catch {
      return false
    }
  }
  return {
    has: (id: string) => marked(id) || legacy().includes(id),
    add: (id: string) => host.chatStorage(id).write(REVIEWER_MARK, '{}\n'),
    drop(id: string) {
      const ids = legacy()
      if (!ids.includes(id)) return
      const rest = ids.filter((known) => known !== id)
      if (rest.length) host.storage.write(REVIEWERS, JSON.stringify(rest))
      else host.storage.remove(REVIEWERS)
    },
  }
}

/** Starts a reviewer below the chat; what the asker is told about it. */
export function startReview(host: ExtensionHost, chat: ChatSummary, what: string, focus?: string) {
  if (!what.trim()) throw new Error('Say what to review.')
  const task = reviewTask(promptOf(host, 'reviewer'), what, focus)
  // Its task goes once it's known as a reviewer, so its first turn is read only too.
  const { id } = host.createChat({ parentId: chat.id, name: NAME, role: ROLE, avoidEngine: chat.engine, checkout: 'shared' })
  reviewers(host).add(id)
  host.send(id, task)
  const started = host.chat(id)
  const engine = started?.runEngine ?? started?.engine ?? chat.engine
  const on = started?.model ? `${engine} · ${started.model}` : engine
  const sameEngine = engine === chat.engine
  return {
    chatId: id,
    engine,
    ...(started?.model && { model: started.model }),
    sameEngine,
    message: sameEngine
      ? `Started a second opinion (${id}) on ${on}, the same engine as this chat: no model in the Review list ` +
        '(Settings → Models) runs on another engine. Its report comes back to you as a message; don’t poll it.'
      : `Started a second opinion (${id}) on ${on}. Its report comes back to you as a message; don’t poll it.`,
  }
}

const userChat = (chat: ChatSummary & { worker?: boolean }) => !chat.worker

const hasReply = (host: ExtensionHost, chat: ChatDetail) => host.messages(chat.id).some((m) => m.kind === 'talk')

export function createSecondOpinion(): Extension {
  return {
    id: 'second-opinion',
    name: 'Second opinion',
    summary: 'A second AI checks the work',
    docs: 'https://kothar.sh/docs/extensions/#second-opinion',
    description:
      'A reviewer on a different engine checks a finished change or answer and reports back, like any subagent. Ask the ' +
      'agent for a second opinion, or use Get a second opinion in the command palette. Pick its models in Settings → ' +
      'Models → Review.',
    enabledByDefault: false,
    modelRoles: [{ id: ROLE, label: 'Review', description: 'Second opinions. The first model on another engine than the chat’s is used.' }],
    prompts: PROMPTS,

    tools: [
      {
        name: TOOL,
        description:
          'Get a second opinion: a read-only reviewer on a different engine checks a finished change or answer and ' +
          'reports back to you as a subagent does, so don’t poll it. Use it when the user asks for a second opinion or ' +
          'review, or before calling risky work done. Say what to review (a change, a file, an answer) and, if useful, ' +
          'what to focus on. When the report comes, tell the user what it found and what you’ll do about it.',
        inputSchema: {
          type: 'object',
          properties: {
            what: { type: 'string', description: 'What to review: the change, files, branch or answer, in a sentence or two.' },
            focus: { type: 'string', description: 'Optional: what to look at hardest, such as correctness, security or tests.' },
          },
          required: ['what'],
        },
        offered: userChat,
        run(input, { caller, host }) {
          const what = typeof input.what === 'string' ? input.what : ''
          const focus = typeof input.focus === 'string' ? input.focus : undefined
          return startReview(host, caller, what, focus).message
        },
      },
    ],

    commands: [
      {
        id: COMMAND,
        label: 'Get a second opinion',
        hint: 'Another engine checks the last reply',
        shown: (chat) => userChat(chat),
        run(chat, { host }) {
          if (!hasReply(host, chat)) throw new Error('There’s no reply in this chat to review yet.')
          startReview(host, chat, LAST_TURN)
        },
      },
    ],

    turnOptions(chat, { host }) {
      if (!chat.worker || !reviewers(host).has(chat.id)) return undefined
      return { readOnly: true, reason: promptOf(host, 'read-only-reason') }
    },

    onChatRemoved(chat, { host }) {
      reviewers(host).drop(chat.id)
    },
  }
}

export default createSecondOpinion()
