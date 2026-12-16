# Agent Monitor Mimamori guide

## Reading the panel

- **Agents RAM** and **Agents CPU** at the top add up every terminal running an agent and every agent chat, with a chart: the agents and everything they started. With **All** below, they become **Terminals RAM** and **Terminals CPU** and count plain terminals too, such as a dev server. **Machine** beside each label is the whole machine for comparison, and **Orca app** is what Orca itself uses outside its terminals.
- **5m**, **15m**, **1h** and **3h** beside the title set how far back every chart in the panel reaches. 5m and 15m draw every sample; 1h and 3h draw one average per minute. The charts start when Orca does, so a long range fills as Orca keeps running.
- The summary line counts agents that are **working**, that **need you** (blocked or waiting for an answer) and that are **idle**. Press one to show only those; press it again to show all.
- Each row is one terminal, or one agent chat Orca runs without a terminal: status and how long it has been in it, agent, workspace, RAM and CPU. A chat reads **omp chat** (or **Chat** before Orca reports its status); it has no terminal to show or close, so it never counts as idle. The faint bar behind a row is its RAM next to the heaviest session; the small chart is its CPU.
- Press a row for its details: CPU in cores, tokens and messages, session age, last output, running tool, process count, a memory chart, subagents and the busiest processes under it.

**Agents** shows terminals running an agent; **All** adds plain terminals, such as a dev server.

## Numbers

- RAM and CPU are the same sweep as Orca's Resource Usage, for each terminal's whole process tree. Apps outside Orca's terminals, such as a browser, and the Orca app are not in the cards' figures; **Machine** has everything.
- RAM is each process's **footprint**, the Memory column of Activity Monitor. It includes memory macOS has compressed, so on a Mac that compresses a lot, the agents' total can be higher than the RAM they hold right now, and even higher than what the whole machine has in use. **Machine** RAM is what Orca reads as in use under memory pressure; menu bar apps that count cached memory as used show a higher percentage.
- CPU is a share of the whole machine, like the macOS menu bar: on a 10-core Mac, one busy core is 10%. The details show it in cores. **Machine** CPU counts every process between two samples, so it reads like the menu bar's. The busiest processes in a row's details, and agents outside Orca, read their CPU over the last samples (up to 30 seconds).
- The panel samples every **Sample every** seconds while it is open, and every 30 seconds while it is closed, so the status bar keeps going at little cost. Opening the panel samples at once.
- Tokens and messages come from Orca's Agent Session History and refresh every 30 seconds.

## Idle and closing

An agent is **idle** when it is done and has printed nothing for **Idle after** hours (2 by default). **Close idle** closes all of them; **Close session** in a row's details closes one. Both ask for a second, separate press, and a double-click does not count.

**How to close a session**:

- `cli` (default): closes it in the background with `orca terminal close`, in any workspace.
- `focus`: Orca shows the session first and closes it through the plugin API, so Orca's view moves to it.

Closing a terminal ends the agent in it. Its conversation stays in the agent's history and can be resumed from Orca.

## Outside Orca

Agent CLIs that run as a process of their own name (`omp`, `claude`, `codex`, `opencode`, `cursor-agent`, `droid`, `amp`, `goose`, `crush`, `kimi`, `aider`) are listed under **Outside Orca** when they are not in an Orca terminal: in another terminal app, a multiplexer such as tmux, or left behind with no app. So are CLIs that run as a Node, Bun or Deno script, told apart by their command line: Gemini CLI, GitHub Copilot CLI, Qwen Code, and npm installs of Claude Code, Codex, OpenCode and Amp. Each shows where it runs, how long, RAM and CPU.

- Agents started by another agent count under that agent, not on their own.
- An agent's own background helpers (such as `omp __omp_worker_daemon_broker`) are left out.
- Desktop apps that share a CLI's name, such as the Claude app, are left out.

**Quit** sends `SIGTERM`, as closing its window would, after a second press; the agent saves and exits, and its session can be resumed (for omp, `omp --resume <id>`). Turn the list off with **Agents outside Orca**.

## Subagents

Subagents come from Orca's `agent.tool.before` and `agent.tool.after` hooks: a `Task`, `task`, `Agent` or `spawn_agent` call shows as a subagent until it returns. Only agents whose Orca hooks report tool calls show them (Claude Code today). OpenCode and omp start subagents too, but Orca 1.4.286 reports none of their tool calls to plugins, so their rows show no subagents and no running tool. Agent Monitor Mimamori only observes these hooks and never blocks or changes a call.

## Alerts and status bar

The status bar shows `working/agents · RAM`, accent while agents work, amber when one needs you, red when one is over the RAM alert. Its tooltip lists the heaviest sessions and agents outside Orca. Press it to toggle the sidebar.

