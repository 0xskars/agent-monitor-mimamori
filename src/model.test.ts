import { assert, test } from 'orca/testing'
import { ActivityTracker } from './activity'
import {
  alertsFor,
  applyStatus,
  buildRows,
  childrenByParent,
  cleanTitle,
  cpuTimes,
  cliFailure,
  errorLine,
  findStrays,
  isHelperProcess,
  machineCpu,
  nextSampleDelay,
  orcaRoots,
  parseArgs,
  parseElapsed,
  parsePs,
  parseWindowsProcesses,
  parseSweep,
  parseTerminals,
  readSettings,
  statusBarFor,
  totalsOf,
  type AlertMemory,
  type RowInput
} from './model'
import type { PulseRow, PulseSnapshot } from './protocol'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

// Shapes as `orca diagnostics memory --json` and `orca terminal list --json` print them.
const SWEEP = {
  ok: true,
  result: {
    app: { cpu: 15.8, memory: 2_256_811_416 },
    host: { totalMemory: 17_179_869_184, usedMemory: 9_792_525_435, memoryUsagePercent: 57 },
    worktrees: [
      {
        worktreeName: 'Workspaces workspace',
        sessions: [
          { sessionId: 'folder:abc@@6a5aac6b', pid: 100, cpu: 4.7, memory: 846_255_048 },
          { sessionId: 'folder:abc@@b0d28130', pid: 200, cpu: 0, memory: 9_175_472 }
        ]
      }
    ]
  }
}

const TERMINALS = {
  ok: true,
  result: {
    terminals: [
      { handle: 'term_agent', ptyId: 'folder:abc@@6a5aac6b', lastOutputAt: NOW - 1000, agentIdentity: 'omp' },
      { handle: 'term_shell', ptyId: 'folder:abc@@b0d28130', lastOutputAt: NOW - 3 * HOUR, agentIdentity: '' }
    ]
  }
}

// `ps -A -o pid=,ppid=,rss=,%cpu=,etime=,time=,comm=` as macOS prints it.
const PS = [
  '  100     1    672   0.0 07:23:44   0:00.05 /usr/bin/login',
  '  101   100    900   0.0 07:23:44   0:00.31 -zsh',
  '  102   101 420624   3.6 07:23:43  12:34.56 /Users/me/.bun/bin/omp',
  '  103   102 210000  12.5    05:12   0:39.02 /usr/local/bin/tsserver node',
  '  104   102  50000   0.1    00:02   0:00.01 rg',
  '  200     1    500   0.0 1-02:00:00   0:00.02 login',
  'garbage line'
].join('\n')

function input(overrides: Partial<RowInput> = {}): RowInput {
  return {
    now: NOW,
    idleMs: 2 * HOUR,
    workspaces: [
      {
        id: 'ws_1',
        name: 'Workspaces',
        agents: [
          {
            terminalId: 'term_agent',
            title: 'π - 🌱 SEED: Draft the launch post',
            agent: 'omp',
            state: 'working',
            stateStartedAt: NOW - 60_000,
            sessionId: 'ses_1',
            task: null
          },
          // An agent with no terminal and no chat in the sweep: no row.
          { terminalId: null, title: null, agent: 'omp', state: 'done', stateStartedAt: 0 }
        ],
        terminals: [{ id: 'term_agent', title: 'π - 🌱 SEED' }, { id: 'term_shell', title: 'zsh' }]
      }
    ],
    terminals: parseTerminals(TERMINALS),
    sweep: parseSweep(SWEEP),
    children: childrenByParent(parsePs(PS)),
    sessions: new Map([['ses_1', { title: 'SEED: Draft the launch post', createdAt: NOW - 5 * HOUR, tokens: 82_747_853, messages: 367 }]]),
    activity: () => undefined,
    ...overrides
  }
}

