import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatDetail, Extension, ExtensionAction, ExtensionContext, ExtensionHost, ExtensionMarketItem, ExtensionView } from '@kothar/extension-api'
import { mergedSkills, type CatalogSkill } from './catalog.ts'
import { createLibrary, type ImportResult, type InvalidSkill, type Library, type LinkedFolder, type ShadowedSkill, type Skill } from './library.ts'
import { parseSkill, skillId } from './skill-md.ts'
import { plannedSkill, skillAsk } from './new-skill.ts'
import { commandSkillBody, cursorCommands } from './commands.ts'
import { engineSources, expandHome, importAny, importGitHub, ON_FROM_INTERNET, type Fetch } from './sources.ts'

// Skills, in the open Agent Skills format: a folder with a SKILL.md (name and description in its front matter, then
// instructions) and any files it bundles. Kothar keeps its own library of them, plus folders the user linked (read live,
// such as ~/.claude/skills), and gives them to every engine the same way, never through an engine's own skill loading
// (engines start clean): each session's instructions list the skills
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

// Settings → Skills with none yet: one quiet line. The row just above it has Add skills… and says how to get some.
export const NO_SKILLS = 'No skills yet'

// The Skills tab's Add skill pane: its item, which no skill's id can be (ids are letters, digits and dashes).
export const ADD_ITEM = '+add'
// The Skills tab's rows that aren't skills of the library's: a linked folder, a shadowed linked skill, an invalid one in
// a linked folder. Their ids have a colon, which no skill's id can.
export const linkItem = (dir: string) => `link:${dir}`
export const shadowedItem = (skill: { linked?: string; id: string }) => `shadowed:${skill.linked}:${skill.id}`
export const invalidLinkedItem = (dir: string) => `invalid:${dir}`

// A short word for where a skill came from, for its badge: the engine's name, or GitHub, Folder, File, Made by agent,
// By hand, Yours, Linked.
export function sourceBadge(source: string) {
  for (const word of ['GitHub', 'Folder', 'File']) if (source.startsWith(`${word} `)) return word
  if (source.startsWith('Made by an agent')) return 'Made by agent'
  if (source === 'Added by hand') return 'By hand'
  if (source === WRITTEN) return 'Yours'
  if (source.startsWith('Linked folder ')) return 'Linked'
  return source
}

// Where a skill came from, as its pane says it under the description: "From Claude Code", "From GitHub a/b"; a source
// that already says how it came ("Made by an agent in Work", "Added by hand", "Written in Kothar") as it is.
export const sourceLine = (source: string) => (/^(Made by|Added|Written|Linked) /.test(source) ? source : `From ${source}`)

// How many skills Settings → Skills lists by name.
export const SHOWN_SKILLS = 8
// The ids a kothar:marketplace/skill/<id> link takes: those skillId makes.
const SKILL_LINK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

const looksBinary = (data: Buffer) => data.subarray(0, 8000).includes(0)

