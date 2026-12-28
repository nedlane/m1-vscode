import * as fs from "fs";
import * as path from "path";
import { isDeepStrictEqual } from "util";
import * as vscode from "vscode";
import {
  CloseAction,
  DocumentSelector,
  ErrorAction,
  FileChangeType,
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  State,
  Trace,
  TransportKind,
} from "vscode-languageclient/node";

import { pushSettingsToClients } from "./settings-sync";
import {
  PROJECT_GLOB,
  PROJECT_MARKER,
  SCRIPT_GLOB,
  projectFileIn,
  resolveBin,
  walkUpToProject,
} from "./utils";

const SERVER_BIN = process.platform === "win32" ? "m1-lsp.exe" : "m1-lsp";

/** One running language server, scoped to a single project root. */
export interface ManagedClient {
  client: LanguageClient;
  output: vscode.OutputChannel;
  /** The project root this client is rooted at, or undefined in project-less mode. */
  root: string | undefined;
  /** Whether this server can include project-specific simulated values. */
  evaluating: boolean;
  /**
   * The document selector this client was started with. Retained so tests (and
   * diagnostics) can verify a *scoped* client really is anchored to its root —
   * a bare-glob selector silently over-claims every `.m1scr` in the workspace.
   */
  documentSelector: DocumentSelector;
  /**
   * The file-system watchers handed to the client via `synchronize.fileEvents`.
   * vscode-languageclient hooks listeners onto these (registerRaw) but never
   * disposes the watchers themselves, so we own them and dispose them when this
   * client is torn down — otherwise every restart/re-sync leaks them.
   */
  watchers: vscode.Disposable[];
}

/**
 * Build the document selector for a client.
 *
 * A *scoped* client (multi-root, #20) must claim only the `.m1scr` files under
 * its own `rootUri`. That requires an **anchored relative pattern** — the LSP
 * `{ baseUri, pattern }` form — NOT a bare `**​/*.m1scr` glob string. A
 * plain-string pattern is matched against the document's *absolute* path with
 * no workspace-folder anchoring, so every per-root server would claim every
 * `.m1scr` in the workspace — duplicate diagnostics/hover/completion and
 * ambiguous go-to-definition/rename. vscode-languageclient turns the
 * `{ baseUri, pattern }` filter back into a real `vscode.RelativePattern`
 * (anchored to `baseUri`) when it registers the providers.
 *
 * Without a project, the standalone client can serve every script. Alongside
 * project servers, its selector covers just the open standalone folders.
 */
export function buildDocumentSelector(
  rootUri: vscode.Uri | undefined,
  scoped: boolean,
): DocumentSelector {
  if (scoped && rootUri) {
    return [
      {
        scheme: "file",
        language: "m1scr",
        // The LSP relative-pattern form: an anchored { baseUri, pattern }, not
        // a bare glob string — see the doc comment above.
        pattern: { baseUri: rootUri.toString(), pattern: `**/${SCRIPT_GLOB}` },
      },
    ];
  }
  return [
    { scheme: "file", language: "m1scr" },
    { scheme: "untitled", language: "m1scr" },
  ];
}

// Each project root gets its own client + server, keyed by the root's fsPath.
// Standalone scripts and untitled buffers need local syntax, hover and
// formatting without inheriting any neighbouring project model.
const STANDALONE = " standalone";

/** Every running language server, keyed by project-root fsPath (or STANDALONE). */
export const clients = new Map<string, ManagedClient>();

// Keys of clients being stopped intentionally (restart/deactivate/re-sync), so
// the crash handler does not mistake a deliberate shutdown for an unexpected exit.
const suppressCrash = new Set<string>();

type ClientSettings = Record<string, unknown> & { eval?: { enabled: boolean } };
type SettingsFactory = (
  folder?: vscode.Uri,
  numericTicks?: boolean,
) => ClientSettings;