function row(overrides: Partial<PulseRow>): PulseRow {
  return {
    kind: 'terminal',
    handle: 'term_x',
    title: 'Agent',
    workspace: 'ws',
    agent: 'claude',
    state: 'working',
    stateSince: NOW,
    task: null,
    sessionId: null,
    sessionStartedAt: null,
    tokens: null,
    messages: null,
    lastOutputAt: null,
    pid: 1,
    cpu: 1,
    memory: 100,
    processes: 0,
    top: [],
    subagents: [],
    tool: null,
    toolCalls: 0,
    idle: false,
    ...overrides
  }
}

test('joins agent status, the resource sweep, ps and session history by terminal', () => {
  const [agent, shell] = buildRows(input())
  assert.equal(agent.handle, 'term_agent')
  assert.equal(agent.title, '🌱 SEED: Draft the launch post')
  assert.equal(agent.state, 'working')
  assert.equal(agent.memory, 846_255_048)
  assert.equal(agent.cpu, 4.7)
  assert.equal(agent.pid, 100)
  assert.equal(agent.tokens, 82_747_853)
  assert.equal(agent.sessionStartedAt, NOW - 5 * HOUR)
  // zsh, omp, tsserver and rg sit under login; shells never count as the busiest.
  assert.equal(agent.processes, 4)
  assert.deepEqual(
    agent.top.map((proc) => proc.name),
    ['tsserver node', 'omp', 'rg']
  )
  assert.equal(agent.top[1].memory, 420_624 * 1024)

  assert.equal(shell.handle, 'term_shell')
  assert.equal(shell.state, null)
  assert.equal(shell.agent, null)
  assert.equal(shell.idle, false, 'a plain terminal is never idle-closed')
  assert.equal(buildRows(input()).length, 2)
})

test('an agent past terminal.list still gets a row, without metrics when the CLI is unreachable', () => {
  const rows = buildRows(
    input({
      terminals: null,
      sweep: null,
      children: null,
      workspaces: [
        {
          id: 'ws_repo',
          name: 'repo · main',
          agents: [{ terminalId: 'term_late', title: 'Claude', agent: 'claude', state: 'blocked', stateStartedAt: NOW }],
          terminals: []
        }
      ]
    })
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].handle, 'term_late')
  assert.equal(rows[0].memory, null)
  assert.equal(rows[0].cpu, null)
  assert.equal(rows[0].workspace, 'repo · main')
})

test('an agent is idle once done and quiet for the idle time, counting from its last output', () => {
  const done = (lastOutputAt: number, stateStartedAt: number) =>
    buildRows(
      input({
        workspaces: [
          {
            id: 'ws_idle',
            name: 'ws',
            agents: [{ terminalId: 'term_agent', title: 'a', agent: 'omp', state: 'done', stateStartedAt }],
            terminals: []
          }
        ],
        terminals: new Map([['term_agent', { ptyId: null, lastOutputAt, agent: 'omp' }]])
      })
    )[0].idle
  assert.equal(done(NOW - 3 * HOUR, NOW - 3 * HOUR), true)
  assert.equal(done(NOW - 10 * 60_000, NOW - 3 * HOUR), false, 'recent output keeps it alive')
  assert.equal(done(NOW - 3 * HOUR, NOW - 60_000), false, 'it only just finished')
})

test('rows carry the live subagents the tool hooks reported', () => {
  const tracker = new ActivityTracker()
  tracker.before({ terminalId: 'term_agent', tool: 'task', input: { tasks: [{ name: 'Scout' }, { name: 'Fix' }] }, callId: 'c1' }, NOW)
  const [agent] = buildRows(input({ activity: (handle) => tracker.get(handle) }))
  assert.deepEqual(
    agent.subagents.map((subagent) => subagent.label),
    ['Scout', 'Fix']
  )
  assert.equal(totalsOf([agent]).subagents, 2)
})

