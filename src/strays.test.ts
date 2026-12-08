import { assert, test } from 'orca/testing'
import { agentFromCommandLine, childrenByParent, findStrays, isScriptHost, parseWindowsProcesses, scriptHostsOutside, type Proc } from './model'

const NOW = 1_800_000_000_000

test('script hosts are node, bun and deno', () => {
  for (const name of ['node', 'Node', 'bun', 'deno']) assert.ok(isScriptHost(name), name)
  for (const name of ['nodejs', 'python3', 'claude', '']) assert.ok(!isScriptHost(name), name)
})

test('a script host names the agent npm package it runs', () => {
  const cases: [string, string][] = [
    ['node /usr/local/lib/node_modules/@google/gemini-cli/dist/index.js', 'gemini'],
    ['node --no-warnings /opt/homebrew/lib/node_modules/@github/copilot/index.js', 'copilot'],
    ['node /usr/lib/node_modules/@qwen-code/qwen-code/cli.js', 'qwen'],
    ['node /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume', 'claude'],
    ['node /usr/local/lib/node_modules/@openai/codex/bin/codex.js', 'codex'],
    ['node /home/me/.npm-global/lib/node_modules/opencode-ai/bin/opencode', 'opencode'],
    ['node /usr/local/lib/node_modules/@sourcegraph/amp/dist/main.js', 'amp'],
    ['node /usr/local/bin/npx -y @google/gemini-cli@latest', 'gemini'],
    ['node /Users/Me/Library/pnpm/global/5/node_modules/@Google/Gemini-CLI/dist/index.js', 'gemini']
  ]
  for (const [commandLine, agent] of cases) assert.equal(agentFromCommandLine(commandLine), agent, commandLine)
})

test('a script host names the agent bin it runs', () => {
  const cases: [string, string][] = [
    ['node /usr/local/bin/gemini --yolo', 'gemini'],
    ['/usr/local/bin/node --enable-source-maps /home/me/.local/bin/copilot', 'copilot'],
    ['bun run /home/me/.bun/bin/qwen', 'qwen'],
    ['deno run -A /home/me/bin/claude.ts', 'claude'],
    ['node /opt/homebrew/bin/codex exec "fix it"', 'codex'],
    ['node opencode', 'opencode'],
    ['node /usr/local/bin/amp', 'amp'],
    ['node /Users/me/.local/bin/cursor-agent', 'cursor-agent'],
    ['/Applications/My Tools.app/Contents/MacOS/node /usr/local/bin/gemini', 'gemini'],
    // A CLI that rewrote its process title.
    ['gemini --yolo', 'gemini']
  ]
  for (const [commandLine, agent] of cases) assert.equal(agentFromCommandLine(commandLine), agent, commandLine)
})

test('Windows command lines name the agent too', () => {
  const cases: [string, string][] = [
    ['node C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js', 'gemini'],
    ['"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@github\\copilot\\index.js"', 'copilot'],
    ['"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\me\\AppData\\Roaming\\npm\\qwen.js" --yolo', 'qwen'],
    ['C:\\PROGRAM FILES\\NODEJS\\NODE.EXE C:\\Tools\\Codex', 'codex']
  ]
  for (const [commandLine, agent] of cases) assert.equal(agentFromCommandLine(commandLine), agent, commandLine)
})

test('other Node programs name no agent', () => {
  for (const commandLine of [
    'node server.js',
    'node server.js --name gemini',
    'node /Users/me/app/node_modules/.bin/vite --port 5173',
    'node /usr/local/bin/npx vite',
    'node /Users/me/.vscode/extensions/node_modules/@github/copilot-language-server/dist/language-server.js --stdio',
    'node --inspect /srv/claude-proxy.js',
    '"C:\\Program Files\\nodejs\\node.exe" C:\\work\\app\\server.js',
    'node',
    ''
  ]) {
    assert.equal(agentFromCommandLine(commandLine), null, commandLine)
  }
})

function proc(pid: number, ppid: number, name: string, memory = 1000): Proc {
  return { pid, ppid, memory, cpu: 0, cpuTime: null, elapsedMs: 60_000, name }
}

