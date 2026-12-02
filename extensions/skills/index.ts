import { readFileSync, statSync } from 'node:fs'
import type { Extension, ExtensionAction, ExtensionContext, ExtensionHost, ExtensionMarketItem, ExtensionView } from '@kothar/extension-api'
import { mergedSkills, type CatalogSkill } from './catalog.ts'
import { createLibrary, type ImportResult, type InvalidSkill, type Library, type Skill } from './library.ts'
import { parseSkill, skillId } from './skill-md.ts'
import { engineSources, importAny, importEngine, importGitHub, ON_FROM_INTERNET, type Fetch } from './sources.ts'

// Skills, in the open Agent Skills format: a folder with a SKILL.md (name and description in its front matter, then
// instructions) and any files it bundles. Kothar keeps its own library of them and gives them to every engine the same
// way, never through an engine's own skill loading (engines start clean): each session's instructions list the skills
// that are on, one line each, and the agent reads a skill's SKILL.md and files with read_skill and read_skill_file
// when a task fits it. The Skills tab (in the Marketplace's window, open whether or not its switch is on) lists, writes and imports them.

// How much of the library goes into instructions, so the index stays small.
export const MAX_INDEXED = 100
export const MAX_INDEX_DESCRIPTION = 200
// The most of one file read_skill_file returns.
export const MAX_READ = 200 * 1024
// The most of a SKILL.md a skill's pane shows.
export const MAX_SHOWN = 20_000

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

// What comes before the list of skills in each session's instructions (the prompt "index").
export const INDEX_INTRO = [
  "Skills: the user's saved instructions for particular kinds of task. When a task fits one, call read_skill with its",
  'name before starting and follow it; read_skill_file reads a file it mentions. Run a script it bundles with an',
  'ordinary shell command, at the path read_skill gives.',
].join('\n')

export function skillIndex(skills: Skill[], intro = INDEX_INTRO) {
  const on = skills.filter((skill) => skill.on)
  if (!on.length) return undefined
  const lines = on.slice(0, MAX_INDEXED).map((skill) => `- ${skill.id}: ${cut(skill.description, MAX_INDEX_DESCRIPTION)}`)
  if (on.length > MAX_INDEXED) lines.push(`- …and ${on.length - MAX_INDEXED} more; read_skill with no match lists them all.`)
  return [intro, ...lines].join('\n')
}

// One of this extension's prompts as the user left it in Settings (host.prompt), else its default, as with a host
// that has no prompts (a test's).
const promptOf = (host: { prompt?: (id: string) => string } | undefined, id: string, fallback: string) =>
  typeof host?.prompt === 'function' ? host.prompt(id) : fallback


// Where a skill written with Add skill → Write a new skill came from.
export const WRITTEN = 'Written in Kothar'

// The Skills tab's Add skill pane: its item, which no skill's id can be (ids are letters, digits and dashes).
export const ADD_ITEM = '+add'

// A short word for where a skill came from, for its badge: the engine's name, or GitHub, Folder, File, Agent, By hand.
export function sourceBadge(source: string) {
  for (const word of ['GitHub', 'Folder', 'File']) if (source.startsWith(`${word} `)) return word
  if (source.startsWith('Made by an agent')) return 'Agent'
  if (source === 'Added by hand') return 'By hand'
  if (source === WRITTEN) return 'Yours'
  return source
}

const looksBinary = (data: Buffer) => data.subarray(0, 8000).includes(0)

/** A skill's whole SKILL.md instructions, to edit, or undefined if unreadable. */
function fullBody(dir: string): string | undefined {
  try {
    const parsed = parseSkill(readFileSync(`${dir}/SKILL.md`, 'utf8'))
    return 'error' in parsed ? undefined : parsed.body.replace(/^\n+/, '').replace(/\s+$/, '')
  } catch {
    return undefined
  }
}