test('cleanTitle drops agent glyph prefixes and the folder the workspace is named after', () => {
  const workspace = 'Workspaces workspace'
  assert.equal(cleanTitle('π - 🧩 PLUG: Wire up the panel - Workspaces', workspace), '🧩 PLUG: Wire up the panel')
  assert.equal(cleanTitle('π - 🏛️ ARCH: Split landing - acme-web', 'acme-web · feat/docker'), '🏛️ ARCH: Split landing')
  assert.equal(cleanTitle('π - Fix the build - web', workspace), 'Fix the build - web', 'another folder stays')
  assert.equal(cleanTitle('π > ✅ TODO: Sort the backlog', workspace), '✅ TODO: Sort the backlog')
  assert.equal(cleanTitle('⠧ Claude Code', workspace), 'Claude Code')
  assert.equal(cleanTitle('✳ Fix login', workspace), 'Fix login')
  assert.equal(cleanTitle('notes + drafts', workspace), 'notes + drafts')
  assert.equal(cleanTitle('π', workspace), 'π')
})

test('totals count working, waiting, idle and sum the metrics that exist', () => {
  const totals = totalsOf([
    row({ state: 'working', cpu: 10, memory: 1000 }),
    row({ state: 'blocked', cpu: null, memory: null }),
    row({ state: 'waiting' }),
    row({ state: 'done', idle: true, cpu: 2, memory: 500 }),
    row({ state: null, agent: null, cpu: 1, memory: 50 })
  ])
  assert.deepEqual(totals, { agents: 4, working: 1, waiting: 2, idle: 1, subagents: 0, cpu: 14, memory: 1650 })
})

test('a status event updates its row between samples and clears subagents when the agent is done', () => {
  const rows = [
    row({
      handle: 'term_a',
      state: 'working',
      stateSince: 10,
      subagents: [{ id: 'c#0', tool: 'task', label: 'Scout', startedAt: 5 }],
      tool: { name: 'task', at: 5, running: true }
    }),
    row({ handle: 'term_b' })
  ]
  const snapshot: PulseSnapshot = { at: 0, rows, totals: totalsOf(rows), app: null, machine: { cpu: null, memory: null }, error: null, closeMethod: 'cli', cores: 10, strays: [] }
  const same = applyStatus(snapshot, { terminalId: 'term_a', state: 'working', receivedAt: 99 })
  assert.equal(same?.rows[0].stateSince, 10, 'the same state keeps its start')
  const done = applyStatus(snapshot, { terminalId: 'term_a', state: 'done', receivedAt: 99 })
  assert.equal(done?.rows[0].state, 'done')
  assert.equal(done?.rows[0].stateSince, 99)
  assert.deepEqual(done?.rows[0].subagents, [])
  assert.equal(done?.rows[0].tool?.running, false)
  assert.equal(done?.totals.working, 1)
  assert.equal(applyStatus(snapshot, { terminalId: 'term_unknown', state: 'done', receivedAt: 1 }), null)
})

test('memory alerts fire once and re-arm after use falls below 90% of the limit', () => {
  const settings = readSettings({ 'alert.memoryMB': 1, 'alert.blockedMinutes': 0 })
  const limit = 1024 * 1024
  const seen: AlertMemory = { memory: new Set(), waiting: new Set() }
  const over = [row({ handle: 'h', memory: limit + 1 })]
  assert.equal(alertsFor(over, settings, NOW, seen).length, 1)
  assert.equal(alertsFor(over, settings, NOW, seen).length, 0)
  assert.equal(alertsFor([row({ handle: 'h', memory: limit * 0.95 })], settings, NOW, seen).length, 0, 'still close to the limit')
  assert.equal(alertsFor(over, settings, NOW, seen).length, 0)
  assert.equal(alertsFor([row({ handle: 'h', memory: limit * 0.5 })], settings, NOW, seen).length, 0)
  assert.equal(alertsFor(over, settings, NOW, seen).length, 1, 're-armed')
})

