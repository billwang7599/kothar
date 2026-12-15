// The community extensions Kothar ships with: each is its own repo, and Kothar carries one pinned release of it in
// extensions/<id>/ (the release's manifest.json and main.mjs, unchanged), pinned in extensions/bundled.json by repo, tag
// and sha256. The core loads them like its own extensions (extensions.ts, loadExtensions), held to their manifests.
//
//   node scripts/bundled-extensions.mjs                       checks every pin against the files (CI runs this)
//   node scripts/bundled-extensions.mjs pin <id> <repo> <tag> downloads that release into extensions/<id>/ and pins it
//
// Moving a pin is how a new release of a bundled extension reaches users: in a Kothar update they choose to install.
// Kothar itself never asks GitHub about these.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const extensions = join(root, 'extensions')
const pins = join(extensions, 'bundled.json')
const FILES = ['manifest.json', 'main.mjs']
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const read = () => JSON.parse(readFileSync(pins, 'utf8'))

export function problems() {
  const pinned = read()
  const found = []
  for (const [id, pin] of Object.entries(pinned)) {
    const dir = join(extensions, id)
    if (existsSync(join(dir, 'index.ts'))) found.push(`extensions/${id} has an index.ts; a bundled extension's source lives in ${pin.repo}`)
    for (const file of FILES) {
      const path = join(dir, file)
      if (!existsSync(path)) {
        found.push(`extensions/${id}/${file} is missing: run node scripts/bundled-extensions.mjs pin ${id} ${pin.repo} ${pin.tag}`)
        continue
      }
      if (sha256(readFileSync(path)) !== pin.sha256?.[file]) {
        found.push(`extensions/${id}/${file} isn't ${pin.repo}'s ${pin.tag}: pin a release instead of editing the files`)
      }
    }
    const manifest = existsSync(join(dir, 'manifest.json')) ? JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) : {}
    if (manifest.id !== undefined && manifest.id !== id) found.push(`extensions/${id}/manifest.json calls it "${manifest.id}"`)
    if (manifest.version !== undefined && `v${manifest.version}` !== pin.tag) found.push(`extensions/${id} is version ${manifest.version}, not ${pin.tag}`)
  }
  for (const id of readdirSync(extensions)) {
    if (existsSync(join(extensions, id, 'main.mjs')) && !pinned[id]) found.push(`extensions/${id}/main.mjs isn't pinned in extensions/bundled.json`)
  }
  return found
}

async function pin(id, repo, tag) {
  const dir = join(extensions, id)
  mkdirSync(dir, { recursive: true })
  const sums = {}
  for (const file of FILES) {
    const url = `https://github.com/${repo}/releases/download/${tag}/${file}`
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    writeFileSync(join(dir, file), bytes)
    sums[file] = sha256(bytes)
  }
  const pinned = read()
  pinned[id] = { repo, tag, sha256: sums }
  const sorted = Object.fromEntries(Object.entries(pinned).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(pins, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(`Pinned ${id} to ${repo} ${tag}`)
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'pin') {
    if (args.length !== 3) throw new Error('Usage: node scripts/bundled-extensions.mjs pin <id> <owner/repo> <tag>')
    await pin(...args)
  } else {
    const found = problems()
    for (const problem of found) console.error(`FAIL ${problem}`)
    if (found.length) process.exit(1)
    console.log(`ok   ${Object.entries(read()).map(([id, { tag }]) => `${id} ${tag}`).join(', ')}`)
  }
}
