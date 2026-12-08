import { assert, test } from 'orca/testing'
import { MINUTES_SPAN, MINUTE, recordSample, RECENT_SPAN } from './history'
import { AGENT_SERIES, TOTAL_SERIES, type PulseHistory, type PulseRow, type PulseSnapshot } from './protocol'

function snapshot(at: number, rows: (Pick<PulseRow, 'handle' | 'cpu' | 'memory'> & Partial<PulseRow>)[], error: string | null = null): PulseSnapshot {
  const full = rows.map((row) => ({ ...row }) as PulseRow)
  const cpu = rows.reduce((sum, row) => sum + (row.cpu ?? 0), 0)
  const memory = rows.reduce((sum, row) => sum + (row.memory ?? 0), 0)
  return {
    at,
    rows: full,
    totals: { agents: rows.length, working: 0, waiting: 0, idle: 0, subagents: 0, cpu, memory },
    app: null,
    machine: { cpu: null, memory: null },
    error,
    closeMethod: 'cli',
    cores: 10,
    strays: []
  }
}

test('keeps every sample of the last 15 minutes per terminal and in total, and drops closed terminals', () => {
  const history: PulseHistory = {}
  recordSample(history, snapshot(0, [{ handle: 'a', cpu: 1, memory: 10 }, { handle: 'b', cpu: 2, memory: 20 }]))
  recordSample(history, snapshot(MINUTE, [{ handle: 'a', cpu: 3, memory: 30 }, { handle: 'b', cpu: 4, memory: 40 }]))
  recordSample(history, snapshot(RECENT_SPAN + 30_000, [{ handle: 'a', cpu: 5, memory: 50 }]))
  assert.deepEqual(history.a.recent, { at: [MINUTE, RECENT_SPAN + 30_000], cpu: [3, 5], memory: [30, 50] })
  assert.equal(history.b, undefined)
  assert.deepEqual(history[TOTAL_SERIES].recent, { at: [MINUTE, RECENT_SPAN + 30_000], cpu: [7, 5], memory: [70, 50] })
})

test('averages each minute and keeps a day of minutes', () => {
  const history: PulseHistory = {}
  recordSample(history, snapshot(0, [{ handle: 'a', cpu: 2, memory: 100 }]))
  recordSample(history, snapshot(30_000, [{ handle: 'a', cpu: 4, memory: 300 }]))
  recordSample(history, snapshot(45_000, [{ handle: 'a', cpu: 6, memory: 200 }]))
  recordSample(history, snapshot(MINUTE + 5_000, [{ handle: 'a', cpu: 1, memory: 50 }]))
  assert.deepEqual(history.a.minutes, { at: [0, MINUTE], cpu: [4, 1], memory: [200, 50] })
  recordSample(history, snapshot(MINUTES_SPAN + MINUTE, [{ handle: 'a', cpu: 9, memory: 90 }]))
  assert.deepEqual(history.a.minutes.at, [MINUTES_SPAN + MINUTE], 'minutes three hours old are gone')
})

test('a panel replaying a sample it already has adds nothing', () => {
  const history: PulseHistory = {}
  const first = snapshot(5, [{ handle: 'a', cpu: 1, memory: 10 }])
  recordSample(history, first)
  recordSample(history, first)
  assert.deepEqual(history.a.recent.at, [5])
  assert.deepEqual(history.a.minutes.cpu, [1])
})

test('terminals without metrics, and totals of a failed sweep, are not charted', () => {
  const history: PulseHistory = {}
  recordSample(history, snapshot(1, [{ handle: 'a', cpu: null, memory: null }], 'orca not found'))
  assert.deepEqual(history, {})
})

test('the agents-only total leaves out plain terminals', () => {
  const history: PulseHistory = {}
  recordSample(history, snapshot(1, [
    { handle: 'agent', cpu: 4, memory: 400, state: 'working', agent: 'omp' },
    { handle: 'shell', cpu: 1, memory: 100, state: null, agent: null }
  ]))
  assert.deepEqual(history[TOTAL_SERIES].recent, { at: [1], cpu: [5], memory: [500] })
  assert.deepEqual(history[AGENT_SERIES].recent, { at: [1], cpu: [4], memory: [400] })
})