test('a waiting alert fires once per waiting episode, after the set time', () => {
  const settings = readSettings({ 'alert.memoryMB': 0, 'alert.blockedMinutes': 10 })
  const seen: AlertMemory = { memory: new Set(), waiting: new Set() }
  const waiting = (since: number) => [row({ handle: 'h', state: 'blocked', stateSince: since })]
  assert.equal(alertsFor(waiting(NOW - 5 * 60_000), settings, NOW, seen).length, 0)
  const [alert] = alertsFor(waiting(NOW - 11 * 60_000), settings, NOW, seen)
  assert.match(alert.title, /waiting for you/)
  assert.equal(alertsFor(waiting(NOW - 11 * 60_000), settings, NOW, seen).length, 0)
  assert.equal(alertsFor(waiting(NOW - 20 * 60_000), settings, NOW, seen).length, 1, 'a new episode')
})

test('settings fall back to defaults and stay in range', () => {
  const defaults = readSettings({})
  assert.equal(defaults.sampleMs, 5000)
  assert.equal(defaults.closeMethod, 'cli')
  assert.equal(defaults.idleMs, 2 * HOUR)
  const clamped = readSettings({ 'sample.seconds': 0.5, 'close.method': 'focus', 'idle.hours': -1 })
  assert.equal(clamped.sampleMs, 2000)
  assert.equal(clamped.closeMethod, 'focus')
  assert.equal(clamped.idleMs, 0.25 * HOUR)
})

test('cliFailure reads the orca CLI envelope', () => {
  assert.equal(cliFailure({ ok: true, result: {} }), null)
  assert.equal(cliFailure({ ok: false, error: { code: 'terminal_handle_stale', message: 'Terminal is gone' } }), 'Terminal is gone')
  assert.equal(cliFailure('nope'), 'orca answered without ok')
})

test("the machine's memory comes from the sweep's host, and its CPU from core times between samples", () => {
  assert.deepEqual(parseSweep(SWEEP).host, { used: 9_792_525_435, total: 17_179_869_184 })
  assert.equal(parseSweep({ ok: true, result: { worktrees: [] } }).host, null)
  const core = (user: number, sys: number, idle: number) => ({ times: { user, nice: 0, sys, idle, irq: 0 } })
  const before = cpuTimes([core(100, 50, 850), core(0, 0, 1000)])
  const after = cpuTimes([core(180, 70, 950), core(0, 0, 1200)])
  assert.equal(machineCpu(null, after), null, 'the first sample has nothing to compare with')
  assert.equal(machineCpu(before, after), 25, '100 busy of 400 across both cores')
  assert.equal(machineCpu(after, after), null, 'no time passed')
})

test('ps elapsed times parse on macOS and Linux alike', () => {
  assert.equal(parseElapsed('00:02'), 2000)
  assert.equal(parseElapsed('07:23:44'), ((7 * 60 + 23) * 60 + 44) * 1000)
  assert.equal(parseElapsed('31-20:29:01'), (((31 * 24 + 20) * 60 + 29) * 60 + 1) * 1000)
  // Linux pads the columns and prints bare command names.
  const linux = parsePs(['      1       0  3068  0.0       00:01 00:00:00 bash', '      9       7  1292  0.0  2-00:00:05 00:00:00 sleep'].join('\n'))
  assert.deepEqual(
    linux.map((proc) => [proc.pid, proc.ppid, proc.memory, proc.name, proc.elapsedMs]),
    [
      [1, 0, 3068 * 1024, 'bash', 1000],
      [9, 7, 1292 * 1024, 'sleep', (48 * 3600 + 5) * 1000]
    ]
  )
})

// Orca with one terminal running omp, plus omp in tmux, a claude left with no app, and omp that
// claude started (counted under claude).
const WORLD = parsePs(
  [
    '  500     1 400000   2.0 2-00:00:00 1234:56.78 /Applications/Orca.app/Contents/MacOS/Orca',
    '  501   500  90000   0.5 2-00:00:00 300:00.00 /Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper',
    '  600     1  20000   0.1 2-00:00:00   2:00.00 Orca Agents',
    '  601   600    600   0.0    10:00   0:00.01 /usr/bin/login',
    '  602   601    900   0.0    10:00   0:00.20 -zsh',
    '  603   602 300000   5.0    09:59   0:30.00 omp',
    '  700     1  80000   1.0 30-00:00:00  45:00.00 tmux',
    '  701   700    900   0.0 30-00:00:00   0:01.00 -zsh',
    '  702   701 250000   0.5 22-00:00:00 152:00.00 omp',
    '  703   702  40000   0.2 22-00:00:00  60:00.00 node',
    '  800     1 150000   0.0 3-00:00:00   0:10.00 claude',
    '  801   800 120000   0.0 3-00:00:00   0:05.00 omp'
  ].join('\n')
)