let output: vscode.LogOutputChannel;
let currentServerPath: string | undefined;
let buildSettings: SettingsFactory;
// Called whenever the set of live clients changes (start / stop / crash) so the
// status bar can re-render. Kept as a callback (not a direct import of
// status-bar) so lsp-client stays free of a circular import; extension.ts wires
// `refreshStatusBar` in via initLspClient.
let notifyClientsChanged: () => void = () => {};

/**
 * Wire the lifecycle module to the extension's shared output channel, the
 * `buildSettings` helper and the status-bar refresh (all kept in extension.ts
 * to avoid a circular import). Must be called once from `activate` before any
 * client is started.
 */
export function initLspClient(
  sharedOutput: vscode.LogOutputChannel,
  settingsFactory: SettingsFactory,
  onClientsChanged: () => void = () => {},
): void {
  output = sharedOutput;
  buildSettings = settingsFactory;
  notifyClientsChanged = onClientsChanged;
}

/** Older servers reject the entire eval block if given a numeric tick. */
export function supportsNumericTicks(client: LanguageClient): boolean {
  return (
    client.initializeResult?.capabilities.experimental?.m1EvalTick === true
  );
}

/** Use the nearest marker even if that project has no running server. */
export function projectRootForFile(uri: vscode.Uri): string | undefined {
  return uri.scheme === "file"
    ? walkUpToProject(path.dirname(uri.fsPath))
    : undefined;
}

/** Always send the full settings snapshot for just this project. */
export function syncClientSettings(
  managed: ManagedClient,
  initialSettings?: ClientSettings,
): void {
  const folder = managed.root ? vscode.Uri.file(managed.root) : undefined;
  const settings = buildSettings(folder, supportsNumericTicks(managed.client));
  if (initialSettings && isDeepStrictEqual(initialSettings, settings)) return;
  managed.evaluating = settings.eval?.enabled === true;
  pushSettingsToClients([managed], settings);
}

/**
 * Apply the user's `m1.trace.server` level to a running client. The client id is
 * "m1-lsp", so vscode-languageclient would look for `m1-lsp.trace.server` on its
 * own; we keep the documented `m1.trace.server` namespace working by bridging it
 * here. Safe to call before the client is running — setTrace then throws and we
 * swallow it; it is re-applied after a successful start and on config change.
 */
export async function applyTrace(client: LanguageClient): Promise<void> {
  const level = vscode.workspace
    .getConfiguration("m1")
    .get<string>("trace.server", "off");
  try {
    await client.setTrace(Trace.fromString(level));
  } catch {
    // Client not running yet (or shutting down); re-applied on next start/change.
  }
}

/** Re-apply `m1.trace.server` to every running client (config-change handler). */
export function applyTraceToAll(): void {
  for (const { client } of clients.values()) {
    void applyTrace(client);
  }
}

/**
 * Resolve the m1-lsp server binary in priority order:
 *   1. `m1.server.path` setting (supports ~ and ${workspaceFolder}).
 *   2. A binary bundled under the extension's `server/` directory.
 *   3. `m1-lsp` discovered on the system PATH.
 */
export function resolveServerPath(
  context: vscode.ExtensionContext,
): string | undefined {
  return resolveBin(context, "server.path", SERVER_BIN, (line) =>
    output.appendLine(line),
  );
}

/**
 * Discover every distinct M1 project root in the workspace: walk up from each
 * workspace folder (matching m1-lsp's ancestor-only discovery), plus any
 * `Project.m1prj` nested below an opened folder. Sorted + deduplicated.
 */
export async function discoverProjectRoots(): Promise<string[]> {
  const roots = new Set<string>();
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const root = walkUpToProject(folder.uri.fsPath);
    if (root) {
      roots.add(root);
    }
  }
  const nested = await vscode.workspace.findFiles(
    PROJECT_GLOB,
    "**/node_modules/**",
  );
  for (const f of nested) {
    const dir = path.dirname(f.fsPath);
    if (projectFileIn(dir)) roots.add(dir);
  }
  return [...roots].sort();
}

/** Reconcile one anchored client per project and a standalone client only
 * when unowned documents need it. Serialize marker and document events. */
let reconciling = Promise.resolve();
let workspaceRoots: string[] | undefined;

