import type { JsonValue } from 'orca/worker'
import { assert, test } from 'orca/testing'
import { ActivityTracker, subagentLabels } from './activity'

test("omp's task tool starts one subagent per task, and its return ends them all", () => {
  const tracker = new ActivityTracker()
  const input: JsonValue = { agent: 'scout', tasks: [{ name: 'FindRoutes', task: 'Look' }, { task: 'Read the README\nthen report' }] }
  tracker.before({ terminalId: 't', tool: 'task', input, callId: 'c1' }, 10)
  tracker.before({ terminalId: 't', tool: 'task', input: { tasks: [{ name: 'Other' }] }, callId: 'c2' }, 11)
  assert.deepEqual(
    tracker.get('t')?.subagents.map((subagent) => subagent.label),
    ['FindRoutes', 'Read the README', 'Other']
  )
  assert.deepEqual(tracker.get('t')?.tool, { name: 'task', at: 11, running: true })
  tracker.after({ terminalId: 't', tool: 'task', input, callId: 'c1' }, 20)
  assert.deepEqual(
    tracker.get('t')?.subagents.map((subagent) => subagent.label),
    ['Other']
  )
  assert.equal(tracker.get('t')?.toolCalls, 1)
  assert.deepEqual(tracker.get('t')?.tool, { name: 'task', at: 20, running: false })
})

test("Claude Code's Task without call ids ends the oldest call first", () => {
  const tracker = new ActivityTracker()
  tracker.before({ terminalId: 't', tool: 'Task', input: { description: 'Audit auth', subagent_type: 'reviewer' } }, 1)
  tracker.before({ terminalId: 't', tool: 'Task', input: { description: 'Write tests' } }, 2)
  tracker.after({ terminalId: 't', tool: 'Task', input: {} }, 3)
  assert.deepEqual(
    tracker.get('t')?.subagents.map((subagent) => subagent.label),
    ['Write tests']
  )
})

test('ordinary tools are counted but start no subagent; calls without a terminal are ignored', () => {
  const tracker = new ActivityTracker()
  tracker.before({ terminalId: 't', tool: 'Bash', input: { command: 'ls' }, callId: 'b' }, 1)
  assert.deepEqual(tracker.get('t')?.subagents, [])
  tracker.after({ terminalId: 't', tool: 'Bash', input: { command: 'ls' }, callId: 'b' }, 2)
  assert.equal(tracker.get('t')?.toolCalls, 1)
  tracker.before({ tool: 'task', input: {} }, 3)
  assert.equal(tracker.get('undefined'), undefined)
})

test('settle ends what is running and retain forgets closed terminals', () => {
  const tracker = new ActivityTracker()
  tracker.before({ terminalId: 'a', tool: 'spawn_agent', input: { message: 'Go' }, callId: 'x' }, 1)
  tracker.before({ terminalId: 'b', tool: 'task', input: {}, callId: 'y' }, 1)
  tracker.settle('a')
  assert.deepEqual(tracker.get('a')?.subagents, [])
  assert.equal(tracker.get('a')?.tool?.running, false)
  tracker.retain(new Set(['a']))
  assert.equal(tracker.get('b'), undefined)
})

test('subagent labels fall back to the tool name and stay short', () => {
  assert.deepEqual(subagentLabels(null, 'task'), ['task'])
  assert.deepEqual(subagentLabels({ tasks: [42, {}] }, 'task'), ['task 1', 'task 2'])
  const long = subagentLabels({ prompt: 'x'.repeat(200) }, 'Agent')[0]
  assert.equal(long.length, 80)
  assert.ok(long.endsWith('…'))
})

test('an agent cannot pile up unbounded subagents or tool names', () => {
  const tracker = new ActivityTracker()
  const tasks = Array.from({ length: 500 }, (_, index) => ({ name: `t${index}` }))
  tracker.before({ terminalId: 't', tool: 'task', input: { tasks }, callId: 'a' }, 1)
  tracker.before({ terminalId: 't', tool: 'task', input: { tasks: [{ name: 'newest' }] }, callId: 'b' }, 2)
  const subagents = tracker.get('t')?.subagents ?? []
  assert.equal(subagents.length, 32)
  assert.equal(subagents.at(-1)?.label, 'newest', 'the oldest are dropped first')
  tracker.before({ terminalId: 't', tool: 'x'.repeat(10_000), input: null }, 3)
  assert.equal(tracker.get('t')?.tool?.name.length, 80)
})
