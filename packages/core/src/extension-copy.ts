// One loaded copy of a community extension's code. Updating an extension while Kothar runs loads a second copy beside
// the first, and Node never unloads either, so each copy is known by its own Extension object: what it was allowed to
// use as it loaded, what it's in the middle of, and whether another copy took its place. A replaced copy is refused by
// Kothar from then on, wherever it kept its host: a late call can't act in the new copy's name.
import type { Extension, ExtensionHost, ExtensionUse } from '@kothar/extension-api'

/** What a copy has going: an agent's call to one of its tools, a question to the user, its download, its upgrade… */
export type CopyWork = { kind: 'tool' | 'answer' | 'download' | 'upgrade' | 'other'; chatId?: string }

type Copy = { name: string; uses: readonly ExtensionUse[]; work: Set<CopyWork>; replaced: boolean; told: boolean; quiet: Set<() => void>; given: WeakMap<object, object> }

/** A call from a copy that was replaced or uninstalled. Nothing the user can act on, so it's never shown to them. */
export class ReplacedCopyError extends Error {}

const copies = new WeakMap<Extension, Copy>()

/** The copy's Extension, for Kothar to use in place of what its main.mjs exported: the same, with what it runs counted. */
export function copyOf(exported: Extension, uses: readonly ExtensionUse[]): Extension {
  const copy: Copy = { name: exported.name, uses: [...uses], work: new Set(), replaced: false, told: false, quiet: new Set(), given: new WeakMap() }
  const extension = wrapped(exported, (fn, self, args, path) => counted(copy, workIn(path), () => Reflect.apply(fn, self, args)))
  copies.set(extension, copy)
  return extension
}

/** What the copy may use: its own manifest's list, whatever version is installed since. Undefined for Kothar's own. */
export const usesOfCopy = (extension: Extension) => copies.get(extension)?.uses

/** What it has going now. Its onStart doesn't count: it may go on for as long as the extension runs. Nor does asking it. */
export const workOf = (extension: Extension): CopyWork[] => [...(copies.get(extension)?.work ?? [])]

/** Calls back each time the last thing it had going ends. Returns how to stop. */
export function onQuiet(extension: Extension, listener: () => void): () => void {
  copies.get(extension)?.quiet.add(listener)
  return () => void copies.get(extension)?.quiet.delete(listener)
}

export const isReplaced = (extension: Extension) => copies.get(extension)?.replaced === true

/** From now on Kothar refuses it (true), or takes its calls again (false: the copy meant to replace it didn't start). */
export function setReplaced(extension: Extension, replaced: boolean) {
  const copy = copies.get(extension)
  if (copy) copy.replaced = replaced
}

// Kothar's calls that wait for the user, and those that wait for something that may never come.
const ASKS: readonly string[] = ['requestPermission', 'askUser'] satisfies (keyof ExtensionHost)[]
const NOT_WORK: readonly string[] = ['whenOnline'] satisfies (keyof ExtensionHost)[]
// Those that give back more of Kothar, or another extension's functions, which it would otherwise keep using.
const GIVES: readonly string[] = ['chatStorage', 'everyChatStorage', 'use'] satisfies (keyof ExtensionHost)[]

/** A copy's own host: refused once the copy is replaced, with what it waits for counted. */
export function hostOfCopy(extension: Extension, host: ExtensionHost): ExtensionHost {
  const copy = copies.get(extension)
  if (!copy) return host
  const refuse = refusal(copy)
  return wrapped(host, (fn, self, args, path) => {
    refuse()
    const name = path[0]!
    const run = () => Reflect.apply(fn, self, args) as unknown
    if (GIVES.includes(name)) return given(copy, run(), refuse)
    if (NOT_WORK.includes(name)) return run()
    return counted(copy, ASKS.includes(name) ? { kind: 'answer', chatId: String(args[0]) } : { kind: 'other' }, run)
  })
}

/** Something more this copy hands Kothar while it runs (its toolsFor's tools, what it shares with host.provide). */
export function ofCopy<T>(extension: Extension, value: T, kind: CopyWork['kind']): T {
  const copy = copies.get(extension)
  if (!copy || !canWrap(value, true)) return value
  const refuse = refusal(copy)
  return wrapped(value, (fn, self, args) => (refuse(), counted(copy, { kind }, () => Reflect.apply(fn, self, args))))
}