// Orca with a terminal running Gemini CLI; Gemini CLI in iTerm2 (relaunched by itself) beside a
// dev server; omp in tmux running Copilot CLI.
const WORLD = [
  proc(1, 0, 'launchd'),
  proc(500, 1, 'Orca'),
  proc(510, 500, 'zsh'),
  proc(520, 510, 'node'),
  proc(600, 1, 'iTerm2'),
  proc(610, 600, 'login'),
  proc(620, 610, '-zsh'),
  proc(630, 620, 'node', 300_000),
  proc(640, 630, 'node', 200_000),
  proc(650, 620, 'node', 90_000),
  proc(700, 1, 'tmux'),
  proc(710, 700, 'zsh'),
  proc(720, 710, 'omp', 100_000),
  proc(730, 720, 'node', 80_000)
]
const CHILDREN = childrenByParent(WORLD)
const INSIDE = [500]
/** What `agentFromCommandLine` reads from each script host outside Orca. */
const SCRIPTS = new Map([
  [520, 'gemini'],
  [630, 'gemini'],
  [640, 'gemini'],
  [730, 'copilot']
])

test('only script hosts outside Orca need their command line read', () => {
  assert.deepEqual(scriptHostsOutside(WORLD, CHILDREN, INSIDE), [630, 640, 650, 730])
})

test('a Node agent outside Orca is listed with its host app and its own processes', () => {
  const strays = findStrays(WORLD, CHILDREN, INSIDE, NOW, SCRIPTS)
  assert.deepEqual(
    strays.map((stray) => [stray.pid, stray.agent, stray.host, stray.processes, stray.memory]),
    [
      [630, 'gemini', 'iTerm2', 2, 500_000],
      [720, 'omp', 'tmux', 2, 180_000]
    ]
  )
})

test('a Node agent under Orca is not listed', () => {
  const strays = findStrays(WORLD, CHILDREN, INSIDE, NOW, SCRIPTS)
  assert.ok(!strays.some((stray) => stray.pid === 520))
  assert.ok(findStrays(WORLD, CHILDREN, [], NOW, SCRIPTS).some((stray) => stray.pid === 520), 'listed once Orca does not own it')
})

test('a Node agent another agent started is not listed', () => {
  const strays = findStrays(WORLD, CHILDREN, INSIDE, NOW, SCRIPTS)
  assert.ok(!strays.some((stray) => stray.pid === 640), 'Gemini CLI relaunched by itself')
  assert.ok(!strays.some((stray) => stray.pid === 730), 'Copilot CLI run by omp')
})

test('without command lines, script hosts are not agents', () => {
  assert.deepEqual(
    findStrays(WORLD, CHILDREN, INSIDE, NOW).map((stray) => stray.pid),
    [720]
  )
})

test('desktop apps named like an agent CLI are not listed', () => {
  // macOS: the Claude and Goose apps run as `Claude` and `Goose`; their CLIs are lowercase.
  const mac = [proc(900, 1, 'Claude'), proc(901, 1, 'Goose'), proc(902, 1, 'claude')]
  assert.deepEqual(findStrays(mac, childrenByParent(mac), [], NOW).map((stray) => stray.pid), [902])
  // Windows: Claude's app runs as claude.exe from its versioned app folder, with Electron helpers.
  const row = (pid: number, name: string, args: string) => ({ pid, ppid: 4, memory: 1, cpuMs: 0, ageMs: 1000, name, args })
  const { procs } = parseWindowsProcesses([
    row(910, 'claude.exe', String.raw`"C:\Users\me\AppData\Local\AnthropicClaude\app-1.0.211\claude.exe"`),
    row(911, 'claude.exe', String.raw`"C:\Users\me\AppData\Local\AnthropicClaude\claude.exe" --type=renderer`),
    row(912, 'Claude.exe', String.raw`"C:\Users\me\.local\bin\claude.exe" --resume`)
  ])
  assert.deepEqual(findStrays(procs, childrenByParent(procs), [], NOW).map((stray) => [stray.pid, stray.agent]), [[912, 'claude']])
})