export function syncClients(
  context: vscode.ExtensionContext,
  source: "workspace" | "documents" = "workspace",
): Promise<void> {
  const current = reconciling.then(() => reconcileClients(context, source));
  reconciling = current.catch(() => {});
  return current;
}

async function reconcileClients(
  context: vscode.ExtensionContext,
  source: "workspace" | "documents",
): Promise<void> {
  // Opening a script can introduce a project outside all workspace folders.
  // Keep that client only while it has open files. Folder and marker events
  // refresh workspace discovery so tab changes need no full workspace scan.
  if (source === "workspace" || !workspaceRoots)
    workspaceRoots = await discoverProjectRoots();
  const projects = new Set(workspaceRoots);
  const standalone = [];
  for (const doc of vscode.workspace.textDocuments ?? []) {
    if (doc.languageId !== "m1scr") continue;
    if (doc.uri.scheme !== "file" && doc.uri.scheme !== "untitled") continue;
    const root = projectRootForFile(doc.uri);
    if (root) projects.add(root);
    else standalone.push(doc);
  }
  const roots = [...projects].sort();
  const folders = [
    ...new Set(
      standalone
        .filter((doc) => doc.uri.scheme === "file")
        .map((doc) => path.dirname(doc.uri.fsPath)),
    ),
  ].sort();
  const desired = new Set(roots);
  if (!roots.length || standalone.length) desired.add(STANDALONE);
  const changed = [
    ...roots.filter((root) => !clients.has(root)),
    ...[...clients.keys()].filter(
      (key) => key !== STANDALONE && !desired.has(key),
    ),
  ];
  // Nonrecursive patterns let a loose script sit next to a project without
  // competing with that project's formatting or rename provider.
  const selector: DocumentSelector = roots.length
    ? [
        { scheme: "untitled", language: "m1scr" },
        ...folders.map((folder) => ({
          scheme: "file",
          language: "m1scr",
          pattern: {
            baseUri: vscode.Uri.file(folder).toString(),
            pattern: SCRIPT_GLOB,
          },
        })),
      ]
    : buildDocumentSelector(undefined, false);
  for (const [key, managed] of [...clients]) {
    // A new or removed child marker transfers already-open documents.
    const reattach =
      key === STANDALONE
        ? !isDeepStrictEqual(managed.documentSelector, selector)
        : changed.some((dir) => dir.startsWith(key + path.sep));
    if (!desired.has(key) || reattach) await stopClientFor(key);
  }
  for (const root of roots) {
    if (!clients.has(root)) {
      const uri = vscode.Uri.file(root);
      await startClient(
        context,
        root,
        buildDocumentSelector(uri, true),
        uri,
        roots.length > 1,
      );
    }
  }
  if (desired.has(STANDALONE) && !clients.has(STANDALONE)) {
    // vscode-languageclient otherwise defaults to the first workspace
    // folder, which may be an unrelated M1 project.
    const anchor = folders.length
      ? vscode.Uri.file(folders[0])
      : roots.length
        ? vscode.Uri.parse("untitled:")
        : undefined;
    await startClient(context, undefined, selector, anchor, roots.length > 0);
  }
}

