// The replay gives byte-identical output run after run: the frozen conversations, the recorded model calls and
// Kothar's memory code are all it reads, and a model call it hasn't recorded fails it rather than being made.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const replay = (out: string) => execFileSync(process.execPath, ['src/replay.ts', '--out', out], { cwd: new URL('..', import.meta.url), stdio: 'pipe' })

test('two replays write byte-identical results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-bench-determinism-'))
  try {
    replay(join(dir, 'a'))
    replay(join(dir, 'b'))
    const files = readdirSync(join(dir, 'a')).sort()
    assert.deepEqual(files, ['recall.jsonl', 'report.md', 'summaries.jsonl', 'turns.jsonl'])
    assert.deepEqual(readdirSync(join(dir, 'b')).sort(), files)
    for (const file of files) assert.ok(readFileSync(join(dir, 'a', file)).equals(readFileSync(join(dir, 'b', file))), `${file} differs`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