test('agents outside Orca are found with their host, nested agents counted under their parent', () => {
  const inside = orcaRoots(WORLD, 501)
  assert.deepEqual(inside, [500, 600], 'the app above the worker and Orca Agents')
  const strays = findStrays(WORLD, childrenByParent(WORLD), inside, NOW)
  assert.deepEqual(
    strays.map((stray) => [stray.pid, stray.agent, stray.host, stray.processes]),
    [
      [702, 'omp', 'tmux', 2],
      [800, 'claude', null, 2]
    ]
  )
  assert.equal(strays[0].memory, (250000 + 40000) * 1024)
  assert.equal(strays[0].startedAt, NOW - 22 * 24 * HOUR)
})

test("agents' own background helpers are not sessions", () => {
  const args = parseArgs(
    [
      ' 7087 /Users/me/.local/bin/omp __omp_worker_daemon_broker',
      '28414 omp',
      '29983 omp --resume 01a1a025 --model anthropic/claude-opus',
      '  800 /Users/me/.local/bin/claude --dangerously-skip-permissions'
    ].join('\n')
  )
  assert.equal(args.get(28414), 'omp')
  assert.equal(isHelperProcess(args.get(7087) ?? ''), true)
  assert.equal(isHelperProcess(args.get(28414) ?? ''), false)
  assert.equal(isHelperProcess(args.get(29983) ?? ''), false)
  assert.equal(isHelperProcess(args.get(800) ?? ''), false)
})

// ---- Windows: Win32_Process rows instead of ps ----

const SECOND = 1000
function winRow(pid: number, ppid: number, name: string, ageMs: number, extra: Record<string, unknown> = {}) {
  return { pid, ppid, memory: 1024 * 1024, cpuMs: 0, ageMs, name, args: String.raw`"C:\bin\${name}"`, ...extra }
}

test('Windows process rows become procs with bare names, bytes, lifetime CPU and command lines', () => {
  const { procs, args } = parseWindowsProcesses([
    winRow(4, 0, 'System', 9_000 * SECOND, { args: null }),
    winRow(2648, 2736, 'claude.exe', 100 * SECOND, { memory: 300_000_000, cpuMs: 25 * SECOND, args: String.raw`"C:\Users\me\.local\bin\claude.exe" --resume` }),
    winRow(2736, 4, 'powershell.exe', 200 * SECOND),
    winRow(77, 4, 'Brand New.EXE', 0, { cpuMs: 5 })
  ])
  assert.deepEqual(
    procs.map((proc) => [proc.pid, proc.ppid, proc.name, proc.memory, proc.elapsedMs]),
    [
      [4, 0, 'System', 1024 * 1024, 9_000 * SECOND],
      [2648, 2736, 'claude', 300_000_000, 100 * SECOND],
      [2736, 4, 'powershell', 1024 * 1024, 200 * SECOND],
      [77, 4, 'Brand New', 1024 * 1024, 0]
    ]
  )
  assert.equal(procs[1].cpu, 25, 'CPU time over its lifetime, like Linux ps')
  assert.equal(procs[3].cpu, 0, 'a process younger than a millisecond has no rate yet')
  assert.equal(args.get(2648), String.raw`"C:\Users\me\.local\bin\claude.exe" --resume`)
  assert.equal(args.get(4), '', 'protected processes hide their command line')
})

