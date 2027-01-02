# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- The weekly check now finds Orca's typings and test kit with the standalone CLI in Orca 1.4.329. This affected CI only, not installed plugins ([#7](https://github.com/0xskars/agent-monitor-mimamori/issues/7)).

## [0.1.6] - 2026-12-28

### Fixed

- Keep sampling in the background on Windows and Linux when Orca runs plugins in its new runtime. A missing CLI no longer risks bringing Orca's window to the front ([#5](https://github.com/0xskars/agent-monitor-mimamori/issues/5)).

## [0.1.5] - 2026-12-16

### Added

- Panel settings now show your installed version. Press **Check for updates** to compare it with the latest stable release on GitHub, see release notes and find out how to update. The check never installs anything.

## [0.1.4] - 2026-12-15

### Fixed

- RAM and CPU on a Linux AppImage: the worker runs the `orca-ide` CLI Orca ships in `resources/bin`, where a bare `orca-ide` started the AppImage's Electron binary as Node and failed every sample ([#3](https://github.com/0xskars/agent-monitor-mimamori/issues/3)).

## [0.1.3] - 2026-12-08

### Added

- Agents outside Orca include CLIs that run as a Node, Bun or Deno script, told apart by their command line: Gemini CLI, GitHub Copilot CLI, Qwen Code, and npm installs of Claude Code, Codex, OpenCode and Amp.

### Changed

- Cheaper while nobody looks: with the panel closed it samples every 30 seconds instead of every few, and opening it samples at once. Windows reads its process table at most every 30 seconds.
- The busiest processes in a row's details and agents outside Orca read their CPU over the last samples, not averaged over each process's life as Linux and Windows report it.

### Fixed

- The Claude and Goose desktop apps were listed as agents outside Orca on macOS since 0.1.2, with a Quit that would have closed them.

## [0.1.2] - 2026-12-08

### Added

- Light or dark in one press: a sun/moon button in the panel's header, and a Theme row in its settings with Auto to follow Orca's theme again.
- Agent chats Orca runs without a terminal get a row of their own, with RAM, CPU, status, tokens and messages, so a chat-only Orca no longer reads zero ([#2](https://github.com/0xskars/agent-monitor-mimamori/issues/2)).

### Changed

- A calmer header: the last sample time moved to the title's tooltip, and Sample now to Orca's command palette only.
- The cards are labelled **Agents RAM** and **Agents CPU** and count only terminals running an agent (**Terminals** with **All**), with the whole machine's figures beside them, so they no longer read as the Mac's own numbers. **Orca itself** reads **Orca app**.

### Fixed

- The light screenshots in the README and the plugin directory showed the panel in its dark theme.
- RAM and CPU on Windows: the worker runs the `orca` CLI Orca ships with, where a bare `orca` started `Orca.exe` as Node and failed every sample ([#1](https://github.com/0xskars/agent-monitor-mimamori/issues/1)).
- A long error no longer fails every sample: the status bar tooltip stays within Orca's 256-character limit, and a failed command shows the line naming its error instead of a stack trace.
- Agents outside Orca, process trees and **Quit** on Windows, from a PowerShell process query in place of `ps`.

## [0.1.1] - 2026-12-07

### Added

- Settings inside the panel: a sliders button at the top opens every setting with a few common choices, saved as you press, so alerts can be changed or turned off without leaving the panel.

## [0.1.0] - 2026-12-03

### Added

- A sidebar panel with every Orca terminal: agent status and how long it has been in it, workspace, agent, dispatched task, RAM and CPU (as a share of the whole machine), tokens and messages, session age, last output and the busiest processes under it.
- Memory and CPU charts for all terminals, a CPU sparkline per session, and a memory chart in each session's details, over the last 5 minutes, 15 minutes, hour or 3 hours.
- Sort by RAM, CPU, tokens, age or status; show agents only or every terminal; filter to working, needing you or idle from the summary line.
- Live subagents and the running tool, from Orca's tool hooks, for agents whose tool calls Orca reports (Claude Code today).
- **Close session** and **Close idle**, each after two separate presses, in the background with the `orca` CLI or, with **How to close a session** set to `focus`, through Orca's plugin API.
- **Outside Orca**: agent CLIs running in other terminal apps or left behind, with where they run, how long, RAM and CPU, and **Quit** (`SIGTERM`, after two presses).
- A status bar item with working agents and their RAM, and notifications when a session crosses a RAM limit or waits for you too long.
- Settings: sample interval, close method, idle time, RAM and waiting alerts, agents outside Orca.
- A plugin icon and a matching sidebar icon.
