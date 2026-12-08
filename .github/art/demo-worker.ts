// Stand-in worker for the catalog images: made-up agents with smooth history, so no real session
// titles end up in a screenshot. `.github/art/make.sh` swaps it in for src/worker.ts in a copy.
import type { OrcaWorkerApi } from 'orca/worker'
import { RECENT_SPAN } from './history'
import { totalsOf } from './model'
import { AGENT_SERIES, isAgentRow, TOTAL_SERIES, type PulseHistory, type PulseRow, type PulseSnapshot, type Subagent, type ToolActivity } from './protocol'

const MIN = 60_000
const HOUR = 60 * MIN
const MB = 1024 * 1024
const STEP = 5000
const SAMPLES = RECENT_SPAN / STEP
const NO_MINUTES = () => ({ at: [], cpu: [], memory: [] })

type Spec = Partial<PulseRow> & {
  handle: string
  title: string
  /** RAM in MB and CPU in percent of one core it settles around, and how often CPU spikes (0 to 1). */
  memoryBase: number
  cpuBase: number
  busy: number
  /** Times as "this long ago". */
  stateAgo: number | null
  sessionAgo?: number
  subagentsAgo?: { tool: string; label: string; ago: number }[]
  toolAgo?: { name: string; ago: number }
}

const SPECS: Spec[] = [
  {
    handle: 'term_a', title: 'Refactor billing webhooks', workspace: 'acme-api · feat/webhooks', agent: 'claude', state: 'working',
    stateAgo: 6 * MIN, sessionAgo: 52 * MIN, tokens: 1_840_000, messages: 212, memoryBase: 1180, cpuBase: 120, busy: 1,
    top: [{ pid: 4412, name: 'claude', cpu: 96, memory: 690 * MB }, { pid: 4501, name: 'vitest', cpu: 61, memory: 310 * MB }, { pid: 4498, name: 'tsserver', cpu: 12, memory: 180 * MB }],
    subagentsAgo: [{ tool: 'Task', label: 'Audit retry and backoff paths', ago: 70_000 }, { tool: 'Task', label: 'Write webhook signature tests', ago: 40_000 }],
    toolAgo: { name: 'Task', ago: 70_000 }, toolCalls: 148, processes: 9, pid: 4410
  },
  { handle: 'term_b', title: 'Ship dark mode', workspace: 'acme-web · main', agent: 'omp', state: 'working', stateAgo: 12 * MIN, sessionAgo: 2 * HOUR, tokens: 3_420_000, messages: 401, memoryBase: 860, cpuBase: 70, busy: 0.8, task: 'Theme tokens', processes: 5, pid: 5120 },
  { handle: 'term_c', title: 'Fix flaky checkout test', workspace: 'acme-web · fix/checkout', agent: 'codex', state: 'blocked', stateAgo: 3 * MIN, sessionAgo: 38 * MIN, tokens: 640_000, messages: 88, memoryBase: 640, cpuBase: 6, busy: 0.2, processes: 4, pid: 6001 },
  { handle: 'term_d', title: 'Migrate to Postgres 17', workspace: 'acme-api · chore/pg17', agent: 'opencode', state: 'done', stateAgo: 25 * MIN, sessionAgo: 3 * HOUR, tokens: 2_100_000, messages: 260, memoryBase: 410, cpuBase: 1, busy: 0.05, processes: 3, pid: 6100 },
  { handle: 'term_e', title: 'Write release notes', workspace: 'acme-docs · main', agent: 'claude', state: 'done', stateAgo: 3 * HOUR, sessionAgo: 5 * HOUR, tokens: 410_000, messages: 54, memoryBase: 300, cpuBase: 0.3, busy: 0.02, idle: true, processes: 2, pid: 6200 },
  { handle: 'term_f', title: 'Review PR #412', workspace: 'acme-web · main', agent: 'omp', state: 'done', stateAgo: 5 * HOUR, sessionAgo: 7 * HOUR, tokens: 980_000, messages: 120, memoryBase: 280, cpuBase: 0.2, busy: 0.02, idle: true, processes: 2, pid: 6300 },
  { handle: 'term_g', title: 'pnpm dev', workspace: 'acme-web · main', agent: null, state: null, stateAgo: null, memoryBase: 520, cpuBase: 4, busy: 0.3, processes: 6, pid: 6400 }
]

