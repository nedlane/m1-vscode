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
- **Multi-root workspaces** — one server per M1 project root. Nested project
  files belong to the nearest discovered `Project.m1prj`. Periodic rescans
  recover project-marker changes missed by filesystem watchers.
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
checksums are available. That PR needs review and approval. Merging it tags
a new extension version and publishes the platform VSIXes to GitHub
Releases. Until it is merged, the extension keeps its existing tool pins.

With multiple projects, a custom server must inherit the client's document
selector. Explicit server selectors are rejected because they can overlap
another project's providers.

The platform VSIXes also bundle `m1-lint` and `m1-fmt`, which back the
`m1: lint` / `m1: fmt check` tasks; each resolves the same way (`m1.lint.path`
/ `m1.fmt.path` setting, then the bundled binary, then `PATH`).

### Intel macOS and other uncovered platforms

GitHub no longer reliably provides Intel-Mac CI runners, so there is no
Intel-Mac VSIX or prebuilt server. Install the server-less
`m1-vscode-universal.vsix` from Releases, build `m1-lsp` yourself
(`cargo build --release` in its repo), and set `m1.server.path` to the
binary. All features then work identically to the bundled builds.

## Settings

| Setting                          | Default    | Description                                                                                 |
| -------------------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `m1.server.path`                 | `""`       | Absolute path to the `m1-lsp` binary.                                                       |
| `m1.project.path`                | `""`       | Absolute path to the `m1-project` binary (else bundled/PATH).                               |
| `m1.lint.path`                   | `""`       | Absolute path to the `m1-lint` binary for the `m1: lint` task (else bundled/PATH).          |
| `m1.fmt.path`                    | `""`       | Absolute path to the `m1-fmt` binary for the `m1: fmt check` task (else bundled/PATH).      |
| `m1.trace.server`                | `"off"`    | Trace LSP traffic (`off`/`messages`/`verbose`).                                             |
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

These VS Code settings are the convenient default. For **project-level**
config shared with teammates (and with the Neovim plugins), commit an
`m1-tools.toml` to the workspace — it configures the same options and
overrides the VS Code settings (see the
[m1-tools configuration docs](https://github.com/C-Nucifora/m1-tools#configuration)).
Generate one via **M1: Generate m1-tools.toml**.

## Commands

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
