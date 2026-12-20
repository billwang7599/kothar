// The perf check's gate and verdict (perf/gate.ts): a down test machine skips, a real slowdown still fails.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { decide, DOWN_NOTE, DROPPED_NOTE, probe, verdict } from '../perf/gate.ts'

const runner = (status: string, label = 'kothar-perf') => ({ name: 'kothar-ci', status, labels: [{ name: 'self-hosted' }, { name: label }] })

test('an online kothar-perf runner lets the timed check run', () => {
  assert.deepEqual(decide({ kind: 'runners', runners: [runner('online')] }), { run: true, summary: '' })
})

test('an offline runner, or none, skips with the server-down note', () => {
  for (const runners of [[runner('offline')], [], [runner('online', 'other')]]) {
    const gate = decide({ kind: 'runners', runners })
    assert.equal(gate.run, false)
    assert.match(gate.summary, /Speed check skipped: test server down/)
    assert.match(gate.summary, /doesn't block the PR/)
  }
})

test("GitHub's runner list not answering skips too", () => {
  const gate = decide({ kind: 'unreachable', message: 'no answer in 20 s' })
  assert.equal(gate.run, false)
  assert.match(gate.summary, /no answer in 20 s/)
})

test('without a token that can read runners, the check runs as before and says what to add', () => {
  for (const seen of [{ kind: 'no-token' } as const, { kind: 'denied', status: 403 } as const]) {
    const gate = decide(seen)
    assert.equal(gate.run, true)
    assert.match(gate.warning ?? '', /PERF_RUNNER_TOKEN/)
  }
})

test('the probe gives up within its timeout on a host that never answers', async () => {
  // A server that accepts the connection and never replies, like a firewall black hole.
  const server = createServer(() => {}).listen(0)
  await new Promise((r) => server.once('listening', r))
  const { port } = server.address() as { port: number }
  const started = Date.now()
  const seen = await probe({ PERF_RUNNER_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: `http://127.0.0.1:${port}` }, 300)
  server.closeAllConnections()
  server.close()
  assert.equal(seen.kind, 'unreachable')
  assert.ok(Date.now() - started < 5000)
  assert.equal(decide(seen).run, false)
})

test('the probe reads every page of runners', async () => {
  const pages = [[runner('offline')], [runner('online')]]
  const server = createServer((req, res) => {
    const page = Number(new URL(req.url!, 'http://x').searchParams.get('page'))
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ total_count: 2, runners: pages[page - 1] ?? [] }))
  }).listen(0)
  await new Promise((r) => server.once('listening', r))
  const { port } = server.address() as { port: number }
  const seen = await probe({ PERF_RUNNER_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: `http://127.0.0.1:${port}` }, 5000)
  server.close()
  assert.equal(seen.kind, 'runners')
  assert.equal(decide(seen).run, true)
})

test('a measured slowdown fails, whatever else happened', () => {
  assert.equal(verdict({ gateRun: 'true', result: 'failure', measured: 'slower' }).pass, false)
})

test('a measured pass, a busy machine and docs-only pass quietly', () => {
  for (const measured of ['ok', 'busy', 'docs']) assert.deepEqual(verdict({ gateRun: 'true', result: 'success', measured }), { pass: true, summary: '' })
})

test('a skipped gate (server down, or a fork) passes without a note of its own', () => {
  assert.equal(verdict({ gateRun: 'false', result: 'skipped', measured: '' }).pass, true)
  assert.equal(verdict({ gateRun: '', result: 'skipped', measured: '' }).pass, true)
})

test('a server that drops mid-run passes as skipped, not as a slowdown', () => {
  const lost = verdict({ gateRun: 'true', result: 'failure', measured: '', steps: [{ name: 'run', conclusion: null }], annotations: ['The self-hosted runner: kothar-ci lost communication with the server.'] })
  assert.equal(lost.pass, true)
  assert.match(lost.summary, new RegExp(DROPPED_NOTE.slice(1)))
  const offline = verdict({ gateRun: 'true', result: 'failure', measured: '', steps: [{ name: 'run', conclusion: 'failure' }], runnerOnline: false })
  assert.equal(offline.pass, true)
})

test('a step that broke on its own, with the server still up, fails', () => {
  const v = verdict({ gateRun: 'true', result: 'failure', measured: '', steps: [{ name: 'npm ci', conclusion: 'failure' }], annotations: [], runnerOnline: true })
  assert.equal(v.pass, false)
  assert.match(v.summary, /broke before it measured/)
})

test('the notes say what happened in plain words', () => {
  assert.equal(DOWN_NOTE, 'speed check skipped: test server down')
})