const STRAYS = [
  { pid: 31842, agent: 'omp', host: 'tmux', ago: 3 * 24 * HOUR + 2 * HOUR, cpu: 0.4, memory: 310 * MB, processes: 2 },
  { pid: 29011, agent: 'claude', host: 'Terminal', ago: 5 * HOUR, cpu: 0.1, memory: 240 * MB, processes: 1 },
  { pid: 18734, agent: 'codex', host: null, ago: 9 * 24 * HOUR, cpu: 0, memory: 120 * MB, processes: 1 }
]

function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

function build(now: number): { snapshot: PulseSnapshot; history: PulseHistory } {
  const history: PulseHistory = {}
  const at = Array.from({ length: SAMPLES }, (_, index) => now - (SAMPLES - 1 - index) * STEP)
  const rows = SPECS.map((spec, index): PulseRow => {
    const next = random(index + 7)
    let level = spec.memoryBase * 0.9
    const memory: number[] = []
    const cpu: number[] = []
    for (let sample = 0; sample < SAMPLES; sample++) {
      level += (spec.memoryBase - level) * 0.03 + (next() - 0.5) * spec.memoryBase * 0.01
      memory.push(Math.round(level * MB))
      const burst = next() < spec.busy * 0.25 ? next() * spec.cpuBase * 1.4 : 0
      const raw = Math.max(0, spec.cpuBase * (0.5 + next() * 0.5) * spec.busy + burst)
      cpu.push(cpu.length ? cpu[cpu.length - 1] * 0.75 + raw * 0.25 : raw)
    }
    history[spec.handle] = { recent: { at: at.slice(), cpu, memory }, minutes: NO_MINUTES(), count: 0 }
    const subagents: Subagent[] = (spec.subagentsAgo ?? []).map((subagent, position) => ({
      id: `demo${index}#${position}`,
      tool: subagent.tool,
      label: subagent.label,
      startedAt: now - subagent.ago
    }))
    const tool: ToolActivity | null = spec.toolAgo ? { name: spec.toolAgo.name, at: now - spec.toolAgo.ago, running: true } : null
    return {
      kind: 'terminal',
      handle: spec.handle,
      title: spec.title,
      workspace: spec.workspace ?? '',
      agent: spec.agent ?? null,
      state: spec.state ?? null,
      stateSince: spec.stateAgo === null ? null : now - spec.stateAgo,
      task: spec.task ?? null,
      sessionId: null,
      sessionStartedAt: spec.sessionAgo === undefined ? null : now - spec.sessionAgo,
      tokens: spec.tokens ?? null,
      messages: spec.messages ?? null,
      lastOutputAt: now - (spec.idle ? 3 * HOUR : 4000),
      pid: spec.pid ?? null,
      cpu: cpu[cpu.length - 1],
      memory: memory[memory.length - 1],
      processes: spec.processes ?? 1,
      top: spec.top ?? [],
      subagents,
      tool,
      toolCalls: spec.toolCalls ?? 0,
      idle: spec.idle ?? false
    }
  })
  const seriesOf = (specs: readonly Spec[]) => {
    const sum = (key: 'cpu' | 'memory', sample: number) => specs.reduce((total, spec) => total + history[spec.handle].recent[key][sample], 0)
    return {
      recent: { at: at.slice(), cpu: at.map((_, sample) => sum('cpu', sample)), memory: at.map((_, sample) => sum('memory', sample)) },
      minutes: NO_MINUTES(),
      count: 0
    }
  }
  history[TOTAL_SERIES] = seriesOf(SPECS)
  history[AGENT_SERIES] = seriesOf(SPECS.filter((spec) => isAgentRow({ state: spec.state ?? null, agent: spec.agent ?? null })))
  const totals = totalsOf(rows)
  return {
    snapshot: {
      at: now,
      rows,
      totals,
      app: { cpu: 8, memory: 1.4 * 1024 * MB },
      machine: { cpu: 12, memory: { used: 9.6 * 1024 * MB, total: 16 * 1024 * MB } },
      error: null,
      closeMethod: 'cli',
      cores: 10,
      strays: STRAYS.map(({ ago, ...stray }) => ({ ...stray, startedAt: now - ago }))
    },
    history
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('pulse.get', () => build(Date.now()))
  orca.panels.handle('pulse.sample', () => build(Date.now()).snapshot)
  orca.panels.handle('pulse.close', () => ({ closed: [], failed: [] }))
  orca.panels.handle('pulse.focus', () => ({ focused: true }))
  orca.panels.handle('pulse.quit', () => ({ quit: false }))
}
