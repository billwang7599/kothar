import { readFileSync } from 'node:fs'
import type { ChatSummary, Extension } from '@kothar/extension-api'
import { type NewSpace, plannedSpace, spaceAsk } from './new-space.ts'

/** The guide that ships with this version of Kothar, beside this file (staged with it for the desktop app). */
export const GUIDE_URL = new URL('./guide.md', import.meta.url)
export const GUIDE_TOOL = 'kothar_guide'

// The leads of spaces, not subagents: those work on one task.
const inSpace = (caller: ChatSummary) => !caller.worker

// Its id is from when it owned the Home chat. It stays: a copy of the old one from the Marketplace is kept out by it
// (the core's moved-out.ts), and what the user changed of its tools is saved under it.
const home: Extension = {
  id: 'home',
  name: 'Spaces and guide',
  summary: 'Agents can make spaces and look up how Kothar works',
  docs: 'https://kothar.sh/docs/spaces/#general',
  description: 'Lets the agent in any space make a new space, once you say yes, and read Kothar’s guide to answer how it works.',
  enabledByDefault: true,
  // Part of Kothar, not an add-on, but still written on the public API.
  alwaysOn: true,
  tools: [
    {
      name: 'create_chat',
      description:
        'Make a space: a chat of its own for a project or ongoing work. folders and files (absolute, existing) go in ' +
        'its context; prompt starts it. The user sees all of it and says yes first. Returns its id.',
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
      offered: inSpace,
      // Nothing is made or sent before the user's yes: what the agent reads (a web page, say) may be what asked for the space.
      async run(input, { caller, host, signal }) {
        const planned = plannedSpace(input as NewSpace)
        const permissions = host.newSpacePermissions!()
        const { allow } = await host.requestPermission(caller.id, spaceAsk(planned, permissions), { userOnly: true })
        // Stopped while it waited: a yes that comes as the turn winds down makes nothing.
        signal?.throwIfAborted()
        if (!allow) return `The user said no: the space "${planned.name}" was not made. Don't try again unless they ask for it.`
        planned.checkUnchanged()
        const now = host.newSpacePermissions!()
        if (now.name !== permissions.name || now.about !== permissions.about)
          throw new Error(`What new spaces may do changed (now ${now.name}) while the user was asked, so no space was made. Ask again if it's still wanted.`)
        const { name, folders, files, engine, prompt } = planned
        const chat = host.createChat({ name, folders, files, engine })
        if (prompt) host.send(chat.id, prompt)
        return { chatId: chat.id }
      },
    },
    {
      name: GUIDE_TOOL,
      description:
        'Kothar’s own guide, for the version the user runs. Read it before answering how to use Kothar or how any of it ' +
        'works, and trust it over what you remember. Not covered: say so and point to https://kothar.sh/docs/.',
      inputSchema: { type: 'object', properties: {} },
      offered: inSpace,
      run: () => readFileSync(GUIDE_URL, 'utf8'),
    },
  ],
}

export default home
