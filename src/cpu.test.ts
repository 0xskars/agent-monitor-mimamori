import { assert, test } from 'orca/testing'
import { parseCpuTime, parsePs, recentCpu, type CpuSample, type Proc } from './model'

const NOW = 1_800_000_000_000
const SECOND = 1000
const STARTED = NOW - 3_600_000

/** Process `pid` as read at `at`: started at `startedAt`, `cpuTime` ms of CPU so far, and ps's 0.5%. */
function proc(pid: number, at: number, cpuTime: number | null, startedAt = STARTED): Proc {
  return { pid, ppid: 1, memory: 0, cpu: 0.5, cpuTime, elapsedMs: at - startedAt, name: 'omp' }
}

/** Runs `recentCpu` once per `[at, cpuTime]` for process 10, oldest first. */
function samplesOf(reads: [number, number][]): CpuSample[] {
  let samples: CpuSample[] = []
  for (const [at, cpuTime] of reads) samples = recentCpu([proc(10, at, cpuTime)], samples, at)
  return samples
}

test('ps CPU times parse in the macOS and Linux forms', () => {
  assert.equal(parseCpuTime('0:00.05'), 50)
  assert.equal(parseCpuTime('12:34.56'), 754_560)
  assert.equal(parseCpuTime('1234:56.78'), 74_096_780)
  assert.equal(parseCpuTime('00:00:05'), 5000)
  assert.equal(parseCpuTime('1-02:03:04'), ((26 * 60 + 3) * 60 + 4) * 1000)
  const procs = parsePs(['  102   101 420624   3.6 07:23:43  12:34.56 /Users/me/.bun/bin/omp', '      9       7  1292  0.0  2-00:00:05 01:02:03 sleep'].join('\n'))
  assert.deepEqual(
    procs.map((each) => [each.pid, each.cpuTime, each.name]),
    [
      [102, 754_560, 'omp'],
      [9, 3_723_000, 'sleep']
    ]
  )
})

test('CPU is the share of one core since a sample 10 s ago', () => {
  const samples = samplesOf([[NOW - 10 * SECOND, 1000]])
  const now = proc(10, NOW, 6000)
  recentCpu([now], samples, NOW)
  assert.equal(now.cpu, 50)
})

test('the baseline is the oldest sample within 30 s that is at least 1 s old', () => {
  const samples = samplesOf([
    [NOW - 40 * SECOND, 0],
    [NOW - 20 * SECOND, 1000],
    [NOW - 10 * SECOND, 4000],
    [NOW - 500, 5900]
  ])
  const now = proc(10, NOW, 6000)
  recentCpu([now], samples, NOW)
  assert.equal(now.cpu, 25, '5 s of CPU over the 20 s since the oldest kept sample')
})

test('a reused pid or a CPU time that went down is not the same process', () => {
  const samples = samplesOf([[NOW - 10 * SECOND, 1000]])
  const reused = proc(10, NOW, 6000, NOW - 5 * SECOND)
  recentCpu([reused], samples, NOW)
  assert.equal(reused.cpu, 0.5, 'started 5 s ago, after the sample')
  const lower = proc(10, NOW, 500)
  recentCpu([lower], samples, NOW)
  assert.equal(lower.cpu, 0.5)
})

test('without an earlier sample, or a CPU time, a process keeps the CPU ps gave', () => {
  const first = proc(10, NOW, 6000)
  const samples = recentCpu([first, proc(11, NOW, null)], [], NOW)
  assert.equal(first.cpu, 0.5)
  assert.deepEqual([...samples[0].times.keys()], [10])
  const soon = proc(10, NOW + 500, 6400)
  recentCpu([soon], samples, NOW + 500)
  assert.equal(soon.cpu, 0.5, 'the only sample is under 1 s old')
})

test('samples older than 30 s are dropped', () => {
  const samples = recentCpu([proc(10, NOW, 6000)], samplesOf([[NOW - 31 * SECOND, 0], [NOW - 30 * SECOND, 3000]]), NOW)
  assert.deepEqual(
    samples.map((sample) => sample.at),
    [NOW - 30 * SECOND, NOW]
  )
})
