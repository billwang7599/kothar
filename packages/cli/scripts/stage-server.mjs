// Builds the self-hosted Kothar server (npm run package:server): build/server/kothar-server/ and a .tar.gz of it with
// its sha256, for scripts/install-server.sh --from. It's what the desktop build bundles (packages/desktop/scripts/
// stage.mjs), without Electron or the window: the server runs the core headless and other computers bring their own
// window.
//
//   VERSION              the app version (packages/desktop/package.json)
//   lib/kothar.mjs       the kothar command with the core, bundled (plus chunks it loads on demand), so no workspace
//                        package sits in node_modules (Node won't strip TypeScript there)
//   bin/kothar           runs it from this folder, wherever it is
//   extensions/<id>/     the built-in extensions as erasable TypeScript, without tests; the core imports each index.ts
//   node_modules/        only what those extensions import at runtime, at the locked versions
//   ui/                  the built UI, which phones open over Tailscale
//   service/             the systemd user unit and the launchd agent
//   install-server.sh    the installer
//
// It needs Node.js 26 or newer on the server (the extensions are TypeScript Node strips as it loads them). Nothing is
// uploaded or published. No engine is in it: each comes from its maker, through `kothar server engines install`.
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'

const cli = fileURLToPath(new URL('..', import.meta.url))
const repo = join(cli, '..', '..')
const outer = join(repo, 'build', 'server')
const out = join(outer, 'kothar-server')
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const version = read(join(repo, 'packages', 'desktop', 'package.json')).version

rmSync(outer, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

await build({
  input: join(cli, 'src', 'main.ts'),
  platform: 'node',
  external: [/^node:/],
  // Bundled, the core's `if (import.meta.main)` start (node core-process.ts) would run a second core inside every command.
  transform: { define: { 'import.meta.main': 'false' } },
  output: { dir: join(out, 'lib'), entryFileNames: 'kothar.mjs', chunkFileNames: '[name]-[hash].mjs', format: 'esm', sourcemap: true },
  logLevel: 'warn',
})

writeFileSync(join(out, 'VERSION'), `${version}\n`)
mkdirSync(join(out, 'bin'))
writeFileSync(
  join(out, 'bin', 'kothar'),
  `#!/bin/sh
# Runs Kothar's server from this folder. scripts/install-server.sh writes its own launcher in ~/.local/bin instead.
root=$(cd "$(dirname "$0")/.." && pwd)
KOTHAR_EXTENSIONS_DIR="$root/extensions" exec node "$root/lib/kothar.mjs" "$@"
`,
)
chmodSync(join(out, 'bin', 'kothar'), 0o755)
cpSync(join(cli, 'service'), join(out, 'service'), { recursive: true })
cpSync(join(repo, 'scripts', 'install-server.sh'), join(out, 'install-server.sh'))
chmodSync(join(out, 'install-server.sh'), 0o755)

// The built-in extensions and what they import, as the desktop build copies them.
const extensionsSrc = join(repo, 'extensions')
const runtimeDeps = {}
for (const id of readdirSync(extensionsSrc).sort()) {
  const dir = join(extensionsSrc, id)
  if (!existsSync(join(dir, 'index.ts'))) continue
  cpSync(dir, join(out, 'extensions', id), {
    recursive: true,
    filter: (path) => !/\.test\.ts$/.test(path) && !path.split(/[\\/]/).includes('node_modules'),
  })
  const pkg = join(dir, 'package.json')
  if (existsSync(pkg)) Object.assign(runtimeDeps, read(pkg).dependencies)
}
// The built UI, for phones that open Kothar from this server (Settings → Paired devices): served from ui/ beside
// extensions/ (serverUiDir in the core's core-process.ts). Built first when it isn't.
const uiDist = join(repo, 'packages', 'ui', 'dist')
if (!existsSync(join(uiDist, 'index.html'))) {
  const built = spawnSync('npm', ['run', 'build', '-w', '@kothar/ui'], { cwd: repo, stdio: 'inherit' })
  if (built.status !== 0) throw new Error('Building the UI failed')
}
cpSync(uiDist, join(out, 'ui'), { recursive: true })

const copied = new Set()
function copyPackage(name, from) {
  let dir = from
  while (!existsSync(join(dir, 'node_modules', name, 'package.json'))) {
    if (dir === repo || dirname(dir) === dir) throw new Error(`${name} isn't installed; run npm install`)
    dir = dirname(dir)
  }
  const src = join(dir, 'node_modules', name)
  if (copied.has(src)) return
  copied.add(src)
  cpSync(src, join(out, src.slice(repo.length + 1)), { recursive: true, dereference: true, filter: (path) => !path.startsWith(join(src, 'node_modules')) })
  const pkg = read(join(src, 'package.json'))
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    try {
      copyPackage(dep, src)
    } catch (error) {
      if (!(dep in (pkg.optionalDependencies ?? {}))) throw error
    }
  }
}
// Extensions import Kothar's own packages for types only (the core hands them the API), so those aren't copied.
for (const name of Object.keys(runtimeDeps).filter((name) => !name.startsWith('@kothar/'))) copyPackage(name, extensionsSrc)
writeFileSync(join(out, 'package.json'), `${JSON.stringify({ name: 'kothar-server', version, private: true, type: 'module', dependencies: runtimeDeps }, null, 2)}\n`)

const tarball = join(outer, `kothar-server-${version}.tar.gz`)
const tar = spawnSync('tar', ['-czf', tarball, '-C', outer, 'kothar-server'], { stdio: 'inherit' })
if (tar.status !== 0) throw new Error('tar failed')
const sum = createHash('sha256').update(readFileSync(tarball)).digest('hex')
writeFileSync(`${tarball}.sha256`, `${sum}  kothar-server-${version}.tar.gz\n`)
console.log(`Built ${tarball}\nsha256 ${sum}`)
