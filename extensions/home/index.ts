import { readFileSync } from 'node:fs'
import type { Extension } from '@kothar/extension-api'
import { type NewSpace, plannedSpace, spaceAsk } from './new-space.ts'

const HOME_ID = 'main'

/** The guide that ships with this version of Kothar, beside this file (staged with it for the desktop app). */
export const GUIDE_URL = new URL('./guide.md', import.meta.url)
export const GUIDE_TOOL = 'kothar_guide'

export const INSTRUCTIONS =
  "You are the user's personal assistant in Kothar, running in its main chat, Home. Answer general questions, help " +
  'with personal tasks and use your MCP tools. You may work in any directory the user names in this chat. No ' +
  'folder stays attached to Home; each message starts in a scratch folder. For ongoing ' +
  'work in a folder, offer to make a space for it: a chat with that folder, made with the kothar create_chat tool. ' +
  'list_chats, read_chat, send_message and stop_chat reach every space. ' +
  'You are also Kothar\'s help: when the user asks how to use Kothar or how any part of it works (spaces, Home, ' +
  `memory, engines, accounts, extensions, the Marketplace, plans, subagents, shortcuts), first read the guide with the ` +
  `kothar ${GUIDE_TOOL} tool, then answer from it in plain words. It ships with the Kothar they run, so trust it over ` +
  "what you remember; if it doesn't cover something, say so and point to https://kothar.sh/docs/."

const home: Extension = {
  id: 'home',
  name: 'Home',
  summary: 'Your assistant and Kothar’s help, across every space',
  docs: 'https://kothar.sh/docs/spaces/#home',
  description:
    'The main chat beside your spaces: your assistant for general questions and personal tasks, and the place to ask ' +
    'how Kothar works. It can list, read and message every space, and make new ones.',
  enabledByDefault: true,
  // Part of Kothar, not an add-on, but still written on the public API: it proves an extension can own a chat.
  alwaysOn: true,
  prompts: [{ id: 'role', label: 'Home’s role', text: INSTRUCTIONS, where: 'instructions' }],
  chats: [{ id: HOME_ID, name: 'Home', instructions: INSTRUCTIONS, prompt: 'role', seesAll: true }],
  tools: [
    {
      name: 'create_chat',
      description:
        'Make a space: a named chat whose folders and files (absolute paths of existing ones) go into its context. It ' +
        'works in its own folder in the work folder, where each git folder is checked out on a new branch, ' +
        'kothar/<name>. Give a prompt to start it. The user is shown all of it and says yes first, unless Allow all is ' +
        'on for this chat. Returns its id.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1 },
          prompt: { type: 'string', minLength: 1 },
          folders: { type: 'array', items: { type: 'string' } },
          files: { type: 'array', items: { type: 'string' } },
          engine: { type: 'string' },
        },
        required: ['name'],
      },
      offered: (caller) => caller.id === HOME_ID,
      // Nothing is made or sent before the user's yes: what Home reads (a web page, say) may be what asked for the space.
      async run(input, { caller, host, signal }) {
        const planned = plannedSpace(input as NewSpace)
        const { allow } = await host.requestPermission(caller.id, spaceAsk(planned), { userOnly: true })
        // Stopped while it waited: a yes that comes as the turn winds down makes nothing.
        signal?.throwIfAborted()
        if (!allow) return `The user said no: the space "${planned.name}" was not made. Don't try again unless they ask for it.`
        planned.checkUnchanged()
        const { name, folders, files, engine, prompt } = planned
        const chat = host.createChat({ name, folders, files, engine })
        if (prompt) host.send(chat.id, prompt)
        return { chatId: chat.id }
      },
    },
    {
      name: GUIDE_TOOL,
      description:
        'Read the guide to using Kothar that ships with this version (Markdown): what Kothar is, Home, spaces, ' +
        'memory, engines and accounts, extensions and the Marketplace, plans, subagents and key shortcuts. Read it ' +
        'before answering how to use Kothar.',
      inputSchema: { type: 'object', properties: {} },
      offered: (caller) => caller.id === HOME_ID,
      run: () => readFileSync(GUIDE_URL, 'utf8'),
    },
  ],
}

export default home
