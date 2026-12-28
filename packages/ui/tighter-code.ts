/**
 * A second look at the app's code in the build, by Terser, before the bundler's own minifier: ~12 KB less JavaScript in
 * all, 7 KB of it (3 KB zipped) read at launch. Terser follows a value further than Oxc does: a constant used once goes
 * where it's used, a sum of constants becomes its result, and an entry nobody reads in a table that never leaves its
 * file goes. Oxc runs after it and writes the file out, which does better than either alone or the other way round.
 *
 * Terser's `unsafe` options stay off, and so do four that are on by default:
 *
 * - `reduce_funcs` and `inline` move a function used once into its caller. That's smaller still (~3 KB), but the caller
 *   may be one that runs on every key or frame, and would then make the function anew each time.
 * - `pure_getters` lets a property read nobody uses go. Some are there for what they do: React reads `clientHeight` to
 *   have the browser lay the page out.
 * - `collapse_vars` changes the order things are read in, for next to nothing.
 *
 * It runs as each file is rendered, so the file's name still follows from what's in it.
 */
import { minify, type MinifyOptions } from 'terser'
import type { Plugin } from 'vite'

export const OPTIONS: MinifyOptions = {
  module: true,
  ecma: 2020,
  compress: { reduce_funcs: false, inline: false, pure_getters: false, collapse_vars: false },
}

export function tighterCode(): Plugin {
  return {
    name: 'kothar-tighter-code',
    apply: 'build',
    async renderChunk(code, _chunk, { sourcemap }) {
      const out = await minify(code, { ...OPTIONS, sourceMap: !!sourcemap })
      return { code: out.code!, map: sourcemap ? (out.map as string) : null }
    },
  }
}
