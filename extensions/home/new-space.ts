// The space an agent asks to make (create_chat): checked and settled before the user is asked, so what the card shows is
// what's made.
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { ExtensionPermissionRequest } from '@kothar/extension-api'

export type NewSpace = { name: string; prompt?: string; folders?: string[]; files?: string[]; engine?: string }

/** What the space may do without asking, by name and in a line (host.newSpacePermissions). */
type Permissions = { name: string; about: string }

type Kind = 'folder' | 'file'
// is: which folder it was when the user was asked. A file is known by its path: editors save one by replacing it.
type Place = { path: string; kind: Kind; is: string }

const lookAt = (path: string, kind: Kind) => {
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!(kind === 'folder' ? stat?.isDirectory() : stat?.isFile())) return undefined
  return { real: realpathSync(path), is: kind === 'folder' ? `${stat!.dev}:${stat!.ino}` : '' }
}

// Real paths, so a link or `..` shows where it leads. One with a line break could pass for another line of the card, and
// the core trims the spaces around a path, which would attach another.
function placesOf(paths: string[] | undefined, kind: Kind): Place[] {
  const places = new Map<string, Place>()
  for (const given of paths ?? []) {
    if (!isAbsolute(given)) throw new Error(`The path must be absolute: ${given}`)
    const found = lookAt(given, kind)
    if (!found) throw new Error(`No such ${kind}: ${given}; create_chat attaches existing ${kind}s only`)
    const { real: path, is } = found
    if (path !== path.trim() || /\p{Cc}|[\u2028\u2029]/u.test(path)) {
      throw new Error(`This ${kind} can't be attached, as its path has a line break or a space at its end: ${JSON.stringify(path)}`)
    }
    places.set(path, { path, kind, is })
  }
  return [...places.values()]
}

export function plannedSpace(asked: NewSpace) {
  const name = asked.name.trim().replace(/\s+/g, ' ')
  if (!name) throw new Error('A space needs a name')
  const folders = placesOf(asked.folders, 'folder')
  const files = placesOf(asked.files, 'file')
  return {
    name,
    folders: folders.map(({ path }) => path),
    files: files.map(({ path }) => path),
    engine: asked.engine,
    prompt: asked.prompt?.trim() ? asked.prompt : undefined,
    /** Throws if a path no longer is what the user was shown. */
    checkUnchanged() {
      for (const { path, kind, is } of [...folders, ...files]) {
        const now = lookAt(path, kind)
        if (now?.real === path && now.is === is) continue
        throw new Error(`${path} changed while the user was asked, so no space was made. Ask again if it's still wanted.`)
      }
    },
  }
}

/** The card: the message last, whole, so nothing written in it can pass for the folders above it. */
export function spaceAsk({ name, folders, files, engine, prompt }: ReturnType<typeof plannedSpace>, permissions: Permissions): ExtensionPermissionRequest {
  const parts = [
    ...(folders.length ? [`Folders it can work in:\n${folders.join('\n')}`] : []),
    ...(files.length ? [`Files it can read:\n${files.join('\n')}`] : []),
    ...(folders.length || files.length ? [] : ['No folders or files.']),
    `Permissions: ${permissions.name}\n${permissions.about}`,
    ...(engine === undefined ? [] : [`Engine: ${engine}`]),
    prompt === undefined ? 'No first message: it waits for yours.' : `First message:\n${prompt}`,
  ]
  return {
    name: `Make the space "${name}"`,
    summary: parts.join('\n\n'),
    kind: 'other',
    input: { name, folders, files, engine, prompt },
    buttons: { allow: 'Make space', deny: 'Don’t make it' },
  }
}
