<p align="center"><img src="images/icon.png" alt="" width="128" /></p>

<h1 align="center">Agent Monitor Mimamori</h1>

<p align="center">An agent monitor for <a href="https://orca.dev">Orca</a>: who is working, who needs you, how much RAM and CPU each session takes, and which subagents are alive. <i>Mimamori</i> (見守り) is Japanese for watching over someone with care.</p>

<p align="center">
  <a href="https://github.com/0xskars/agent-monitor-mimamori/actions/workflows/ci.yml"><img src="https://github.com/0xskars/agent-monitor-mimamori/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/0xskars/agent-monitor-mimamori/releases/latest"><img src="https://img.shields.io/github/v/release/0xskars/agent-monitor-mimamori?label=release&color=5b8def" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/license-MIT-5b8def" alt="License: MIT" />
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/panel-dark.png" />
    <img src="images/panel-light.png" alt="Agent Monitor Mimamori in Orca: the list of agents, one agent's details and agents outside Orca" width="960" />
  </picture>
</p>

## Features

- **Every session at a glance**: working, needs you, done or idle, and for how long; agent, workspace and dispatched task. Agent chats Orca runs without a terminal are listed too. Filter by status from the summary line.
- **RAM and CPU**: what your agents use, from the same sweep as Orca's Resource Usage, next to the whole machine's figures, with charts and a sparkline per session over the last 5 minutes, 15 minutes, hour or 3 hours. CPU reads as a share of the whole machine, like the menu bar. [Numbers →](docs/guide.md#numbers)
- **Inside a session**: tokens and messages, session age, last output, the running tool and the busiest processes under it.
- **Subagents**: live subagents from Orca's tool hooks, for agents whose tool calls Orca reports (Claude Code today; not OpenCode or omp yet). [Subagents →](docs/guide.md#subagents)
- **Close stale sessions**: one at a time or every idle one, always after a second press. [Closing →](docs/guide.md#idle-and-closing)
- **Outside Orca**: agent CLIs left running in other terminal apps, tmux or nowhere, with Quit. [Outside Orca →](docs/guide.md#outside-orca)
- **Status bar and alerts**: working agents and their RAM in the status bar; a notification when a session crosses a RAM limit or waits for you too long.
- **Version and updates**: the version you run in the panel's settings, and **Check for updates** against the latest GitHub release when you press it. [Updates →](docs/guide.md#version-and-updates)

## Install

Get Agent Monitor Mimamori from [Orca plugins](https://orca.dev/plugins/0xskars/agent-monitor-mimamori), or run:

```sh
orca plugin install 0xskars/agent-monitor-mimamori
```

Orca lists the access it asks for before it runs; [SECURITY.md](SECURITY.md) explains each one. The plugin writes no files and has no dependencies. Only **Check for updates** contacts GitHub's public API, without sending any agent or workspace data. RAM and CPU come from the `orca` CLI Orca ships with, on macOS, Linux and Windows. If the worker can't find that CLI, it still shows agent status, tokens and subagents.

## License

[MIT](LICENSE)
