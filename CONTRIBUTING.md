# Contributing

Thanks for helping. The best way in is an [issue](https://github.com/0xskars/agent-monitor-mimamori/issues/new/choose): a bug with steps to reproduce, or an idea with the problem it solves.

Everyone taking part, in issues, pull requests and discussions, follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Prerequisites

- [Orca](https://orca.dev) 1.4.274 or newer, with its `orca` CLI.
- Node.js, for `npx` (type checking only; the plugin itself has no build step and no dependencies).
- macOS, Linux or Windows: RAM and CPU come from `orca`, and process trees from `/bin/ps` (a PowerShell query on Windows).

## Setup

```sh
git clone https://github.com/0xskars/agent-monitor-mimamori.git && cd agent-monitor-mimamori
orca plugin types .      # writes the Orca typings into .orca/
orca plugin dev load .   # then re-run with the --approve <fingerprint> it prints
```

Orca reloads the plugin when files change. A dev-loaded Agent Monitor Mimamori answers `orca plugin dev request local.agent-monitor-mimamori <request>` (see [the guide](docs/guide.md#requests)).

When you try **Quit** or **Close** from a script, use a process or terminal you started for the test: the worker trusts its caller, and only the panel asks twice.

## Checks

CI runs these on every push and pull request, against the Orca version pinned in `.github/orca.json`:

```sh
orca plugin types .
npx -y -p typescript@7.0.2 tsc -p . --noEmit   # types
orca plugin validate .                          # manifest and packaging
orca plugin test .                              # unit and worker tests (*.test.ts)
orca plugin release-entry .                     # the catalog entry builds
```

`orca plugin check .` runs without the app. It renders components panels, not this plugin's HTML panel. The worker tests above mount the worker; use a dev load to check the panel in Orca.

## Code map

| File | What it does |
| --- | --- |
| `orca-plugin.json` | Manifest: panel, status bar item, commands, hooks, settings, capabilities. |
| `src/worker.ts` | The worker: samples on a timer, runs `orca` and `ps`, answers the panel, closes and quits, alerts, status bar. |
| `src/model.ts` | Pure rules: parsing the CLI and `ps`, joining them into rows, idle, agents outside Orca, alerts, settings. |
| `src/activity.ts` | What the tool hooks report: the running tool and live subagents. |
| `src/history.ts` | The rolling RAM and CPU series, shared by the worker and the panel. |
| `src/format.ts` | Bytes, percents, counts and durations. |
| `src/protocol.ts` | The worker and panel contract. |
| `src/update.ts` | The shipped version, SemVer, and the update check against the latest GitHub release. |
| `src/node.d.ts` | Types for the few Node built-ins the worker uses. |
| `src/ui/panel.html`, `panel.ts` | The sidebar panel: state, clicks, two-press confirms. |
| `src/ui/view.ts` | Pure HTML builders for the panel. |
| `src/ui/chart.ts` | SVG paths and scales for the charts. |
| `src/ui/panel.css` | All styles, from Orca's theme variables. |

## Conventions

- The worker is the only one that reads the machine or changes anything; the panel asks it through requests.
- Keep logic pure and in testable modules (`model`, `activity`, `history`, `view`, `chart`), with a `*.test.ts` beside each.
- Anything an agent or another process supplies is untrusted: escape it in HTML, bound what you keep, never pass it to a shell.
- Destructive actions take two separate presses in the panel, and the worker refuses targets the panel did not show.
- No native `<select>`, checkbox or other system controls; use the existing segmented controls and buttons.
- Comments are one line.

## Pull requests

Pull requests are open to collaborators only. Anyone can read them and comment, and anyone can open an issue; a change that an issue agrees on can be invited as a pull request.

For collaborators:

1. Branch from `main` and keep the change to one topic.
2. Add or update tests for logic changes; CI has to pass.
3. Update `README.md`, `docs/guide.md` and `CHANGELOG.md` (under **Unreleased**) when behaviour changes.
4. Open the pull request and fill in the template. `@0xskars` reviews every change; it is squash-merged.

## Forks

Agent Monitor Mimamori is MIT licensed: you may fork it, change it and publish your own version. A fork cannot change this repository. If you publish a fork as an Orca plugin, give it its own name and `id` so it is not mistaken for Agent Monitor Mimamori.

## Images

`images/` (the icon, the cover, and the README and catalog screenshots in both themes) is made from made-up agents, never a real session:

```sh
.github/art/make.sh
```

It dev-loads a copy of the plugin with `.github/art/demo-worker.ts`, shoots its panel as Orca draws it, composes `.github/art/cover.html` and `hero.html` with Google Chrome, and draws the icon from `.github/art/icon.svg`. It needs macOS, the Orca app and Chrome, and hides Orca's window for a few seconds while it shoots the light theme. Change the layouts in those HTML files, the icon in `icon.svg`, or the agents in `demo-worker.ts`.

## Releases

A release is a `vX.Y.Z` tag on `main` whose version matches `orca-plugin.json` and has a dated section in `CHANGELOG.md`. The Release workflow checks both, runs every check, and publishes the GitHub release with its notes and a provenance attestation; the Orca plugin directory picks up the tag within an hour. Only the maintainer can push release tags.

A weekly workflow checks the latest Orca release and opens a pull request that moves CI to it when every check passes, or an issue when one fails.
