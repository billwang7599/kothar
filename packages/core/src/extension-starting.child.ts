// A process for extension-starting.test.ts: loads the community extensions of the main folder it's given and opens the
// core over them, as main.ts does, until an extension that never gives the turn back freezes it. The test ends it.
// With an extension named, it turns that one on as its switch does, once 'started' is sent.
import { sandboxingMachine } from './adapters/test-machine.ts'
import { createFakeAdapter } from './adapters/fake.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { openCore } from './core.ts'
import { savedOn } from './main.ts'

const garage = process.argv[2]!
const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id))
// Sent before going on: an onStart that never ends would keep it from leaving.
await new Promise((sent) => process.send!('imported', sent))
const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [], community })
core.setWorkFolder(`${garage}/work`)
await core.refreshEngines()
await new Promise((sent) => process.send!('started', sent))
const turnedOn = process.argv[3]
if (turnedOn) core.handle({ type: 'extension.setEnabled', extensionId: turnedOn, enabled: true }, () => {})