async function startClient(
  context: vscode.ExtensionContext,
  root: string | undefined,
  documentSelector: DocumentSelector,
  anchor: vscode.Uri | undefined,
  scoped: boolean,
): Promise<void> {
  const serverPath = resolveServerPath(context);
  if (!serverPath) {
    const choice = await vscode.window.showErrorMessage(
      "m1-lsp server binary not found. Set 'm1.server.path', bundle it under the extension's server/ directory, or put 'm1-lsp' on your PATH.",
      "Open Settings",
    );
    if (choice === "Open Settings") {
      void vscode.commands.executeCommand(
        "workbench.action.openSettings",
        "m1.server.path",
      );
    }
    return;
  }
  currentServerPath = serverPath;

  const key = root ?? STANDALONE;
  const name = root ? path.basename(root) || "m1" : "standalone";
  // Scoped clients log to their own channel so output is attributable per project.
  const chan = scoped
    ? vscode.window.createOutputChannel(`M1 LSP — ${name}`, { log: true })
    : output;
  context.subscriptions.push(chan);
  chan.appendLine(`Starting m1-lsp: ${serverPath}`);
  chan.appendLine(
    root
      ? `Project root: ${root}`
      : `No ${PROJECT_MARKER} found; running without project context (go-to-definition will be limited).`,
  );

  const serverOptions: ServerOptions = {
    run: { command: serverPath, transport: TransportKind.stdio },
    debug: { command: serverPath, transport: TransportKind.stdio },
  };

  const rootUri = root ? vscode.Uri.file(root) : undefined;

  // Watch the script sources plus every file the server's project model is
  // built from, so it is told (via workspace/didChangeWatchedFiles) when any
  // of them change: .m1prj (the project), parameters.m1cfg (parameter value
  // types), .m1dbc (CAN signal metadata) and m1-tools.toml (workspace
  // config). Without .m1cfg/.m1dbc here, edits to those files left hover/
  // completion/diagnostics stale until a server restart (#104). The non-source
  // events drive a lightweight reload (see reloadProjectClients), not a
  // restart.
  const watchGlobs = [
    `**/${SCRIPT_GLOB}`,
    "**/*.[Mm]1[Pp][Rr][Jj]",
    "**/*.[Mm]1[Cc][Ff][Gg]",
    "**/*.[Mm]1[Dd][Bb][Cc]",
    "**/m1-tools.toml",
  ];
  const fileEvents = watchGlobs.map((glob) =>
    vscode.workspace.createFileSystemWatcher(
      rootUri ? new vscode.RelativePattern(rootUri, glob) : glob,
    ),
  );

  // Until initialize returns, only use settings understood by older servers.
  const initialSettings = buildSettings(rootUri);
  // A relative pattern also matches nested projects. Check the nearest
  // marker before synchronising buffers or serving a document request,
  // including with bundled servers that predate nested project support.
  const owns = (uri: vscode.Uri) =>
    uri.scheme === "untitled"
      ? root === undefined
      : projectRootForFile(uri) === root;
  const clientOptions: LanguageClientOptions = {
    documentSelector,
    outputChannel: chan,
    middleware: {
      didOpen: async (doc, next) => {
        if (owns(doc.uri)) await next(doc);
      },
      didChange: async (event, next) => {
        if (owns(event.document.uri)) await next(event);
      },
      didSave: async (doc, next) => {
        if (owns(doc.uri)) await next(doc);
      },
      handleDiagnostics: (uri, diagnostics, next) =>
        next(uri, owns(uri) ? diagnostics : []),
      provideDiagnostics: (doc, previous, token, next) =>
        owns("uri" in doc ? doc.uri : doc)
          ? next(doc, previous, token)
          : undefined,
      provideHover: (doc, position, token, next) =>
        owns(doc.uri) ? next(doc, position, token) : undefined,
      provideInlayHints: (doc, range, token, next) =>
        owns(doc.uri) ? next(doc, range, token) : undefined,
      provideDefinition: (doc, position, token, next) =>
        owns(doc.uri) ? next(doc, position, token) : undefined,
      provideReferences: (doc, position, context, token, next) =>
        owns(doc.uri) ? next(doc, position, context, token) : undefined,
      provideCompletionItem: (doc, position, context, token, next) =>
        owns(doc.uri) ? next(doc, position, context, token) : undefined,
      prepareRename: (doc, position, token, next) =>
        owns(doc.uri) ? next(doc, position, token) : undefined,
      provideRenameEdits: (doc, position, name, token, next) =>
        owns(doc.uri) ? next(doc, position, name, token) : undefined,
      provideCodeActions: (doc, range, context, token, next) =>
        owns(doc.uri) ? next(doc, range, context, token) : undefined,
      provideCodeLenses: (doc, token, next) =>
        owns(doc.uri) ? next(doc, token) : undefined,
      workspace: {
        didChangeWatchedFile: async (event, next) => {
          const uri = vscode.Uri.parse(event.uri);
          // Marker creation and removal also change the parent project's
          // script set. An ordinary edit belongs to the nearest root.
          const marker = /^project\.m1prj$/i.test(path.basename(uri.fsPath));
          const inTree = root && uri.fsPath.startsWith(root + path.sep);
          const changedBoundary =
            marker && inTree && event.type !== FileChangeType.Changed;
          const name = path.basename(uri.fsPath);
          const config = [
            "m1-tools.toml",
            ".m1lint.toml",
            ".m1fmt.toml",
            "parameters.m1cfg",
          ].includes(name);
          const ancestorConfig =
            config && root?.startsWith(path.dirname(uri.fsPath) + path.sep);
          if (owns(uri) || changedBoundary || ancestorConfig) await next(event);
        },
      },
    },
    // The stopped-state handler owns crash recovery and its notification.
    errorHandler: {
      error: (_error, _message, count) => ({
        action:
          count && count <= 3 ? ErrorAction.Continue : ErrorAction.Shutdown,
      }),
      closed: () => ({ action: CloseAction.DoNotRestart, handled: true }),
    },
    // Pin the server's root to the project dir. vscode-languageclient derives
    // both rootUri and workspaceFolders from clientOptions.workspaceFolder when set.
    workspaceFolder: anchor ? { uri: anchor, name, index: 0 } : undefined,
    synchronize: {
      fileEvents,
    },
    // Each root gets its own editor settings. The server applies m1-tools.toml
    // overrides to lint, format and diagnostics. Eval stays local to the editor.
    initializationOptions: { settings: initialSettings },
  };

  const client = new LanguageClient(
    "m1-lsp",
    `M1 Language Server${scoped ? ` (${name})` : ""}`,
    serverOptions,
    clientOptions,
  );
  const managed: ManagedClient = {
    client,
    output: chan,
    root,
    evaluating: initialSettings.eval?.enabled === true,
    documentSelector,
    watchers: fileEvents,
  };
  clients.set(key, managed);

  // Detect an unexpected server exit (a crash) and offer to restart just this one.
  client.onDidChangeState((event) => {
    // A start (or restart-after-crash) reaching Running changes what the status
    // bar should show; refresh it.
    if (event.newState === State.Running) {
      notifyClientsChanged();
      return;
    }
    if (event.newState !== State.Stopped || suppressCrash.has(key)) {
      return;
    }
    // Unexpected exit: drop the dead client from the map so the status bar and
    // diagnostics stop counting a server that isn't running. (A deliberate stop
    // is suppressed above and cleaned up by stopClientFor.) Dispose the watchers
    // to avoid leaking one per watch glob; keep the output channel alive so
    // "Show Output" still shows the crash — it is disposed on deactivate via
    // context.subscriptions.
    const dead = clients.get(key);
    if (dead && dead.client === client) {
      clients.delete(key);
      for (const w of dead.watchers) {
        w.dispose();
      }
    }
    notifyClientsChanged();
    chan.appendLine("m1-lsp stopped unexpectedly.");
    void vscode.window
      .showErrorMessage(
        `M1 language server${scoped ? ` for ${name}` : ""} stopped unexpectedly.`,
        "Restart",
        "Show Output",
      )
      .then((choice) => {
        if (choice === "Restart") {
          void syncClients(context);
        } else if (choice === "Show Output") {
          chan.show();
        }
      });
  });

  try {
    suppressCrash.delete(key);
    await client.start();
    syncClientSettings(managed, initialSettings);
    chan.appendLine("m1-lsp started.");
    void applyTrace(client);
    notifyClientsChanged();
  } catch (err) {
    chan.appendLine(`Failed to start m1-lsp: ${String(err)}`);
    void vscode.window.showErrorMessage(
      `Failed to start m1-lsp: ${String(err)}`,
    );
    clients.delete(key);
    for (const w of fileEvents) {
      w.dispose();
    }
    if (chan !== output) {
      chan.dispose();
    }
    notifyClientsChanged();
  }
}

