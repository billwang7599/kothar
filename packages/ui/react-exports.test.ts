// @vitest-environment node
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { build } from 'rolldown'
import { expect, test } from 'vitest'
import { reactExports } from './react-exports.ts'

const require = createRequire(import.meta.url)

// Every way the app and its libraries take React: by name, as a namespace (Radix looks some hooks up in it by a made-up
// name), as the default, and with require (react-dom).
const ENTRY = `
  import React, { useState } from 'react'
  import * as all from 'react'
  import { jsx } from 'react/jsx-runtime'
  import { createPortal } from 'react-dom'
  import own from 'uses-require'
  const pick = (name) => all[name]
  export const element = jsx('b', { children: 'hi' })
  export const names = Object.keys(all)
  export const same = [useState === React.useState, pick('useId') === React.useId, own === React, all.useRef === own.useRef]
  export const missing = pick('noSuchHook')
  export const portal = typeof createPortal
`

test('the build gives React as plain exports, all of them, and there is still one React', async () => {
  const { output } = await build({
    input: 'entry',
    cwd: import.meta.dirname,
    write: false,
    platform: 'browser',
    transform: { define: { 'process.env.NODE_ENV': '"production"' } },
    plugins: [
      reactExports() as never,
      {
        name: 'files',
        resolveId: (id) => (id === 'entry' ? `${import.meta.dirname}/entry.js` : id === 'uses-require' ? `${import.meta.dirname}/uses-require.cjs` : null),
        load: (id) => (id.endsWith('entry.js') ? ENTRY : id.endsWith('uses-require.cjs') ? "module.exports = require('react')" : null),
      },
    ],
    output: { format: 'iife', name: 'out' },
  })
  const { code } = output[0]
  const out = runInNewContext(`${code}\nout`, { console, setTimeout, clearTimeout, MessageChannel, queueMicrotask }) as Record<string, any>
  expect(out.same).toEqual([true, true, true, true])
  expect(out.element.type).toBe('b')
  expect(out.missing).toBeUndefined()
  expect(out.portal).toBe('function')
  expect([...out.names].sort()).toEqual([...new Set([...Object.keys(require('react')), 'default'])].sort())
  // The whole point: no call goes through the wrapper.
  expect(code).not.toMatch(/\(0, ?\w+\.(jsx|useState|createPortal)\)/)
})
