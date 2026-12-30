import type { Extension, ExtensionContext, ExtensionHost } from '@kothar/extension-api'
import { expect, it } from 'vitest'
import { openBusy } from './extension-busy.ts'
import { copyOf, hostOfCopy } from './extension-copy.ts'

const forever = () => new Promise<never>(() => {})
const base: Extension = { id: 'one', name: 'One', description: '', enabledByDefault: false }

// What Kothar says of an extension with these fields, once `begin` has started something in it.
function busyWith(fields: Partial<Extension>, begin: (extension: Extension, host: ExtensionHost) => unknown = () => {}, deps: { held?: string[]; popup?: boolean; unsent?: boolean } = {}) {
  const extension = copyOf({ ...base, ...fields } as Extension, [])
  const host = hostOfCopy(extension, { requestPermission: forever, askUser: forever, fetchAll: forever, whenOnline: forever } as unknown as ExtensionHost)
  const reasonOf = openBusy({
    contextOf: () => ({}) as ExtensionContext,
    chatName: (id) => (id === 'c1' ? 'Blog' : undefined),
    heldBy: () => deps.held ?? [],
    popupOpen: () => deps.popup === true,
    unsentIn: () => deps.unsent === true,
  })
  void begin(extension, host)
  return reasonOf(extension)
}

it.each<[string, Parameters<typeof busyWith>, string | undefined]>([
  ['nothing', [{}], undefined],
  ['a question it asked', [{}, (_e, host) => host.askUser!('c1', [])], 'you answer it in Blog'],
  ['a permission it asked for, in a chat that is gone', [{}, (_e, host) => host.requestPermission('c2', {} as never)], 'you answer it'],
  ['a chat that waits for it', [{}, undefined, { held: ['Blog'] }], 'Blog stops waiting for it'],
  ['its download', [{ setup: { description: '', check: async () => ({ ready: false }), install: forever } }, (e) => (e.setup as any).install()], 'its download finishes'],
  ['its data upgrade', [{ upgrades: { run: forever } as never }, (e) => (e as any).upgrades.run()], 'it finishes updating your data'],
  ['its tool', [{ tools: [{ name: 't', description: '', inputSchema: { type: 'object' }, offered: () => true, run: forever }] }, (e) => (e.tools as any)[0].run()], 'an agent finishes using it'],
  ['its open popup', [{}, undefined, { popup: true }], 'you close it'],
  ['what is typed in it and not sent', [{}, undefined, { popup: true, unsent: true }], 'you finish typing in it'],
  ['a call into Kothar', [{}, (_e, host) => (host as any).fetchAll()], 'it finishes what it’s doing'],
  ['only waiting to be online', [{}, (_e, host) => host.whenOnline()], undefined],
  ['its onStart, which may never end', [{ onStart: forever }, (e) => e.onStart!({} as never)], undefined],
  ['its own word, on one line and cut', [{ busy: () => `the ${'long '.repeat(40)}\nbuild ends.` }], `the ${'long '.repeat(20)}`.slice(0, 100)],
  ['a busy that answers with something else', [{ busy: () => true as never }], 'it finishes what it’s doing'],
])('%s', (_name, args, words) => expect(busyWith(...args)).toBe(words))

it('asks an async busy, which can’t be read, without it counting as work', () => {
  expect(busyWith({ busy: (async () => undefined) as never })).toBe('it finishes what it’s doing')
  expect(busyWith({}, (e) => e.busy?.({} as never))).toBeUndefined()
})