Notifications fire once when a session goes over **Alert above RAM** (it re-arms below 90%), and once per wait when an agent has waited for you **Alert when waiting** minutes. Set either to **Off** to stop it.

## Settings

Press the sliders button at the top right of the panel. Each setting offers a few common choices and is saved as you press it; **Done** goes back to your agents. Orca's **Settings → Plugins → Agent Monitor Mimamori** holds the same settings and takes any value in range, which the panel then shows as one more choice.

The sun or moon button beside it flips the panel between light and dark in one press. **Theme** in the settings holds the same choice and adds **Auto**, which follows Orca's theme again. It is the panel's own, remembered with it, and not one of Orca's settings. Hover the title to see when the panel last sampled; **Sample now** is in Orca's command palette.

| Setting | Default | |
| --- | --- | --- |
| Sample every (seconds) | 5 | 2 to 60, while the panel is open; every 30 s otherwise. |
| How to close a session | `cli` | `cli` or `focus`, above. |
| Idle after (hours) | 2 | |
| Alert above RAM (MB) | 2048 | 0 turns it off. |
| Alert when waiting (minutes) | 10 | 0 turns it off. |
| Agents outside Orca | on | |

## Version and updates

The bottom of the panel's settings shows the version you run, read from the plugin's own `orca-plugin.json`. **Check for updates** asks GitHub once for the latest stable release of [0xskars/agent-monitor-mimamori](https://github.com/0xskars/agent-monitor-mimamori/releases) and says whether you are up to date, a newer version is out, or you run something newer than any release, such as a development build. Prereleases and drafts never count. It checks only when you press it, never on a timer, and presses while a check runs share it. If it fails, it says why (offline, no answer within 10 seconds, GitHub's hourly limit for unsigned requests, with when to try again) and offers **Try again**. [SECURITY.md](../SECURITY.md) lists exactly what the request sends.

The check never installs or changes anything; Orca installs updates, as for any plugin:

- **From Orca's plugin directory or Git** (`0xskars.agent-monitor-mimamori` in Orca's Settings → Plugins): **Get update** opens [the plugin's page](https://orca.dev/plugins/0xskars/agent-monitor-mimamori) in Orca's plugin directory, where **Open in Orca** leads back to Orca's Settings → Plugins; **Update** there installs it, or Orca does on its own with **Update plugins automatically** on. The directory lists a new GitHub release within about an hour, so for that long GitHub can be ahead of what Orca offers. An install pinned to a commit stays on it.
- **From a folder** (`local.agent-monitor-mimamori`): Orca updates it from that folder, so bring the folder to the new release (for a clone, `git pull`), then press **Update** for it in Orca's Settings → Plugins.
- **A development build** (`orca plugin dev load`) runs from its folder: update the folder and Orca reloads it.

**Release notes** opens the release on GitHub. The first time either button opens a site, Orca asks you to allow it.

## Requests

A dev-loaded Agent Monitor Mimamori (key `local.agent-monitor-mimamori`) answers these with `orca plugin dev request`:

```sh
K=local.agent-monitor-mimamori
orca plugin dev request $K pulse.sample --json                                   # sample now
orca plugin dev request $K pulse.get --json                                      # last sample and history
orca plugin dev request $K pulse.focus --data '{"handle":"term_…"}' --json      # show a terminal
orca plugin dev request $K pulse.close --data '{"handles":["term_…"]}' --json   # close terminals
orca plugin dev request $K pulse.quit --data '{"pid":12345}' --json             # quit an agent outside Orca
orca plugin dev request $K pulse.version --json                                  # the version and how it was installed
orca plugin dev request $K pulse.checkUpdate --json                              # ask GitHub for the latest release
```

`pulse.close`, `pulse.focus` and `pulse.quit` only accept terminals and processes the last sample listed. They do not ask twice: that is the panel's job, so only call them on things you mean to end.

## Troubleshooting

- **"Couldn't read RAM and CPU"**: the worker could not run the `orca` CLI. It uses the one Orca ships with (`orca`, `orca-ide` on Linux, `orca.exe` on Windows), else that name from `PATH`. Status, tokens and subagents still work. If it keeps failing, [open an issue](https://github.com/0xskars/agent-monitor-mimamori/issues) with the message: Orca 1.4.308 does not pass `ORCA_CLI_COMMAND` to plugins, so setting it yourself does not help.
- **No RAM for an SSH workspace**: Orca's resource sweep covers this machine only.
- **Logs**: `orca plugin logs local.agent-monitor-mimamori` (or the key `orca plugin list` shows).