test('Windows process rows: one object, junk and reused parent pids', () => {
  assert.deepEqual(parseWindowsProcesses(winRow(10, 4, 'claude.exe', SECOND)).procs.map((proc) => proc.pid), [10])
  assert.deepEqual(parseWindowsProcesses(null).procs, [])
  assert.deepEqual(parseWindowsProcesses('nope').procs, [])
  assert.deepEqual(parseWindowsProcesses([{ pid: 'x' }, 7, winRow(11, 4, 'cmd.exe', SECOND)]).procs.map((proc) => proc.pid), [11])
  // pid 500 died and was reused by a process started after its old child: that link is stale.
  const reused = parseWindowsProcesses([winRow(500, 4, 'notepad.exe', 10 * SECOND), winRow(900, 500, 'claude.exe', 60 * SECOND)])
  assert.equal(reused.procs.find((proc) => proc.pid === 900)?.ppid, 0, 'a parent younger than its child is not its parent')
  assert.equal(reused.procs.find((proc) => proc.pid === 500)?.ppid, 4)
})

test('Windows: Orca roots stop at Orca, so agents in other terminals are outside it', () => {
  // Orca's window under Explorer with the worker below it, Orca's detached terminal daemon (parent
  // gone), a claude in Orca's terminal, one Orca started directly, and a claude in Windows Terminal.
  const procs = parseWindowsProcesses([
    winRow(21780, 4, 'explorer.exe', 3_600 * SECOND),
    winRow(24064, 21780, 'Orca.exe', 3_000 * SECOND),
    winRow(12804, 24064, 'Orca.exe', 3_000 * SECOND),
    winRow(19168, 22676, 'Orca.exe', 2_000 * SECOND),
    winRow(10784, 19168, 'orca-terminal-host.exe', 2_000 * SECOND),
    winRow(2736, 10784, 'powershell.exe', 1_000 * SECOND),
    winRow(2648, 2736, 'claude.exe', 900 * SECOND),
    winRow(11772, 19168, 'claude.exe', 800 * SECOND),
    winRow(5000, 21780, 'WindowsTerminal.exe', 500 * SECOND),
    winRow(5001, 5000, 'pwsh.exe', 400 * SECOND),
    winRow(5002, 5001, 'Claude.exe', 300 * SECOND, { memory: 200_000_000 }),
    winRow(5003, 5002, 'node.exe', 200 * SECOND, { memory: 50_000_000 })
  ]).procs
  const inside = orcaRoots(procs, 12804)
  assert.deepEqual(inside, [24064, 19168], 'the app above the worker and the detached terminal daemon, never Explorer')
  const strays = findStrays(procs, childrenByParent(procs), inside, NOW)
  assert.deepEqual(
    strays.map((stray) => [stray.pid, stray.agent, stray.host, stray.processes, stray.memory]),
    [[5002, 'claude', 'WindowsTerminal', 2, 250_000_000]]
  )
})

test("the status bar tooltip stays inside Orca's 256-character limit", () => {
  const snapshot: PulseSnapshot = {
    at: NOW,
    rows: [row({ handle: 'h', title: 'a long agent title '.repeat(20), memory: 1024 })],
    totals: { agents: 1, working: 1, waiting: 0, idle: 0, subagents: 0, cpu: 1, memory: 1024 },
    app: { cpu: 1, memory: 1024 },
    machine: { cpu: null, memory: null },
    error: String.raw`Cannot find module C:\Users\me\AppData\Local\Programs\orca\diagnostics`,
    closeMethod: 'cli',
    cores: 8,
    strays: []
  }
  const { tooltip } = statusBarFor(snapshot, readSettings({}))
  assert.equal(tooltip.length, 256)
  assert.ok(tooltip.endsWith('...'))
  assert.ok(!statusBarFor({ ...snapshot, rows: [], error: null }, readSettings({})).tooltip.includes('...'), 'a short tooltip is left alone')
})