/** A skill's SKILL.md instructions (its text after the front matter), cut at MAX_SHOWN, or undefined if unreadable. */
export function skillBody(dir: string): string | undefined {
  try {
    const parsed = parseSkill(readFileSync(`${dir}/SKILL.md`, 'utf8'))
    if ('error' in parsed) return undefined
    const body = parsed.body.trim()
    return body.length > MAX_SHOWN ? `${body.slice(0, MAX_SHOWN)}\n\n…` : body
  } catch {
    return undefined
  }
}

// The skill picked with / at the start of a paragraph: its name, then a space, a new line or the end. Mode prefixes
// (the composer's modes) come before the user's own text, so it isn't always the message's first line.
const PICKED = /(^|\n\n)\/([a-z0-9][a-z0-9-]{0,63})(?=\s|$)/

/**
 * The message with a picked skill's SKILL.md in place of its /name, cut at MAX_READ, so the agent follows it on any
 * engine without a read_skill call. A name that isn't a skill that's on (a path such as /usr/bin) leaves it as typed.
 */
export function withPickedSkill(text: string, library: Pick<Library, 'get'>) {
  const match = PICKED.exec(text)
  const skill = match && library.get(match[2]!)
  if (!match || !skill?.on) return text
  let md: string
  try {
    md = readFileSync(`${skill.dir}/SKILL.md`, 'utf8')
  } catch {
    return text
  }
  const cutMd = md.length > MAX_READ ? `${md.slice(0, MAX_READ)}\n\n[cut at ${MAX_READ} characters; read_skill reads it all]` : md
  const block = [
    `[The user picked the skill "${skill.id}" for this message. Follow it. Its SKILL.md, from ${skill.dir}, is below; read_skill_file reads a file it mentions.]`,
    cutMd.trim(),
    `[End of the skill "${skill.id}". The user's message follows.]`,
  ].join('\n\n')
  const start = match.index + match[1]!.length
  const rest = text.slice(start + match[2]!.length + 1).replace(/^[ \t]+/, '')
  return `${text.slice(0, start)}${block}${rest ? `\n\n${rest}` : ''}`
}

/** A listed skill's folder on GitHub, at its pinned commit if it has one, as importGitHub reads it. */
export const gitHubUrl = (listing: CatalogSkill) =>
  listing.path || listing.ref ? `https://github.com/${listing.repo}/tree/${listing.ref ?? 'HEAD'}${listing.path ? `/${listing.path}` : ''}` : `https://github.com/${listing.repo}`

/** A listed skill's SKILL.md instructions from GitHub, cut at MAX_SHOWN, or why they couldn't be read. */
export async function readListedSkill(fetch: Fetch, listing: CatalogSkill): Promise<{ text: string } | { error: string }> {
  const url = `https://raw.githubusercontent.com/${listing.repo}/${listing.ref ?? 'HEAD'}/${listing.path ? `${listing.path}/` : ''}SKILL.md`
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) return { error: `GitHub answered ${response.status}` }
    const parsed = parseSkill((await response.text()).slice(0, MAX_READ))
    if ('error' in parsed) return { error: parsed.error }
    const body = parsed.body.trim()
    return { text: body.length > MAX_SHOWN ? `${body.slice(0, MAX_SHOWN)}\n\n…` : body }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** A bundled skill's licence, pinned commit and when Kothar checked it, in one line. */
export const provenance = (listing: CatalogSkill) =>
  [
    listing.licence && `${listing.licence} licence`,
    listing.ref && `pinned to ${listing.ref.slice(0, 7)}`,
    listing.checked && `checked by Kothar ${listing.checked}`,
  ]
    .filter(Boolean)
    .join(' · ')
    .replace(/^./, (c) => c.toUpperCase())

// home: the user's home folder, where engines keep their skills; host.home unless a test passes its own.
// bundled: the skills the Skills tab offers without the Marketplace's catalog; catalog.json's unless a test passes its own.
export type SkillsOptions = { home?: string; env?: Record<string, string | undefined>; fetch?: Fetch; bundled?: CatalogSkill[] }