/** How many skills a folder holds (subfolders with a SKILL.md), 0 when it's missing. */
export function skillCount(dir: string): number {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && existsSync(join(dir, entry.name, 'SKILL.md'))).length
  } catch {
    return 0
  }
}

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
  // Why the last Link of a typed or picked folder failed, shown in the Link form.
  let linkFailed: string | undefined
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
  // A damaged state.json is usually found while Kothar starts, when no window could show a message, so the user is told
  // in the chat they next send a message in (a note there stays in view, even for a message queued before a restart;
  // a subagent's chat isn't one the user reads), once, kept across restarts, and in Settings → Skills until dismissed.
  const toldChecked = new Set<string>()
  const tellDamaged = (host: ExtensionHost, library: Library, chat: ChatDetail) => {
    if (chat.parentId || chat.worker || toldChecked.has(host.storage.dir)) return
    toldChecked.add(host.storage.dir)
    // Reading the skills is what finds a damaged state.json.
    library.list()
    const note = library.damagedNote()
    if (!note || note.told) return
    host.note(chat.id, note.text)
    library.damagedTold()
  }
  const damagedNotice = (library: Library): ExtensionView[] => {
    const note = library.damagedNote()
    return note ? [{ type: 'notice', tone: 'warning', text: note.text, buttons: [{ type: 'button', label: 'Dismiss', action: { name: 'dismiss-damaged' } }] }] : []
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
    if (skill.linked) return linkedSkillCard(skill, home)
    const body = skillBody(skill.dir)
    return {
      type: 'card',
      title: skill.title,
      open: true,
      badges: [
        skill.on
          ? { text: 'Agents see it', tone: 'success' as const }
          : { text: 'Off', tone: 'warning' as const, hint: "Agents don't see it" },
        // No hint: the line under the description says the whole source.
        { text: sourceBadge(skill.source), tone: 'muted' as const },
      ],
      children: [
        { type: 'text', text: skill.description },
        ...(skill.title !== skill.id
          ? [{ type: 'text' as const, text: `Type /${skill.id} to use it`, small: true, tone: 'faint' as const }]
          : []),
        { type: 'text', text: sourceLine(skill.source), tone: 'faint', small: true },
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
                    hint: 'Rewrites its SKILL.md',
                  },
                ]),
            {
              type: 'button',
              label: skill.on ? 'Turn off' : 'Turn on',
              variant: skill.on ? 'normal' : 'primary',
              action: { name: skill.on ? 'off' : 'on', value: skill.id },
              hint: skill.on ? 'Its files stay' : 'Agents read it when a task fits',
            },
            // No Delete: the Marketplace's Uninstall above the pane removes the skill the same way (the library's
            // remove), after the same kind of confirm.
          ],
        },
      ],
    }
  }

  const onOffButton = (skill: Skill): ExtensionView => ({
    type: 'button',
    label: skill.on ? 'Turn off' : 'Turn on',
    variant: skill.on ? 'normal' : 'primary',
    action: { name: skill.on ? 'off' : 'on', value: skill.id },
    hint: skill.on ? 'Its files stay' : 'Agents read it when a task fits',
  })

  // A skill read live from a linked folder: on or off, where it is, and a Kothar copy to edit. Kothar never changes or
  // deletes its files; whatever keeps that folder up to date owns them.
  const linkedSkillCard = (skill: Skill, home: string): ExtensionView => {
    const body = skillBody(skill.dir)
    return {
      type: 'card',
      title: skill.title,
      open: true,
      badges: [
        skill.on
          ? { text: 'Agents see it', tone: 'success' as const }
          : { text: 'Off', tone: 'warning' as const, hint: "Agents don't see it" },
        { text: 'Linked', tone: 'muted' as const, hint: `Live from ${skill.linked}` },
      ],
      children: [
        { type: 'text', text: skill.description },
        ...(skill.title !== skill.id
          ? [{ type: 'text' as const, text: `Type /${skill.id} to use it`, small: true, tone: 'faint' as const }]
          : []),
        { type: 'text', text: `Linked from ${homePath(skill.linked!, home)}, read live. Kothar keeps no copy and never changes its files.`, tone: 'faint', small: true },
        folderRow(skill.dir, home),
        ...(body ? [{ type: 'card' as const, title: 'SKILL.md', open: true, children: [{ type: 'markdown' as const, text: body }] }] : []),
        {
          type: 'row',
          children: [
            onOffButton(skill),
            {
              type: 'button',
              label: 'Make a Kothar copy',
              variant: 'ghost',
              action: { name: 'copy', value: skill.id },
              hint: 'Stops following the linked folder',
            },
          ],
        },
        ...outcome(),
      ],
    }
  }

  // A linked folder's pane: where it is, what it holds now, and Unlink.
  const linkedFolderCard = (folder: LinkedFolder, home: string, shadowed: ShadowedSkill[]): ExtensionView => {
    const mine = shadowed.filter((s) => s.linked === folder.dir).length
    const count = [
      `${folder.skills.length} ${folder.skills.length === 1 ? 'skill' : 'skills'}`,
      ...(mine ? [`${mine} shadowed`] : []),
      ...(folder.invalid.length ? [`${folder.invalid.length} invalid`] : []),
    ].join(', ')
    return {
      type: 'stack',
      children: [
        { type: 'text', text: folder.error ?? count, ...(folder.error && { tone: 'error' as const }) },
        folderRow(folder.dir, home),
        {
          type: 'text',
          tone: 'muted',
          small: true,
          text: "Its skills are read where they are, each time agents get the list or read one, so changes made there (by hand or by an automation) reach the next message. Kothar keeps no copy and never changes or deletes its files.",
        },
        ...(folder.skills.length
          ? [
              {
                type: 'list' as const,
                label: 'Its skills',
                items: folder.skills.map((skill) => {
                  const hidden = shadowed.some((s) => s.linked === folder.dir && s.id === skill.id)
                  return {
                    key: skill.id,
                    label: skill.title,
                    description: skill.description,
                    ...(hidden && { badges: [{ text: 'Shadowed', tone: 'warning' as const, hint: 'Another skill with this name is used instead' }] }),
                  }
                }),
              },
            ]
          : []),
        {
          type: 'row',
          children: [
            {
              type: 'button',
              label: 'Unlink',
              action: { name: 'unlink', value: folder.dir },
              confirm: { text: `Unlink ${homePath(folder.dir, home)}?`, body: 'Agents stop seeing its skills. The folder and its files stay as they are.', ok: 'Unlink' },
            },
          ],
        },
      ],
    }
  }

  // A linked skill another one of the same name hides.
  const shadowedCard = (skill: ShadowedSkill, home: string): ExtensionView => ({
    type: 'stack',
    children: [
      {
        type: 'text',
        tone: 'warning',
        text: skill.by.linked
          ? `Not used: ${homePath(skill.by.linked, home)}, linked earlier, has a skill named ${skill.id} too.`
          : `Not used: your Kothar skill ${skill.id} has the same name, and Kothar's own skills come first.`,
      },
      { type: 'text', text: skill.description },
      folderRow(skill.dir, home),
      {
        type: 'text',
        tone: 'muted',
        small: true,
        text: skill.by.linked ? 'Unlink the earlier folder to use this one instead.' : 'Delete your Kothar skill to use this one instead.',
      },
    ],
  })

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
      ...(skill.linked
        ? [{ type: 'text' as const, tone: 'muted' as const, small: true, text: `In the linked folder ${homePath(skill.linked, home)}; fix its SKILL.md there.` }]
        : []),
      ...(skill.linked ? [] : [{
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
      } as ExtensionView]),
    ],
  })

  // One row per engine skills folder: how many skills it has, and Link, or Linked with Unlink.
  const engineRows = (library: Library, home: string): ExtensionView => {
    const linked = library.links()
    return {
      type: 'list',
      label: "Engines' skills folders",
      items: engineSources(home, env).map((source) => {
        const scan = library.scan(source.dir)
        const count = scan.fresh.length + scan.have
        const isLinked = linked.includes(source.dir)
        const description = !scan.exists
          ? `No skills folder at ${homePath(source.dir, home)}`
          : `${homePath(source.dir, home)} · ${count ? `${count} ${count === 1 ? 'skill' : 'skills'}` : 'no skills yet'}${isLinked ? ' · linked' : ''}`
        return {
          key: source.id,
          label: source.label,
          description,
          ...(scan.exists && {
            button: isLinked
              ? { label: 'Unlink', action: { name: 'unlink', value: source.dir }, hint: 'The folder stays as it is' }
              : { label: 'Link', action: { name: 'link', value: source.dir }, hint: 'Read live, on every engine' },
          }),
        }
      }),
    }
  }

  // Link a folder: an engine's, or any the user picks or types. Its skills are used where they are.
  const linkViews = (library: Library, home: string): ExtensionView[] => [
    engineRows(library, home),
    {
      type: 'row',
      children: [{ type: 'button', label: 'Other folder…', action: { name: 'link' }, pick: { kind: 'folder', title: 'Link a skills folder' } }],
    },
    {
      type: 'form',
      key: 'link',
      fields: [{ name: 'dir', label: 'Folder to link', placeholder: '~/skills', hint: 'A folder of skills, each a folder with a SKILL.md' }],
      submit: { label: 'Link', action: 'link' },
      ...(linkFailed && { error: linkFailed }),
    },
  ]

  // The ways to copy skills in from elsewhere: a folder, a zip or .skill file, a GitHub link.
  const importViews = (): ExtensionView[] => [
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
          },
          { type: 'text', text: 'On at once in every space. Agents read it when a task fits.', small: true, tone: 'muted' },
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
        children: [
          {
            type: 'heading',
            text: 'Link a folder',
            hint: "Agents on every engine use its skills where they are, read again for each message, so changes made there (such as an automation updating ~/.claude/skills) show up with no import. Kothar keeps no copy and never changes its files.",
          },
          ...linkViews(library, home),
        ],
      },
      {
        type: 'stack',
        children: [{ type: 'heading', text: 'Import a copy', hint: "Skills are copied into your library, to edit there; the copy doesn't follow the original. Nothing in them is run." }, ...importViews()],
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
    summary: 'Saved how-tos agents use when a task fits',
    docs: 'https://kothar.sh/docs/extensions/#skills',
    description:
      // The first sentence is the page's line; the format, plumbing, waits behind its ⓘ.
      'Saved instructions for particular kinds of task, which agents on every engine read when a task fits. Agents see a one-line list of them; each is a folder with a SKILL.md, in the open Agent Skills format.',
    enabledByDefault: true,
    // Part of Kothar: always on, with no switch.
    alwaysOn: true,
    // Import from your setup: Cursor's own skills folder (no engine reads Cursor's files), unless it's linked already,
    // and its commands, copied as skills like Claude Code's.
    findSetup(context) {
      const home = homeOf(context.host)
      const dir = join(home, '.cursor', 'skills')
      const count = skillCount(dir)
      const skills = count && !libraryOf(context.host).links().includes(dir) ? [{ path: dir, count }] : []
      const commands = cursorCommands(home)
      if (!skills.length && !commands.length) return undefined
      return { source: 'Cursor', ...(skills.length && { skills }), ...(commands.length && { commands }) }
    },
    // Import from your setup: each picked skills folder linked, read live as the Skills tab's Link does.
    importSetup(picked, context) {
      const library = libraryOf(context.host)
      const home = homeOf(context.host)
      const done: string[] = []
      const skipped: string[] = []
      for (const dir of picked.skillFolders) {
        const shown = homePath(dir, home)
        if (library.links().includes(dir)) {
          skipped.push(`${shown}: already linked`)
          continue
        }
        try {
          library.link(dir)
          done.push(`Linked skills from ${shown}`)
        } catch (error) {
          skipped.push(`${shown}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      // Commands are copied as skills, being single files; one whose name a skill already has is left out.
      const copied: string[] = []
      for (const command of picked.commands) {
        try {
          copied.push(library.create(command.name, command.description, commandSkillBody(command), `${command.app ?? 'Claude Code'} command ${homePath(command.file, home)}`))
        } catch (error) {
          skipped.push(`/${command.name}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (copied.length) done.push(`Copied ${copied.length === 1 ? `/${copied[0]}` : `${copied.length} commands`} as skills (copies: later edits to the originals don’t follow)`)
      if (done.length) context.host.refresh()
      return { done, skipped }
    },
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
    transformMessage(text, chat, { host }) {
      tellDamaged(host, libraryOf(host), chat)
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
          "Saves a new skill in the user's library, when the user asks you to make one: a name, a one-line description of when to use it (that line is all agents see until they read it), and the instructions in Markdown. The user is shown all of it and says yes first, unless Allow all is on for this chat. Then it's on at once, for every chat's next message.",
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
        // Nothing is written before the user's yes: what the agent read (a web page, say) may be what wrote the skill.
        async run(input, { host, caller, signal }) {
          const library = libraryOf(host)
          const { id, ...skill } = plannedSkill(input)
          if (library.has(id)) throw new Error(`A skill named ${id} already exists`)
          const { allow } = await host.requestPermission(caller.id, skillAsk({ id, ...skill }), { userOnly: true })
          // Stopped while it waited: a yes that comes as the turn winds down saves nothing.
          signal?.throwIfAborted()
          if (!allow) return `The user said no: the skill "${id}" was not saved. Don't try again unless they ask for it.`
          if (library.has(id)) throw new Error(`A skill named ${id} was added while the user was asked, so this one was not saved. Tell the user.`)
          library.create(id, skill.description, skill.body, `Made by an agent in ${caller.name}`)
          host.refresh()
          // Listed on the turn's changes line; it lives in the Skills tab.
          host.changed?.(caller.id, { kind: 'skill', label: id, detail: 'new' })
          return `Saved skill ${id}. The user can see, edit, turn off or delete it in the Marketplace's Skills list (Settings → Skills → Add skills…).`
        },
      },
    ],

    settingsView: {
      // The Marketplace's Skills list (Add skills…, above this) is where skills are read, written, imported, and fixed or deleted when
      // invalid. Here: how many, the first few by name with their switches, and where they live.
      render({ host }) {
        const library = libraryOf(host)
        const home = homeOf(host)
        const skills = library.list()
        const folders = library.linkedFolders()
        const broken = library.invalid().length + folders.reduce((n, f) => n + f.invalid.length, 0)
        const on = skills.filter((s) => s.on).length
        const linked = skills.filter((s) => s.linked).length
        const notice = damagedNotice(library)
        if (!skills.length && !broken && !folders.length) {
          const empty: ExtensionView = { type: 'empty', text: NO_SKILLS }
          return notice.length ? { type: 'stack', children: [...notice, empty] } : empty
        }
        const count = [
          `${skills.length} ${skills.length === 1 ? 'skill' : 'skills'}`,
          `${on} on`,
          ...(folders.length ? [`${linked} from ${folders.length} linked ${folders.length === 1 ? 'folder' : 'folders'}`] : []),
          ...(broken ? [`${broken} invalid`] : []),
        ].join(', ')
        // The skills themselves, as Settings → MCP servers lists its servers: each by name with its switch, the first
        // SHOWN_SKILLS of them; the rest are in Add skills…. Clicking a row opens its pane in the Marketplace; only the
        // switch turns it on or off. (Shadowed and invalid ones, whose ids have a colon, aren't listed here.)
        const shown = skills.slice(0, SHOWN_SKILLS)
        const rows: ExtensionView[] = shown.length
          ? [
              {
                type: 'list',
                label: 'Your skills',
                items: shown.map((skill) => ({
                  key: skill.id,
                  label: skill.title,
                  ...(SKILL_LINK_ID.test(skill.id) && { url: `kothar:marketplace/skill/${skill.id}` }),
                  button: { label: skill.title, switch: true, pressed: skill.on, action: { name: skill.on ? 'off' : 'on', value: skill.id } },
                })),
              },
              ...(skills.length > shown.length
                ? [{ type: 'text' as const, text: `And ${skills.length - shown.length} more in Add skills…`, small: true, tone: 'muted' as const }]
                : []),
            ]
          : []
        return {
          type: 'stack',
          children: [
            ...notice,
            { type: 'text', text: count },
            ...rows,
            folderRow(library.root, home, 'faint'),
            ...folders.map((folder) =>
              folder.error
                ? { type: 'text' as const, tone: 'error' as const, small: true, text: `${homePath(folder.dir, home)}: ${folder.error}` }
                : folderRow(folder.dir, home, 'faint'),
            ),
          ],
        }
      },
      onAction: (action, context) => act(action, context),
    },
    marketplace: {
      kind: 'skill',
      empty: 'No skills yet. Press Add skill to write one or import some from a folder, a .zip or a GitHub link.',
      add: { label: 'Add skill', item: ADD_ITEM, hint: "Write a new skill, link a folder of them (such as an engine's), or import a copy from a folder, a .zip or a GitHub link" },
      items(given, { host }) {
        listed = mergedSkills(given, options.bundled)
        const library = libraryOf(host)
        const home = homeOf(host)
        const row = (skill: Skill): ExtensionMarketItem => ({
          id: skill.id,
          name: skill.title,
          description: skill.description,
          installed: true,
          ...(!skill.on && { off: true }),
          // A linked skill's files are its folder's, so the Marketplace offers no Uninstall; Unlink is on the folder.
          ...(skill.linked && { removable: false }),
          badge: skill.on ? { text: skill.linked ? 'Linked' : 'On', tone: 'success' } : { text: 'Off', tone: 'warning' },
        })
        const skills = library.list()
        const mine = skills.filter((skill) => !skill.linked).map(row)
        // Skills agents can't use, with why, so the user can fix or delete them here.
        const broken = library.invalid().map((skill): ExtensionMarketItem => ({
          id: skill.id,
          name: skill.id,
          installed: true,
          error: `Agents don't see it: ${skill.error}. Fix its SKILL.md, or delete it.`,
          badge: { text: 'Invalid', tone: 'error' },
        }))
        mine.push(...broken)
        // Each linked folder, then the skills read from it: used, shadowed by an earlier one, or invalid.
        const shadowed = library.shadowed()
        for (const folder of library.linkedFolders()) {
          const used = skills.filter((skill) => skill.linked === folder.dir)
          const hidden = shadowed.filter((skill) => skill.linked === folder.dir).length
          mine.push({
            id: linkItem(folder.dir),
            name: `Linked · ${homePath(folder.dir, home)}`,
            installed: true,
            removable: false,
            ...(folder.error
              ? { error: folder.error }
              : {
                  description: `${used.length + hidden} ${used.length + hidden === 1 ? 'skill' : 'skills'}${hidden ? ` (${hidden} shadowed)` : ''}, read live from this folder`,
                }),
            badge: { text: 'Folder', tone: 'muted' },
          })
          mine.push(...used.map(row))
          for (const skill of shadowed.filter((s) => s.linked === folder.dir)) {
            mine.push({
              id: shadowedItem(skill),
              name: skill.title,
              description: `Not used: ${skill.by.linked ? `${homePath(skill.by.linked, home)} has` : 'your Kothar skill has'} the same name`,
              installed: true,
              off: true,
              removable: false,
              badge: { text: 'Shadowed', tone: 'warning' },
            })
          }
          for (const skill of folder.invalid) {
            mine.push({
              id: invalidLinkedItem(skill.dir),
              name: skill.id,
              installed: true,
              removable: false,
              error: `Agents don't see it: ${skill.error}. Fix its SKILL.md in ${homePath(skill.dir, home)}.`,
              badge: { text: 'Invalid', tone: 'error' },
            })
          }
        }
        const have = new Set(mine.map((item) => item.id))
        const offered = listed
          .filter((listing) => !have.has(listing.id))
          .map((listing): ExtensionMarketItem => ({
            id: listing.id,
            name: listing.name,
            description: listing.description,
            author: listing.author,
            install: { action: 'install', uses: [{ label: 'Instructions', hint: 'Agents read it when a task calls for it' }, 'Files'] },
          }))
        return [...mine, ...offered]
      },
      async render(item, { host }) {
        if (item === ADD_ITEM) return addPane(libraryOf(host), homeOf(host))
        const skill = libraryOf(host).get(item)
        if (skill) return { type: 'stack', children: [skillCard(skill, homeOf(host)), ...outcome()] }
        const broken = libraryOf(host).invalid().find((s) => s.id === item)
        if (broken) return invalidCard(broken, homeOf(host))
        const linkedPane = linkedPaneOf(libraryOf(host), item, homeOf(host))
        if (linkedPane) return linkedPane
        const listing = listed.find((l) => l.id === item)
        if (!listing) return { type: 'empty', text: 'This skill is gone.' }
        const preview = await previewOf(listing)
        return {
          type: 'stack',
          children: [
            { type: 'text', text: listing.description },
            { type: 'link', text: 'View on GitHub ↗', url: gitHubUrl(listing) },
            ...(listing.licence || listing.checked
              ? [{ type: 'text' as const, tone: 'faint' as const, small: true, text: provenance(listing) }]
              : []),
            // Install comes before the SKILL.md, as an extension's or a theme's does, so it's never a long scroll
            // away; the file still shows open under it, to read before pressing it.
            {
              type: 'row',
              children: [
                { type: 'button', label: busy ? 'Installing…' : 'Install', variant: 'primary', disabled: !!busy || 'error' in preview, action: { name: 'install' } },
              ],
            },
            ...outcome(),
            { type: 'text', tone: 'muted', small: true, text: 'Its SKILL.md, below, goes to agents as written. Read it before installing; once installed it starts on.' },
            'error' in preview
              ? { type: 'text', tone: 'error', text: `Couldn't read its SKILL.md: ${preview.error}` }
              : { type: 'card', title: 'SKILL.md', open: true, children: [{ type: 'markdown', text: preview.text }] },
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

  // The pane of a linked folder's row, a shadowed skill's or an invalid linked one's, or undefined for any other item.
  function linkedPaneOf(library: Library, item: string, home: string): ExtensionView | undefined {
    if (item.startsWith('link:')) {
      const folder = library.linkedFolders().find((f) => linkItem(f.dir) === item)
      return folder ? linkedFolderCard(folder, home, library.shadowed()) : { type: 'empty', text: 'This folder is no longer linked.' }
    }
    if (item.startsWith('shadowed:')) {
      const skill = library.shadowed().find((s) => shadowedItem(s) === item)
      return skill ? shadowedCard(skill, home) : { type: 'empty', text: 'This skill is no longer shadowed.' }
    }
    if (item.startsWith('invalid:')) {
      const skill = library.linkedFolders().flatMap((f) => f.invalid).find((s) => invalidLinkedItem(s.dir) === item)
      return skill ? invalidCard(skill, home) : { type: 'empty', text: 'This skill is gone.' }
    }
    return undefined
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
      case 'dismiss-damaged':
        return library.dismissDamaged()
      case 'reveal': {
        const dir = String(value)
        const folders = library.linkedFolders()
        const known = [
          library.root,
          ...library.list().map((s) => s.dir),
          ...library.invalid().map((s) => s.dir),
          ...library.shadowed().map((s) => s.dir),
          ...folders.flatMap((f) => [f.dir, ...f.invalid.map((s) => s.dir)]),
        ]
        if (!known.includes(dir)) {
          throw new Error(`${homePath(dir, homeOf(context.host))} isn't in your skills`)
        }
        return context.host.reveal(dir)
      }
      case 'import': {
        const from = typeof value === 'string' ? value : value && typeof value === 'object' && !Array.isArray(value) ? String(value.from ?? '') : ''
        return runImport(context, from.trim() || 'nothing', () => importAny(library, fetcher, homeOf(context.host), from))
      }
      case 'link': {
        const typed = typeof value === 'string' ? value : value && typeof value === 'object' && !Array.isArray(value) ? String(value.dir ?? '') : ''
        linkFailed = undefined
        if (!typed.trim()) return void (linkFailed = 'Type or pick a folder to link')
        try {
          library.link(expandHome(typed.trim(), homeOf(context.host)))
        } catch (error) {
          linkFailed = error instanceof Error ? error.message : String(error)
        }
        return
      }
      case 'unlink':
        return library.unlink(String(value))
      case 'copy': {
        const skill = library.get(String(value))
        if (!skill?.linked) throw new Error(`${String(value)} isn't a linked skill`)
        const from = homePath(skill.dir, homeOf(context.host))
        return runImport(context, from, () => {
          const id = library.copyLinked(skill.id, `Copied from ${homePath(skill.dir, homeOf(context.host))}`)
          return { source: from, imported: [id], skipped: [] }
        })
      }
    }
  }
}

export default createSkillsExtension()