test('a failed command reads as the line naming its error', () => {
  const stack = [
    'node:internal/modules/cjs/loader:1587',
    '  throw err;',
    '  ^',
    '',
    String.raw`Error: Cannot find module 'C:\Users\me\AppData\Local\Programs\orca\diagnostics'`,
    '    at Module._resolveFilename (node:internal/modules/cjs/loader:1584:15)',
    'Node.js v24.22.3'
  ].join('\n')
  assert.equal(errorLine(stack), String.raw`Error: Cannot find module 'C:\Users\me\AppData\Local\Programs\orca\diagnostics'`)
  assert.equal(errorLine('\n  permission denied  \n'), 'permission denied')
  assert.equal(errorLine(''), '')
  assert.equal(errorLine(`TypeError: ${'x'.repeat(300)}`).length, 200)
})

// ---- Agent chats: agents Orca runs without a terminal ----

test('an agent chat gets a row with its usage, session and status, and never counts as idle', () => {
  const sweep = parseSweep({
    ok: true,
    result: {
      worktrees: [
        {
          worktreeId: 'ws_chat',
          worktreeName: 'Notes workspace',
          sessions: [],
          chats: [
            { agentSessionId: 'orca-chat-1', agent: 'omp', name: 'Plan the week', cpu: 1.5, memory: 660_000_000 },
            { agentSessionId: 'ses_dsh', agent: 'dsh', name: 'Fix the panel', cpu: 0, memory: 120_000_000 }
          ]
        },
        { worktreeId: 'elsewhere', worktreeName: 'sandbox workspace', sessions: [], chats: [{ agentSessionId: 'orca-chat-2', agent: 'omp', name: 'Spike', cpu: 0, memory: 1 }] }
      ]
    }
  })
  const rows = buildRows(
    input({
      workspaces: [
        {
          id: 'ws_chat',
          name: 'notes',
          agents: [{ terminalId: null, title: null, agent: 'omp', state: 'done', stateStartedAt: NOW - 5 * HOUR, sessionId: 'ses_week' }],
          terminals: []
        }
      ],
      terminals: new Map(),
      sweep,
      sessions: new Map([
        ['ses_week', { title: 'Plan the week', createdAt: NOW - 6 * HOUR, tokens: 1000, messages: 12 }],
        ['ses_dsh', { title: 'Fix the panel', createdAt: NOW - HOUR, tokens: 50, messages: 2 }]
      ])
    })
  )
  assert.deepEqual(
    rows.map((row) => [row.kind, row.handle, row.title, row.workspace, row.agent, row.state, row.sessionId, row.tokens, row.memory, row.idle]),
    [
      ['chat', 'chat:orca-chat-1', 'Plan the week', 'notes', 'omp', 'done', 'ses_week', 1000, 660_000_000, false],
      ['chat', 'chat:ses_dsh', 'Fix the panel', 'notes', 'dsh', null, 'ses_dsh', 50, 120_000_000, false],
      ['chat', 'chat:orca-chat-2', 'Spike', 'sandbox', 'omp', null, null, null, 1, false]
    ]
  )
})

test('a chat whose session a terminal already shows gets no second row', () => {
  const sweep = { ...parseSweep(SWEEP), chats: [{ id: 'ses_1', agent: 'omp', name: 'SEED', workspaceId: null, workspace: null, cpu: 0, memory: 1 }] }
  const rows = buildRows(input({ sweep }))
  assert.equal(rows.filter((row) => row.kind === 'chat').length, 0)
})

test('samples at the chosen interval only while a panel watches', () => {
  assert.equal(nextSampleDelay({ now: NOW, watchedAt: NOW - 10_000, sampleMs: 5000 }), 5000, 'watched within 30 s')
  assert.equal(nextSampleDelay({ now: NOW, watchedAt: NOW - 31_000, sampleMs: 5000 }), 30_000, 'watched too long ago')
  assert.equal(nextSampleDelay({ now: NOW, watchedAt: 0, sampleMs: 5000 }), 30_000, 'never watched')
  assert.equal(nextSampleDelay({ now: NOW, watchedAt: 0, sampleMs: 60_000 }), 60_000, 'a longer interval is kept')
})
