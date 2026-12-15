# Security

## Reporting a vulnerability

Please report it privately through [GitHub's private vulnerability reporting](https://github.com/0xskars/agent-monitor-mimamori/security/advisories/new), not in a public issue. Include what you found, how to reproduce it and the Agent Monitor Mimamori and Orca versions.

Fixes go into the latest version.

## What Agent Monitor Mimamori can do

Agent Monitor Mimamori is a `trusted-worker` plugin: its worker runs as a Node.js process on the Orca host with your user account's access. It makes no network requests, writes no files and has no dependencies.

What it runs:

- `orca diagnostics memory --json` and `orca terminal list --json` every few seconds while the panel is open and every 30 seconds otherwise, for RAM and CPU per terminal. The CLI is `ORCA_CLI_COMMAND` when Orca sets it, else the one Orca ships in its own `resources/bin` (`orca-ide` on Linux), else `orca` (`orca-ide` on Linux) from `PATH`.
- `/bin/ps`, for the processes under each terminal and for agents running outside Orca, and `ps -o pid=,args=` for the command lines of Node, Bun and Deno processes outside Orca, to tell agent CLIs from other scripts. On Windows, one `Get-CimInstance Win32_Process` query through `powershell.exe` instead, at most every 30 seconds, and `Get-Process` (and, for a script, its command line) before **Quit**.
- `orca terminal close --terminal <id>`, only after you press **Close** twice, and only for a terminal the panel shows.

What it can end: with **Agents outside Orca** on (the default), **Quit** sends `SIGTERM` to an agent CLI the panel lists (after two presses), the same signal closing its window would send; Windows has no such signal, so there it ends the process outright. It checks the process is still that agent first.

What it observes: the `agent.tool.before` and `agent.tool.after` hooks, to show subagents and the running tool. It never blocks or changes a call. Tool names and the first line of a subagent's description are kept in memory for the panel and dropped when the terminal closes; nothing from them is logged, stored or sent anywhere.

It asks Orca for:

| Capability | Why |
| --- | --- |
| `workspace:read` | List workspaces and their terminals. |
| `workspace:write` | **Show in Orca** (`terminal.focus`). |
| `agent:read` | Agent status and its changes. |
| `history:read` | Token and message counts and session start times; never the conversation. |
| `terminal:send` | Closing with the `focus` method (`terminal.close`). Agent Monitor Mimamori never types into a terminal. |
| `notifications:show` | RAM and waiting alerts. |
| `settings:own` | Read its own settings. |

`orca plugin inspect .` prints the same access as Orca describes it.
