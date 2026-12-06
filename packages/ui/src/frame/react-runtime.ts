/**
 * Kothar's React runtime for a sandboxed page (the html view's libraries: ['react']), served as /frame/react.js and
 * bundled offline. The page's component is in <script type="text/jsx"> (or text/babel, text/tsx): this turns its JSX
 * and TypeScript into plain JS with Sucrase, runs it as an inline script (the frame's policy allows inline scripts but
 * not eval), and draws its default export into #root. It imports react, react-dom and the add-ons in FRAME_ADDONS,
 * whose scripts it loads first, and kothar, the page kit's components; anything else throws a clear error. Its errors go to Kothar's window by postFrameError.
 */
// oxlint-disable-next-line no-restricted-imports -- hands all of React to an artifact's page; Kothar's UI uses none of it
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import * as JsxRuntime from 'react/jsx-runtime'
import { transform } from 'sucrase'
import { addonsIn, FRAME_ADDONS, type FrameAddon } from './addons.ts'
import { KIT_COMPONENTS } from './kit-react.ts'
import { postFrameError } from './report.ts'

const MODULES: Record<string, unknown> = {
  react: React,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
  'react/jsx-runtime': JsxRuntime,
  // The page kit's pieces (kit-react.ts), drawn in the kit's classes, which a themed page has.
  kothar: KIT_COMPONENTS,
}

const SOURCES = 'script[type="text/jsx"], script[type="text/babel"], script[type="text/tsx"]'

const IMPORTABLE = ['react', 'react-dom', 'kothar', ...Object.keys(FRAME_ADDONS)].join(', ')

// Where this script came from: the add-ons sit beside it.
const BASE = (document.currentScript as HTMLScriptElement | null)?.src ?? location.href

type Module = { exports: Record<string, unknown> }
type Runtime = { require: (name: string) => unknown; define: (name: string, module: unknown) => void; fail: (error: unknown) => void; module?: Module }
const runtime: Runtime = {
  require(name) {
    if (Object.hasOwn(MODULES, name)) return MODULES[name]
    throw new Error(`"${name}" can't be imported here: Kothar runs this offline, with only ${IMPORTABLE}. Write it without "${name}".`)
  },
  define(name, module) {
    MODULES[name] = module
  },
  fail: postFrameError,
}
Object.assign(window, { React, __kothar: runtime })
// React hands errors from event handlers and effects to reportError from this script, where the page would see them muted.
window.reportError = (error: unknown) => {
  console.error(error)
  postFrameError(error)
}

/** Loads an add-on's script, which defines its module. */
function load(name: FrameAddon) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = new URL(`${FRAME_ADDONS[name]}.js`, BASE).href
    script.onload = () => resolve()
    script.onerror = () => reject(new Error(`Kothar couldn't load "${name}" for this page`))
    document.head.append(script)
  })
}

/** The page's code as a CommonJS module body, its imports mapped to the runtime's. */
function compile(source: string) {
  return transform(source, { transforms: ['jsx', 'typescript', 'imports'], jsxRuntime: 'automatic', production: true }).code
}

async function run() {
  const sources = [...document.querySelectorAll<HTMLScriptElement>(SOURCES)]
  if (!sources.length) return
  const module: Module = { exports: {} }
  runtime.module = module
  let compiled: string[]
  try {
    compiled = sources.map((source) => compile(source.textContent ?? ''))
    await Promise.all(addonsIn(compiled.join('\n'), (name) => Object.hasOwn(MODULES, name)).map(load))
  } catch (error) {
    postFrameError(error)
    return
  }
  for (const code of compiled) {
    const script = document.createElement('script')
    script.textContent = `try {\n(function (require, module, exports) {\n${code}\n})(__kothar.require, __kothar.module, __kothar.module.exports)\n} catch (error) { __kothar.fail(error) }`
    document.body.append(script)
  }
  const exported = module.exports
  const Component = (exported.default ?? exported.App ?? Object.values(exported).find((v) => typeof v === 'function')) as
    | React.ComponentType
    | undefined
  if (typeof Component !== 'function') return
  let root = document.getElementById('root')
  if (!root) {
    root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
  }
  ReactDOMClient.createRoot(root, { onUncaughtError: (error) => postFrameError(error) }).render(React.createElement(Component))
}

if (document.readyState === 'loading') addEventListener('DOMContentLoaded', () => void run())
else void run()
