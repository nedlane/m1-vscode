# M1 Script for VS Code (`m1-vscode`)

Language support for MoTeC **M1 scripts** (`.m1scr`) in Visual Studio Code.

It is a **thin client**: syntax highlighting and language registration live
here; every language feature is provided by the shared
[m1-lsp](https://github.com/C-Nucifora/m1-lsp) server, and project editing by
the bundled [m1-project](https://github.com/nedlane/m1-project) CLI. The
Neovim counterpart is [nvim-m1](https://github.com/C-Nucifora/nvim-m1).

## Install

Download the VSIX for your platform from the
[Releases page](https://github.com/nedlane/m1-vscode/releases) and install
it:

```sh
code --install-extension m1-vscode-<platform>.vsix
```

Updates use the same installation step: download the latest VSIX and install
it again. The extension is distributed through GitHub Releases; Marketplace
and Open VSX publishing are not configured, so this installation does not
automatically update the extension.

The per-platform VSIXes bundle the matching `m1-lsp` and `m1-project`
binaries — end users need nothing extra and no network. (Intel macOS and
other uncovered platforms: see below.)

## Features

- **Syntax highlighting** — a TextMate baseline refined by LSP semantic
  tokens, so channels, groups, parameters and member paths are resolved
  against the project model rather than guessed by regex.
- **Language features** — diagnostics (syntax, lint, type), hover,
  completion, go-to-definition and -implementation, references, rename,
  document symbols, formatting, inlay hints, code actions, call hierarchy.
  The extension pins itself as the default formatter for `.m1scr`, so
  **Format Document**, `editor.formatOnSave` and on-type re-indentation
  (typing `}` snaps the block to the manual's tab + Allman layout) all work
  with no setup.
- **Multi-root workspaces** — one server per M1 project root, including
  projects opened through a single script outside the workspace. Standalone
  scripts and untitled buffers use a separate server for local language features.
- **Simulation controls** let you inspect a scenario or replay log in a
  script. [Choose a sample](#inspect-a-simulation) to see channel values in
  hovers and optional inlay hints.
- **M1 Project explorer** — a tree view of the project's component hierarchy
  with context-menu editing actions.
- **Project editing** — the full `m1-project` verb set as `M1:` commands
  (create channels/parameters/constants/tables/groups/functions; set
  security, type, unit, call rate, display properties, tags; rename, delete,
  validate). Every edit is validated by the CLI instead of hand-editing XML,
  and the language servers reload automatically afterwards.
- **Extras** — a security-matrix overview webview, an `m1` task type with
  problem matcher, and a _Get started with M1_ walkthrough.

## The server binary

The extension resolves `m1-lsp` in this order:

1. the `m1.server.path` setting (supports `~` and `${workspaceFolder}`),
2. the binary bundled in the extension's `server/` directory,
3. `m1-lsp` on your `PATH`.

A daily workflow checks all four bundled tools for newer stable releases.
It opens a toolchain-pin PR after all supported platform assets and their
checksums are available. That PR needs review and approval; merging it tags
a new extension version and publishes the platform VSIXes to GitHub
Releases. Until it is merged, the extension keeps its existing tool pins.

The platform VSIXes also bundle `m1-lint` and `m1-fmt`, which back the
`m1: lint` / `m1: fmt check` tasks; each resolves the same way (`m1.lint.path`
/ `m1.fmt.path` setting, then the bundled binary, then `PATH`).

### Intel macOS and other uncovered platforms

GitHub no longer reliably provides Intel-Mac CI runners, so there is no
Intel-Mac VSIX or prebuilt server. Install the server-less
`m1-vscode-universal.vsix` from Releases, build `m1-lsp` yourself
(`cargo build --release` in its repo), and set `m1.server.path` to the
binary. All features then work identically to the bundled builds.

## Inspect a simulation

1. Open a project with `Project.m1prj` and save the script you want to inspect.
   Click **Simulate** in the status bar or run **M1: Start Simulation…**.
   Choose an M1 scenario (`.toml` or `.json`) or a CSV replay log.
2. Hover over a channel in the script to see its value and time. Click the
   tick in the status bar for controls. **M1: Toggle Simulation Inlay Values**
   shows values beside assignments when VS Code's inlay hints are on.
3. Run **M1: Stop Simulation** to clear the values for that project. Commands
   apply to the active project for this window. They leave your settings files
   untouched, even if two projects share a workspace folder. If the active
   script's server stops, restart it before using the controls.

The bundled server supports **M1: First Tick** and **M1: Last Tick**. These
select each channel's first or last recorded sample. A channel that starts
late can have its first value after tick 0.

For numbered ticks, set `m1.server.path` in **User Settings** to a build of
`m1-lsp` that advertises `experimental.m1EvalTick`, then run
**M1: Restart Language Server**. Start Simulation now selects tick 0.
Use **M1: Go to Tick…** to enter a number. The status bar arrows run
**M1: Previous Tick** and **M1: Next Tick**. After **First Tick** or
**Last Tick**, choose a number before stepping. The server doesn't report
a single index for those selections.

The status bar shows the requested sample. The server leaves channel values
blank before their first write or past the end of the trace. Numbered ticks
show channel values only. For expression hovers, save your script and choose
**First Tick** or **Last Tick**.

To load a scenario each time you open a project, add these settings to its
VS Code folder settings. Replace the example path with your own.

```json
{
  "m1.eval.enabled": true,
  "m1.eval.scenario": "scenarios/idle.toml",
  "m1.eval.tick": "first",
  "m1.eval.inlay_values": true
}
```

Use a JSON number such as `2` for a specific tick. If your server only
supports **First Tick** and **Last Tick**, select either to resume evaluation
or switch servers.

With no source, `m1-lsp` uses experimental offline defaults. Watch for a
warning if the server can't use your file. The bundled server falls back to
offline defaults in that case. The new server leaves values blank.

## Settings

| Setting                          | Default    | Description                                                                                 |
| -------------------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `m1.server.path`                 | `""`       | Absolute path to the `m1-lsp` binary.                                                       |
| `m1.project.path`                | `""`       | Absolute path to the `m1-project` binary (else bundled/PATH).                               |
| `m1.lint.path`                   | `""`       | Absolute path to the `m1-lint` binary for the `m1: lint` task (else bundled/PATH).          |
| `m1.fmt.path`                    | `""`       | Absolute path to the `m1-fmt` binary for the `m1: fmt check` task (else bundled/PATH).      |
| `m1.trace.server`                | `"off"`    | Trace LSP traffic (`off`/`messages`/`verbose`).                                             |
| `m1.eval.enabled`                | `false`    | Show simulated values in channel hovers.                                                    |
| `m1.eval.scenario`               | `""`       | TOML or JSON path relative to the project root or absolute. Overrides the log.              |
| `m1.eval.log`                    | `""`       | CSV replay log, absolute or relative to the M1 project root.                                |
| `m1.eval.tick`                   | `"last"`   | `"first"`, `"last"` or a zero-based integer on a compatible server.                         |
| `m1.eval.inlay_values`           | `false`    | Show simulated channel values inline when evaluation is on.                                 |
| `m1.lint.maxLineLength`          | `88`       | Lint: maximum line length (L001).                                                           |
| `m1.lint.maxNestingDepth`        | `4`        | Lint: maximum block nesting depth (L008).                                                   |
| `m1.lint.maxComplexity`          | `10`       | Lint: maximum cyclomatic complexity (L009).                                                 |
| `m1.lint.maxCognitiveComplexity` | `15`       | Lint: maximum cognitive complexity (L019).                                                  |
| `m1.lint.exclude`                | `[]`       | Lint: glob patterns of files to skip.                                                       |
| `m1.format.lineWidth`            | `88`       | Formatter: wrap column.                                                                     |
| `m1.format.maxBlankLines`        | `2`        | Formatter: max consecutive blank lines.                                                     |
| `m1.format.indentStyle`          | `"tab"`    | Formatter + lint L010: indentation style (the manual mandates tabs).                        |
| `m1.format.indentWidth`          | `4`        | Formatter: spaces per indent level (used only when `indentStyle` is `"spaces"`).            |
| `m1.format.braceStyle`           | `"allman"` | Formatter: opening-brace placement (the manual mandates Allman).                            |
| `m1.format.continuationIndent`   | `1`        | Formatter: extra indent levels for wrapped continuation lines.                              |
| `m1.format.alignAssignments`     | `false`    | Formatter: align the `=` of contiguous simple assignments (opt-in).                         |
| `m1.format.alignConditions`      | `false`    | Formatter: align comparisons and logical operators across wrapped conditions (opt-in).      |
| `m1.format.reflowComments`       | `false`    | Formatter: split over-width `//` comment lines (opt-in).                                    |
| `m1.diagnostics.ignore`          | `[]`       | Disable diagnostics by code, any tool (lint `L*`, type `T*`).                               |
| `m1.diagnostics.select`          | `[]`       | If non-empty, run ONLY these codes.                                                         |
| `m1.diagnostics.ignoreSymbols`   | `[]`       | Suppress a code for one symbol: `CODE:Symbol.Path` entries (e.g. `T050:Root.Engine.Speed`). |

The editor supplies `m1.eval.*` settings directly to the server. For shared
lint, formatting and diagnostic options, commit an `m1-tools.toml` to the
workspace. Its values override the corresponding VS Code settings (see the
[m1-tools configuration docs](https://github.com/C-Nucifora/m1-tools#configuration)).
Generate one via **M1: Generate m1-tools.toml**.

## Commands

See [Inspect a simulation](#inspect-a-simulation) for simulation commands.

Server / tooling:

- **M1: Restart Language Server** · **M1: Show Language Server Output**
- **M1: Show Diagnostic Info** — extension, running-server and pinned versions,
  paths, per-client capabilities
- **M1: Generate m1-tools.toml** — write a fully-defaulted `m1-tools.toml` to the workspace

Project editing (all backed by the bundled `m1-project` CLI; see Features):

- Create: **M1: Create Channel…**, **M1: Create Parameter**,
  **M1: Create Constant…**, **M1: Create Table…** (1–3 axes),
  **M1: Create Group…**, **M1: Create Function**,
  **M1: Create Scheduled Function**
- Set: **M1: Set Component Security…**, **M1: Set Component Type**,
  **M1: Set Component Unit**, **M1: Set Quantity**,
  **M1: Set Validation Bounds**, **M1: Set Display Format**,
  **M1: Set Decimal Places**, **M1: Set Display Range**,
  **M1: Set Script Call Rate…**
- **M1: Add Tag** / **M1: Remove Tag**, **M1: Rename Component…**,
  **M1: Delete Component…**
- **M1: Validate Project**, **M1: Show Security Matrix**,
  **M1: Refresh Project Explorer**

The same actions are available from the **M1 Project** tree's context menus.
This list is guarded against rot: `node scripts/check-readme-commands.mjs`
(run in CI alongside the contributes test) fails when a contributed command
is missing here. The Settings table above is guarded by the parallel
`node scripts/check-readme-settings.mjs`.

## Debug a recorded simulation

Save your scripts. Run **M1: Debug Simulation…** and choose a TOML or JSON
scenario or a CSV log. Open **Watches** to plot selected channels. Step
through individual ticks, jump to a tick, or use **Continue** and
**Previous stop** to move between breakpoints.

- Press F9 on an executable line in a script for a source breakpoint.
  Add a channel condition such as `Root.Fan.Temperature >= 95` for a stop
  based on the sampled value. A source breakpoint can also have a condition.
- Select a calculation number to follow its inputs, including state from
  earlier ticks. Select the source location to open the corresponding script.
- **Compare run** checks another run on the same time axis. A dashed line
  marks its values. Select a first difference to jump to that tick.
- **Inject input** changes a number or boolean in memory. Scenarios also
  accept a time series such as `{"series":[[0,20],[0.1,100]]}`. The panel
  compares against the original run unless you chose another baseline.
  **Restore inputs** removes overrides. No project or scenario file is edited.

Run **M1: Open CI Simulation Failure…** and choose the private
`m1-failure.json` from a CI run. Open the same checkout used by CI and
preserve the relative paths of its scenario and configuration files. The
panel opens at the recorded tick and watches the reported channel. If CI
omitted a calibration, replay and comparisons also omit it, even when the
project contains `parameters.m1cfg`. Keep failure files, traces and LSP
traffic logs private.

The panel replays saved simulations independently of ordinary hover settings.
It never connects to an ECU. Set `m1.server.path` to a server advertising
`m1TraceDebugger`. For source breakpoints, calculations, calibration files
and temporary overrides, put an `m1-eval` build supporting `--debug-trace`
beside the server or on `PATH`, or set `M1_EVAL_PATH` before starting VS Code.
Restart the server after changing binaries. Channel playback, conditions
and comparisons work with the server's embedded evaluator.

## Compare saved projects and calibrations

Run **M1: Compare Project or Calibration…** from a project script.
Choose previous files or a local Git revision such as `HEAD`. Choose the
calibration-only mode to compare two `.m1cfg` files with the same project.
Git comparisons read the same paths at the chosen commit. They leave your
working tree, index and saved files alone.

Search by component, field or value. Select a result to open a read-only
side-by-side view. Permissions, schedules and table cells appear in separate
groups. Cell coordinates are zero-based X, Y, Z. The symbol `∅` means the
field is missing, while `""` is an empty value. This view compares the fields
supported by `m1-project diff` and excludes script bodies. If the bundled
tool lacks this command, set `m1.project.path` to a compatible binary.

## Develop

```sh
npm install
npm run server:fetch    # fetch the pinned m1-lsp server into server/
npm run build           # bundle to dist/extension.js
npm test                # grammar + contributes + end-to-end LSP smoke tests
npm run package         # produce a (current-platform) m1-vscode.vsix
```

Press `F5` in VS Code to launch an Extension Development Host. CI also gates
on `npm run compile` (type-check) and `npm run format:check` (prettier).

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).

## Trademark

Independent, community-built open-source tooling for the MoTeC® M1 script
language. Not affiliated with, authorised, or endorsed by MoTeC Pty Ltd.
"MoTeC" and "M1" are trademarks of MoTeC Pty Ltd.