const refusal = (copy: Copy) => () => {
  if (!copy.replaced) return
  const why = `This copy of ${copy.name} was replaced, so it can't use Kothar any more: its onStop should end all it started`
  // For whoever makes it. Once, as a forgotten timer would say it for good.
  if (!copy.told) console.error(why)
  copy.told = true
  throw new ReplacedCopyError(why)
}

// Kept by what it wraps, so asking for the same thing twice gives the same thing.
function given(copy: Copy, value: unknown, refuse: () => void): unknown {
  if (!canWrap(value, true)) return value
  const known = copy.given.get(value) ?? wrapped(value, (fn, self, args) => (refuse(), Reflect.apply(fn, self, args)))
  copy.given.set(value, known)
  return known
}

// What a call into the extension is, by where in its Extension the function was. Undefined: not counted.
function workIn(path: readonly string[]): CopyWork | undefined {
  const [field, ...rest] = path
  if (field === 'onStart' || field === 'onStop' || field === 'busy') return undefined
  if (field === 'tools') return { kind: 'tool' }
  if (field === 'setup' && rest[0] !== 'check') return { kind: 'download' }
  return { kind: field === 'upgrades' ? 'upgrade' : 'other' }
}

function counted(copy: Copy, work: CopyWork | undefined, run: () => unknown): unknown {
  const result = run()
  if (!work || !(result instanceof Promise)) return result
  copy.work.add(work)
  // The caller gets this one, so an error nobody catches is still unhandled, and shown (extension-errors.ts).
  return result.finally(() => {
    copy.work.delete(work)
    if (!copy.work.size) for (const listener of [...copy.quiet]) listener()
  })
}

type Call = (fn: (...args: unknown[]) => unknown, self: unknown, args: unknown[], path: readonly string[]) => unknown

// anything: a class's instance or a function too, as what an extension shares can be; else only plain objects and lists.
function canWrap(value: unknown, anything: boolean): value is object {
  if (typeof value === 'function') return anything
  if (typeof value !== 'object' || value === null) return false
  if (Array.isArray(value)) return true
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null || (anything && !(value instanceof Promise))
}

/**
 * The same value with every function in it, however deep, called through `call`. It stays live (what the extension
 * changes in its own object shows here), and its functions still see their own object as `this`.
 */
function wrapped<T extends object>(root: T, call: Call): T {
  const made = new WeakMap<object, object>()
  const raw = new WeakMap<object, object>()
  const wrap = (value: object, path: readonly string[]): object => {
    const known = made.get(value)
    if (known) return known
    const proxy = typeof value === 'function' ? wrapFunction(value as (...args: unknown[]) => unknown, path) : wrapObject(value, path)
    made.set(value, proxy)
    raw.set(proxy, value)
    return proxy
  }
  const wrapFunction = (fn: (...args: unknown[]) => unknown, path: readonly string[]) =>
    function (this: unknown, ...args: unknown[]) {
      return call(fn, (typeof this === 'object' && this !== null && raw.get(this)) || this, args, path)
    }
  const wrapObject = (value: object, path: readonly string[]): object => {
    // A proxy must give back a frozen object's own values as they are, so it stands on a copy, which is as good.
    const target = Object.isFrozen(value) && canWrap(value, false) ? (Array.isArray(value) ? [...value] : { ...value }) : value
    const list = Array.isArray(target)
    return new Proxy(target, {
      get(_target, key) {
        const found: unknown = Reflect.get(target, key, target)
        // A list's own methods, and what every object has, are JavaScript's.
        if (typeof key === 'symbol' || (list && !Object.hasOwn(target, key)) || found === (Object.prototype as Record<string, unknown>)[key]) return found
        if (typeof found !== 'function' && !canWrap(found, false)) return found
        const own = Object.getOwnPropertyDescriptor(target, key)
        if (own && !own.configurable && own.writable === false) return found
        return wrap(found as object, list ? path : [...path, key])
      },
    })
  }
  return wrap(root, []) as T
}
