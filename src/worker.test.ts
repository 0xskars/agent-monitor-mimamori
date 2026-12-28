import { readFileSync } from 'node:fs'
import { afterEach, assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'

// No orca CLI: the worker must still list agents from the plugin API, and these tests never reach
// the real Orca on the machine that runs them.
process.env.ORCA_CLI_COMMAND = '/nonexistent/orca'
// The worker reads ORCA_CLI_COMMAND as it loads; a static import would run before the line above.
const main = await import('./worker')

const WORKSPACES = {
  workspaces: [
    {
      id: 'folder:demo',
      kind: 'folder',
      name: 'demo workspace',
      path: '/tmp/demo',
      branch: null,
      hostId: null,
      status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 }
    }
  ],
  truncated: false
}

function host(settings: Record<string, string | boolean>) {
  return mockHost({
    settings: { 'outside.enabled': false, ...settings },
    results: {
      'workspace.list': WORKSPACES,
      'agents.list': {
        agents: [{ terminalId: 'term_a', title: 'π - Fix the build - demo', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: null, task: null }]
      },
      'terminal.list': { terminals: [{ id: 'term_a', title: 'claude' }], truncated: false },
      'agent.listSessions': { sessions: [], truncated: false },
      'terminal.focus': { focused: true },
      'terminal.close': { closed: true },
      'statusBar.update': { ok: true }
    }
  })
}

// Each worker samples on a timer; stop it even when an assertion fails.
let worker: TestWorker | undefined
const realFetch = globalThis.fetch
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  globalThis.fetch = realFetch
})

/** Stands in for the network: counts requests and answers each with what `answer` gives. */
function fakeFetch(answer: () => Promise<Response>): { urls: string[] } {
  const seen = { urls: [] as string[] }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seen.urls.push(String(input))
    return answer()
  }) as typeof fetch
  return seen
}

test('the version is the shipped manifest\'s, and asking for it reads nothing else', async () => {
  const network = fakeFetch(() => Promise.reject(new TypeError('no network in tests')))
  worker = await mountWorker(main, { host: host({}) })
  const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')) as { version: string }
  assert.deepEqual(await worker.request('pulse.version'), { version: manifest.version, install: 'dev' })
  await worker.request('pulse.sample')
  assert.deepEqual(network.urls, [], 'sampling and reading the version never touch the network')
})

test('overlapping checks share one request, a failed one can be retried, and none starts a sample', async () => {
  let answer = () => Promise.reject<Response>(new TypeError('fetch failed'))
  const network = fakeFetch(() => answer())
  worker = await mountWorker(main, { host: host({}) })
  await worker.request('pulse.sample')
  const sampled = worker.host.callsOf('workspace.list').length
  const [first, second] = await Promise.all([worker.request('pulse.checkUpdate'), worker.request('pulse.checkUpdate')])
  assert.equal(network.urls.length, 1)
  assert.deepEqual(first, second)
  assert.equal(first.state === 'failed' && first.reason, 'offline')
  answer = async () => new Response(JSON.stringify({ tag_name: 'v999.0.0', draft: false, prerelease: false }), { status: 200 })
  const retried = await worker.request('pulse.checkUpdate')
  assert.equal(network.urls.length, 2)
  assert.equal(retried.state === 'newer' && retried.latest, '999.0.0')
  assert.equal(worker.host.callsOf('workspace.list').length, sampled, 'a check never samples')
})

test('without the CLI, agents still show from the plugin API and the reason is given', async () => {
  worker = await mountWorker(main, { host: host({}) })
  const snapshot = await worker.request('pulse.sample')
  assert.deepEqual(
    snapshot.rows.map((row) => [row.handle, row.title, row.workspace, row.state, row.memory]),
    [['term_a', 'Fix the build', 'demo', 'done', null]]
  )
  assert.equal(snapshot.error, "Couldn't read RAM and CPU because Orca's CLI was not found.")
  const again = await worker.request('pulse.sample')
  assert.equal(again.error, snapshot.error)
  assert.deepEqual(await worker.request('pulse.close', { handles: ['term_a'] }), {
    closed: [],
    failed: [{ handle: 'term_a', error: "Orca's CLI was not found." }]
  })
  assert.deepEqual(worker.host.callsOf('terminal.focus'), [])
  assert.deepEqual(worker.host.callsOf('terminal.close'), [])
  assert.deepEqual(worker.refusals, [])
})

test("the focus method shows the terminal, then closes it through Orca's API", async () => {
  worker = await mountWorker(main, { host: host({ 'close.method': 'focus' }) })
  await worker.request('pulse.sample')
  const result = await worker.request('pulse.close', { handles: ['term_a', 'term_unknown', '--all'] })
  assert.deepEqual(result.closed, ['term_a'])
  assert.deepEqual(
    result.failed.map((failure) => failure.handle),
    ['term_unknown', '--all']
  )
  assert.deepEqual(worker.host.callsOf('terminal.focus'), [{ terminalId: 'term_a' }])
  assert.deepEqual(worker.host.callsOf('terminal.close'), [{ terminalId: 'term_a' }])
  assert.deepEqual(worker.refusals, [])
})

test('focus and quit refuse anything the panel did not show', async () => {
  worker = await mountWorker(main, { host: host({}) })
  await worker.request('pulse.sample')
  await assert.rejects(worker.request('pulse.focus', { handle: 'term_other' }))
  await assert.rejects(worker.request('pulse.quit', { pid: 1 }))
  assert.equal(worker.host.callsOf('terminal.focus').length, 0)
})

test("Claude Code's Task calls show as live subagents until they return, and never block the agent", async () => {
  worker = await mountWorker(main, { host: host({}) })
  const call = { agent: 'claude', workspaceId: 'folder:demo', terminalId: 'term_a', tool: 'Task', input: { description: 'Audit auth' }, callId: 'c1' }
  const decision = await worker.hooks.fire('agent.tool.before', call)
  assert.equal(decision.kind, 'continue')
  const running = await worker.request('pulse.sample')
  assert.deepEqual(running.rows[0].subagents.map((subagent) => subagent.label), ['Audit auth'])
  assert.equal(running.totals.subagents, 1)
  await worker.hooks.fire('agent.tool.after', { ...call, output: 'ok' })
  const done = await worker.request('pulse.sample')
  assert.deepEqual(done.rows[0].subagents, [])
  assert.equal(done.rows[0].toolCalls, 1)
})