/** A path under the home folder as ~/…, so a card shows where it is without the user's name. */
export const homePath = (path: string, home: string) => (path === home ? '~' : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

/** A folder's path, shortened, with the full one on hover and Show in Finder by the full one. */
const folderRow = (dir: string, home: string, tone?: 'faint'): ExtensionView => ({
  type: 'row',
  children: [
    { type: 'text', text: homePath(dir, home), mono: true, small: true, hint: dir, ...(tone && { tone }) },
    { type: 'button', label: 'Show in Finder', variant: 'ghost', action: { name: 'reveal', value: dir } },
  ],
})

export function createSkillsExtension(options: SkillsOptions = {}): Extension {
  const homeOf = (host: ExtensionHost) => options.home ?? host.home
  const env = options.env ?? process.env
  const fetcher: Fetch = options.fetch ?? ((url, init) => fetch(url, init))
  // While Kothar runs: the last import's outcome, and one running.
  let last: ImportResult | { error: string } | undefined
  let busy: string | undefined
  // The skill whose SKILL.md is open to edit, why the last save of a form failed, and a count that starts the Write
  // form over once a skill is saved.
  let editing: string | undefined
  let failed: { form: 'write' | 'edit'; error: string; field?: string } | undefined
  let written = 0
  // The Marketplace catalog's skills, as last listed, and each one's SKILL.md as read to show before installing.
  let listed: CatalogSkill[] = []
  const previews = new Map<string, Promise<{ text: string } | { error: string }>>()
  const previewOf = (listing: CatalogSkill) => {
    const key = `${listing.repo}@${listing.ref ?? 'HEAD'}/${listing.path ?? ''}`
    let preview = previews.get(key)
    if (!preview) {
      preview = readListedSkill(fetcher, listing)
      previews.set(key, preview)
      // A failure isn't kept, so opening it again asks again.
      void preview.then((read) => 'error' in read && previews.delete(key))
    }
    return preview
  }
  // One library per storage folder (a test may start more than one core).
  const libraries = new Map<string, Library>()
  const libraryOf = (host: ExtensionHost) => {
    let library = libraries.get(host.storage.dir)
    if (!library) libraries.set(host.storage.dir, (library = createLibrary(host.storage)))
    return library
  }

  const runImport = async (context: ExtensionContext, label: string, work: () => ImportResult | Promise<ImportResult>) => {
    if (busy) throw new Error(`Still importing ${busy}`)
    busy = label
    context.host.refresh()
    try {
      last = await work()
    } catch (error) {
      last = { error: error instanceof Error ? error.message : String(error) }
    } finally {
      busy = undefined
    }
  }

  const named = (library: Library, input: Record<string, unknown>) => {
    const name = String(input.name ?? '').trim()
    const skill = name ? library.get(name) : undefined
    if (skill?.on) return skill
    const on = library.list().filter((s) => s.on).map((s) => s.id)
    throw new Error(`No skill named ${name || '(none)'} is on. Skills that are: ${on.join(', ') || 'none'}`)
  }

  const skillCard = (skill: Skill, home: string): ExtensionView => {
    const body = skillBody(skill.dir)
    return {
      type: 'card',
      title: skill.title,
      open: true,
      badges: [
        skill.on
          ? { text: 'Agents see it', tone: 'success' as const, hint: 'Agents see its name and description, and read it when a task fits' }
          : { text: 'Off', tone: 'warning' as const, hint: "Agents don't see it" },
        { text: sourceBadge(skill.source), tone: 'muted' as const, hint: skill.source },
      ],
      children: [
        { type: 'text', text: skill.description },
        ...(skill.title !== skill.id
          ? [{ type: 'text' as const, text: `/${skill.id}`, mono: true, small: true, tone: 'faint' as const, hint: 'What agents call it, and what to type after / to use it' }]
          : []),
        { type: 'text', text: `From ${skill.source}`, tone: 'faint', small: true },
        folderRow(skill.dir, home),
        ...(editing === skill.id
          ? [editForm(skill)]
          : body
            ? [{ type: 'card' as const, title: 'SKILL.md', open: true, children: [{ type: 'markdown' as const, text: body }] }]
            : []),
        {
          type: 'row',
          children: [
            ...(editing === skill.id
              ? []
              : [
                  {
                    type: 'button' as const,
                    label: 'Edit',
                    action: { name: 'edit', value: skill.id },
                    hint: 'Change its description and instructions; its SKILL.md is rewritten',
                  },
                ]),
            {
              type: 'button',
              label: skill.on ? 'Turn off' : 'Turn on',
              variant: skill.on ? 'normal' : 'primary',
              action: { name: skill.on ? 'off' : 'on', value: skill.id },
              hint: skill.on ? 'Agents stop seeing it; its files stay' : 'Agents see its name and description, and read it when a task fits',
            },
            {
              type: 'button',
              label: 'Delete',
              variant: 'ghost',
              action: { name: 'delete', value: skill.id },
              confirm: { text: `Delete ${skill.title}?`, body: 'Its folder and everything in it go.', ok: 'Delete', danger: true },
            },
          ],
        },
      ],
    }
  }

  const errorFor = (form: 'write' | 'edit', field?: string) =>
    failed?.form === form && failed.field === field ? { error: failed.error } : {}

  // A skill's description and instructions to change, in place of its SKILL.md.
  const editForm = (skill: Skill): ExtensionView => ({
    type: 'form',
    key: `edit-${skill.id}`,
    fields: [
      { name: 'description', label: 'When to use it', value: skill.description, rows: 2, hint: 'One line. Agents see only this until they read the skill', ...errorFor('edit', 'description') },
      { name: 'body', label: 'Instructions', value: fullBody(skill.dir) ?? '', rows: 14, mono: true, hint: 'Markdown, as agents read it', ...errorFor('edit', 'body') },
    ],
    submit: { label: 'Save', action: 'save' },
    cancel: { label: 'Cancel', action: { name: 'cancel-edit' }, confirm: { text: `Drop your changes to ${skill.title}?`, ok: 'Drop', danger: true } },
    ...errorFor('edit'),
  })

  // A library folder agents can't use: its pane in the Skills tab, under the error the tab shows, with a way to remove it.
  const invalidCard = (skill: InvalidSkill, home: string): ExtensionView => ({
    type: 'card',
    title: skill.id,
    open: true,
    badges: [{ text: 'Invalid', tone: 'error', hint: "Agents don't see it until its SKILL.md is fixed" }],
    children: [
      folderRow(skill.dir, home),
      {
        type: 'row',
        children: [
          {
            type: 'button',
            label: 'Delete',
            variant: 'ghost',
            action: { name: 'delete', value: skill.id },
            confirm: { text: `Delete ${skill.id}?`, body: 'Its folder and everything in it go.', ok: 'Delete', danger: true },
          },
        ],
      },
    ],
  })

  // One row per engine skills folder: what copying it would bring, or why there's nothing to copy.
  const sourceRows = (library: Library, home: string): ExtensionView => {
    return {
      type: 'list',
      label: "Copy from an engine's skills folder",
      items: engineSources(home, env).map((source) => {
        const scan = library.scan(source.dir)
        const kept = scan.have ? `${scan.have} already in Kothar` : ''
        const description = !scan.exists
          ? `No skills folder at ${homePath(source.dir, home)}`
          : scan.fresh.length
            ? [`${scan.fresh.length} new`, kept].filter(Boolean).join(', ')
            : kept
              ? `Nothing new: ${kept}`
              : 'Nothing to copy: its folder has no skills'
        return {
          key: source.id,
          label: source.label,
          description: busy && scan.fresh.length ? `${description}. Waiting for the import that's running` : description,
          hint: source.dir,
          ...(scan.fresh.length &&
            !busy && {
              button: { label: `Copy ${scan.fresh.length}`, action: { name: 'engine', value: source.id }, hint: `Copies ${scan.fresh.join(', ')} into your skills` },
            }),
        }
      }),
    }
  }

  // The ways to bring skills in from elsewhere: a folder, a zip or .skill file, a GitHub link, an engine's folder.
  const importViews = (library: Library, home: string): ExtensionView[] => [
    {
      type: 'row',
      children: [
        { type: 'button', label: 'Folder…', action: { name: 'import' }, pick: { kind: 'folder', title: 'Import skills from a folder' }, disabled: !!busy },
        { type: 'button', label: 'Zip or .skill file…', action: { name: 'import' }, pick: { kind: 'file', title: 'Import a .zip or .skill file' }, disabled: !!busy },
      ],
    },
    {
      type: 'form',
      key: 'import',
      fields: [
        {
          name: 'from',
          label: 'Folder, file or GitHub link',
          placeholder: '~/skills/my-skill or https://github.com/owner/repo/tree/main/skills',
          hint: 'Skills from GitHub start off, so you can read them before agents do',
        },
      ],
      submit: { label: 'Import', action: 'import' },
    },
    sourceRows(library, home),
    ...outcome(),
  ]

  // The Skills tab's Add skill pane: write one, or bring some in.
  const addPane = (library: Library, home: string): ExtensionView => ({
    type: 'stack',
    gap: 'loose',
    children: [
      {
        type: 'stack',
        children: [
          {
            type: 'heading',
            text: 'Write a new skill',
            hint: 'Saved in the Agent Skills format, a folder with a SKILL.md, and on at once in every space. Agents see its name and when to use it, and read the instructions when a task fits.',
          },
          {
            type: 'form',
            key: `write-${written}`,
            fields: [
              { name: 'name', label: 'Name', placeholder: 'review-checklist', hint: 'Lowercase, with dashes. Type / and this name in a message to use it', ...errorFor('write', 'name') },
              {
                name: 'description',
                label: 'When to use it',
                placeholder: 'Checks a diff against our review rules. Use before opening or reviewing a pull request.',
                rows: 2,
                hint: 'One line. Agents see only this until they read the skill',
                ...errorFor('write', 'description'),
              },
              { name: 'body', label: 'Instructions', placeholder: '1. Read the diff\n2. …', rows: 8, mono: true, hint: 'Markdown, as agents read it', ...errorFor('write', 'body') },
            ],
            submit: { label: 'Save skill', action: 'write' },
            ...errorFor('write'),
          },
        ],
      },
      {
        type: 'stack',
        children: [{ type: 'heading', text: 'Import', hint: 'Skills are copied into your library. Nothing in them is run.' }, ...importViews(library, home)],
      },
      ...(listed.length ? [{ type: 'text' as const, tone: 'muted' as const, small: true, text: 'Or pick a skill under Available to read it, then install it.' }] : []),
    ],
  })

  const outcome = (): ExtensionView[] => {
    if (busy) return [{ type: 'text', text: `Importing ${busy}…`, tone: 'muted' }]
    if (!last) return []
    if ('error' in last) return [{ type: 'text', text: last.error, tone: 'error' }]
    const views: ExtensionView[] = []
    if (last.imported.length) {
      const off = last.source.startsWith('GitHub') && !ON_FROM_INTERNET
      views.push({
        type: 'text',
        text: `Imported ${last.imported.length} from ${last.source}: ${last.imported.join(', ')}.${off ? ' They start off: read them, then turn them on.' : ''}`,
        tone: 'success',
      })
    } else views.push({ type: 'text', text: `Nothing new imported from ${last.source}.`, tone: 'warning' })
    const already = last.skipped.filter((s) => s.why.startsWith('a skill with this name is already'))
    if (already.length) views.push({ type: 'text', text: `Already in Kothar: ${already.map((s) => s.name).join(', ')}`, tone: 'muted', small: true })
    for (const skipped of last.skipped.filter((s) => !already.includes(s))) {
      views.push({ type: 'text', text: `Skipped ${skipped.name}: ${skipped.why}`, tone: 'warning', small: true })
    }
    return views
  }

  return {
    id: 'skills',
    name: 'Skills',
    description:
      'Saved instructions for particular kinds of task, in the Agent Skills format (a folder with a SKILL.md). Agents on every engine see a one-line list and read a skill when a task fits it.',
    enabledByDefault: true,
    // Engines' own skill tools read the engine's skills, which Kothar's clean sessions leave out; these are Kothar's.
    replaces: ['skills'],
    prompts: [
      {
        id: 'index',
        label: 'Before the list of skills',
        text: INDEX_INTRO,
        where: 'instructions',
        description: 'The list of your skills that are on follows it, one line each.',
      },
    ],

    // A message whose first line starts with /<skill> (the composer's / picker) gets that skill's SKILL.md in its place.
    transformMessage(text, _chat, { host }) {
      return withPickedSkill(text, libraryOf(host))
    },

    instructions({ tools }, { host }) {
      // Without the Kothar MCP server the agent couldn't read a skill, so the list would only cost room.
      if (!tools) return undefined
      return skillIndex(libraryOf(host).list(), promptOf(host, 'index', INDEX_INTRO))
    },

    tools: [
      {
        name: 'read_skill',
        description:
          "Reads one of the user's skills (listed in your instructions under Skills): its SKILL.md, the folder it's in, and the files it bundles. Call it before starting a task the skill fits.",
        inputSchema: { type: 'object', properties: { name: { type: 'string', description: "The skill's name" } }, required: ['name'] },
        offered: () => true,
        run(input, { host }) {
          const library = libraryOf(host)
          const skill = named(library, input)
          const files = library.filesOf(skill)
          return [
            `Skill ${skill.id}, in ${skill.dir}`,
            `Files: ${files.join(', ')}${files.length >= 200 ? ', …' : ''}`,
            '',
            readFileSync(`${skill.dir}/SKILL.md`, 'utf8'),
          ].join('\n')
        },
      },
      {
        name: 'read_skill_file',
        description: "Reads a file a skill bundles, by its path inside the skill's folder (as read_skill lists them).",
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string', description: "The skill's name" }, file: { type: 'string', description: 'Path inside the skill, such as reference/forms.md' } },
          required: ['name', 'file'],
        },
        offered: () => true,
        run(input, { host }) {
          const library = libraryOf(host)
          const skill = named(library, input)
          const path = library.fileOf(skill, String(input.file ?? ''))
          const size = statSync(path).size
          const data = readFileSync(path)
          if (looksBinary(data)) return `${input.file} is a binary file (${size} bytes) at ${path}.`
          const text = data.subarray(0, MAX_READ).toString('utf8')
          return size > MAX_READ ? `${text}\n\n[cut at ${MAX_READ} of ${size} bytes; the file is at ${path}]` : text
        },
      },
      {
        name: 'create_skill',
        description:
          "Saves a new skill in the user's library, when the user asks you to make one: a name, a one-line description of when to use it (that line is all agents see until they read it), and the instructions in Markdown. It's on at once, for every chat's next message.",
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Short, lowercase-with-dashes, such as release-notes' },
            description: { type: 'string', description: 'What it does and when to use it, in one line' },
            body: { type: 'string', description: 'The instructions, in Markdown' },
          },
          required: ['name', 'description', 'body'],
        },
        offered: () => true,
        run(input, { host, caller }) {
          const id = libraryOf(host).create(
            String(input.name ?? ''),
            String(input.description ?? ''),
            String(input.body ?? ''),
            `Made by an agent in ${caller.name}`,
          )
          host.refresh()
          return `Saved skill ${id}. The user can see, edit, turn off or delete it in the Skills tab (Open Skills).`
        },
      },
    ],

    settingsView: {
      // The Skills tab (Open Skills, above this) is where skills are seen, written, imported, and fixed or deleted when
      // invalid. Here: how many, and where they live.
      render({ host }) {
        const library = libraryOf(host)
        const skills = library.list()
        const broken = library.invalid()
        const on = skills.filter((s) => s.on).length
        if (!skills.length && !broken.length) {
          return { type: 'empty', text: 'No skills yet. Add one in the Skills tab, or ask an agent to make one.' }
        }
        const count = [`${skills.length} ${skills.length === 1 ? 'skill' : 'skills'}`, `${on} on`, ...(broken.length ? [`${broken.length} invalid`] : [])].join(', ')
        return {
          type: 'stack',
          children: [
            { type: 'text', text: count, hint: 'Agents see the name and description of each one that is on, and read the rest when a task fits it.' },
            folderRow(library.root, homeOf(host), 'faint'),
          ],
        }
      },
      onAction: (action, context) => act(action, context),
    },
    marketplace: {
      kind: 'skill',
      empty: 'No skills yet. Press Add skill to write one or import some from a folder, a .zip or a GitHub link.',
      add: { label: 'Add skill', item: ADD_ITEM, hint: 'Write a new skill, or import from a folder, a .zip, a GitHub link or an engine' },
      items(given, { host }) {
        listed = mergedSkills(given, options.bundled)
        const library = libraryOf(host)
        const mine = library.list().map((skill): ExtensionMarketItem => ({
          id: skill.id,
          name: skill.title,
          description: skill.description,
          installed: true,
          ...(!skill.on && { off: true }),
          badge: skill.on ? { text: 'On', tone: 'success' } : { text: 'Off', tone: 'warning' },
        }))
        // Skills agents can't use, with why, so the user can fix or delete them here.
        const broken = library.invalid().map((skill): ExtensionMarketItem => ({
          id: skill.id,
          name: skill.id,
          installed: true,
          error: `Agents don't see it: ${skill.error}. Fix its SKILL.md, or delete it.`,
          badge: { text: 'Invalid', tone: 'error' },
        }))
        mine.push(...broken)
        const have = new Set(mine.map((item) => item.id))
        const offered = listed
          .filter((listing) => !have.has(listing.id))
          .map((listing): ExtensionMarketItem => ({ id: listing.id, name: listing.name, description: listing.description, author: listing.author }))
        return [...mine, ...offered]
      },
      async render(item, { host }) {
        if (item === ADD_ITEM) return addPane(libraryOf(host), homeOf(host))
        const skill = libraryOf(host).get(item)
        if (skill) return { type: 'stack', children: [skillCard(skill, homeOf(host)), ...outcome()] }
        const broken = libraryOf(host).invalid().find((s) => s.id === item)
        if (broken) return invalidCard(broken, homeOf(host))
        const listing = listed.find((l) => l.id === item)
        if (!listing) return { type: 'empty', text: 'This skill is gone.' }
        const preview = await previewOf(listing)
        return {
          type: 'stack',
          children: [
            { type: 'text', text: listing.description },
            { type: 'link', text: `github.com/${listing.repo}${listing.path ? `/${listing.path}` : ''}`, url: gitHubUrl(listing) },
            ...(listing.licence || listing.checked
              ? [{ type: 'text' as const, tone: 'faint' as const, small: true, text: provenance(listing) }]
              : []),
            { type: 'text', tone: 'muted', small: true, text: 'Its SKILL.md goes to agents as written. Read it before installing; once installed it starts on.' },
            'error' in preview
              ? { type: 'text', tone: 'error', text: `Couldn't read its SKILL.md: ${preview.error}` }
              : { type: 'card', title: 'SKILL.md', open: true, children: [{ type: 'markdown', text: preview.text }] },
            {
              type: 'row',
              children: [
                { type: 'button', label: busy ? 'Installing…' : 'Install', variant: 'primary', disabled: !!busy || 'error' in preview, action: { name: 'install' } },
              ],
            },
            ...outcome(),
          ],
        }
      },
      async onAction(action, item, context) {
        if (action.name === 'save') return save(libraryOf(context.host), item, action.value)
        if (action.name !== 'install') return act(action, context)
        const listing = listed.find((l) => l.id === item)
        if (!listing) throw new Error(`${item} isn't in the Marketplace`)
        const library = libraryOf(context.host)
        await runImport(context, `${listing.name} from GitHub`, () => importGitHub(library, fetcher, gitHubUrl(listing)))
        // The user read its SKILL.md and pressed Install, so it starts on.
        if (last && 'imported' in last) for (const name of last.imported) library.setOn(name, true)
        if (last && 'imported' in last && last.imported.length === 1) library.setTitle(last.imported[0]!, listing.name)
        context.host.refresh()
      },
      uninstall(item, { host }) {
        libraryOf(host).remove(item)
      },
    },
  }

  // A form's failure, kept to show in the form (with what was typed) instead of a notice.
  function fail(form: 'write' | 'edit', error: string, field?: string) {
    failed = { form, error, ...(field && { field }) }
  }

  // Saves the edit form's description and instructions into the skill being edited.
  function save(library: Library, id: string, value?: ExtensionAction['value']) {
    const fields = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    const description = String(fields.description ?? '').trim()
    const body = String(fields.body ?? '')
    failed = undefined
    if (!description) return fail('edit', 'Say when agents should use it', 'description')
    if (!body.trim()) return fail('edit', 'Write what agents should do', 'body')
    try {
      library.edit(id, description, body)
      editing = undefined
    } catch (error) {
      fail('edit', error instanceof Error ? error.message : String(error))
    }
  }

  // What the Skills tab's panes and the Settings page's buttons do.
  async function act(action: ExtensionAction, context: ExtensionContext) {
    const library = libraryOf(context.host)
    const value = action.value
    switch (action.name) {
      case 'write': {
        const fields = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
        const name = String(fields.name ?? '').trim()
        const description = String(fields.description ?? '').trim()
        const body = String(fields.body ?? '')
        failed = undefined
        if (!skillId(name)) return fail('write', 'Give it a name with letters or digits', 'name')
        if (library.get(skillId(name)) || library.invalid().some((s) => s.id === skillId(name))) {
          return fail('write', `You already have a skill named ${skillId(name)}`, 'name')
        }
        if (!description) return fail('write', 'Say when agents should use it', 'description')
        if (!body.trim()) return fail('write', 'Write what agents should do', 'body')
        try {
          library.create(name, description, body, WRITTEN)
          written++
        } catch (error) {
          fail('write', error instanceof Error ? error.message : String(error))
        }
        return
      }
      case 'edit':
        editing = String(value)
        failed = undefined
        return
      case 'cancel-edit':
        editing = undefined
        failed = undefined
        return
      case 'save':
        return save(library, editing ?? '', value)
      case 'on':
      case 'off':
        return library.setOn(String(value), action.name === 'on')
      case 'delete':
        return library.remove(String(value))
      case 'reveal': {
        const dir = String(value)
        if (dir !== library.root && !library.list().some((s) => s.dir === dir) && !library.invalid().some((s) => s.dir === dir)) {
          throw new Error(`${homePath(dir, homeOf(context.host))} isn't in your skills`)
        }
        return context.host.reveal(dir)
      }
      case 'import': {
        const from = typeof value === 'string' ? value : value && typeof value === 'object' && !Array.isArray(value) ? String(value.from ?? '') : ''
        return runImport(context, from.trim() || 'nothing', () => importAny(library, fetcher, homeOf(context.host), from))
      }
      case 'engine': {
        const source = engineSources(homeOf(context.host), env).find((s) => s.id === value)
        if (!source) throw new Error(`No skills folder ${String(value)}`)
        return runImport(context, `from ${source.label}`, () => importEngine(library, source))
      }
    }
  }
}

export default createSkillsExtension()