/** Stop and forget the client under `key` (a no-op if none). */
async function stopClientFor(key: string): Promise<void> {
  const managed = clients.get(key);
  if (!managed) {
    return;
  }
  suppressCrash.add(key);
  clients.delete(key);
  await managed.client.stop().catch(() => undefined);
  // vscode-languageclient disposes the listeners it hooked onto these watchers
  // but not the watchers themselves; dispose them here so we don't leak one per
  // watch glob on every restart / multi-root re-sync.
  for (const w of managed.watchers) {
    w.dispose();
  }
  if (managed.output !== output) {
    managed.output.dispose();
  }
  suppressCrash.delete(key);
  notifyClientsChanged();
}

/** Stop every running client. */
export async function stopAllClients(): Promise<void> {
  for (const key of [...clients.keys()]) {
    await stopClientFor(key);
  }
}

/** Build the diagnostic-info text (versions, paths, per-client capabilities). */
export function describeClients(context: vscode.ExtensionContext): string {
  const pkg = context.extension.packageJSON as {
    version?: string;
    m1?: { serverVersion?: string };
  };
  const stateName = (s: State | undefined): string =>
    s === State.Running
      ? "Running"
      : s === State.Starting
        ? "Starting"
        : s === State.Stopped
          ? "Stopped"
          : "Not started";

  const managed = [...clients.values()];
  // The truth about what is actually running comes from the initialize
  // result, not the bundled pin: with a custom m1.serverPath (or a stale
  // bundle) the two diverge, and showing only the pin lies to the user (#97).
  const running = managed
    .map(
      (m) =>
        (m.client.initializeResult?.serverInfo as { version?: string })
          ?.version,
    )
    .find((v) => v !== undefined);
  const pinned = pkg.m1?.serverVersion;
  // The server reports CARGO_PKG_VERSION ("0.36.0"); the pin carries a tag
  // prefix ("v0.36.0") — normalise before comparing.
  const mismatch =
    running !== undefined &&
    pinned !== undefined &&
    running.replace(/^v/, "") !== pinned.replace(/^v/, "");
  const lines = [
    "M1 Language Extension — Diagnostic Info",
    "========================================",
    `Extension version:  ${pkg.version ?? "(unknown)"}`,
    `Server version:     ${running ?? "(server not started)"}`,
    `Bundled pin:        ${pinned ?? "(unknown)"}${
      mismatch
        ? "  ⚠ running server differs from the pin (custom serverPath or stale bundle — restart the server after updates)"
        : ""
    }`,
    `Server path:        ${currentServerPath ?? "(not resolved)"}`,
    `Active servers:     ${managed.length}`,
    "",
  ];

  if (managed.length === 0) {
    lines.push("(no language server running)");
  }
  for (const { client, root } of managed) {
    const caps = client.initializeResult?.capabilities as
      Record<string, unknown> | undefined;
    const cap = (key: string): string =>
      caps ? (caps[key] ? "true" : "false") : "(server not started)";
    const projectFile = root ? projectFileIn(root) : undefined;
    lines.push(
      `Project root:       ${root ?? "(none — project-less mode)"}`,
      `  status:                     ${stateName(client.state)}`,
      `  project file:               ${
        projectFile && fs.existsSync(projectFile) ? projectFile : "(none)"
      }`,
      `  hoverProvider:              ${cap("hoverProvider")}`,
      `  completionProvider:         ${cap("completionProvider")}`,
      `  definitionProvider:         ${cap("definitionProvider")}`,
      `  referencesProvider:         ${cap("referencesProvider")}`,
      `  renameProvider:             ${cap("renameProvider")}`,
      `  documentSymbolProvider:     ${cap("documentSymbolProvider")}`,
      `  inlayHintProvider:          ${cap("inlayHintProvider")}`,
      `  semanticTokensProvider:     ${cap("semanticTokensProvider")}`,
      `  callHierarchyProvider:      ${cap("callHierarchyProvider")}`,
      `  codeLensProvider:           ${cap("codeLensProvider")}`,
      `  documentFormattingProvider: ${cap("documentFormattingProvider")}`,
      "",
    );
  }

  return lines.join("\n") + "\n";
}
