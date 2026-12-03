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
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
})

test('without the CLI, agents still show from the plugin API and the reason is given', async () => {
  worker = await mountWorker(main, { host: host({}) })
  const snapshot = await worker.request('pulse.sample')
  assert.deepEqual(
    snapshot.rows.map((row) => [row.handle, row.title, row.workspace, row.state, row.memory]),
    [['term_a', 'Fix the build', 'demo', 'done', null]]
  )
  assert.match(snapshot.error ?? '', /\/nonexistent\/orca not found/)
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
