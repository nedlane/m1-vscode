import * as fs from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";

import { clients, projectRootForFile } from "./lsp-client";
import { chooseSource, pickProject, Project } from "./simulation";
import { Failure, readFailure, TraceState, TraceView } from "./trace-data";
import { panelHtml } from "./trace-panel";
import { projectFileIn } from "./utils";

const panels = new Map<string, vscode.WebviewPanel>();
const file = (p: string) => vscode.Uri.file(p).toString();
const method = "m1/debugTrace";

function warn(error: unknown) {
  void vscode.window.showErrorMessage(
    "M1 trace replay failed. " +
      (error instanceof Error ? error.message : String(error)),
  );
}

async function input(root: string, uri?: vscode.Uri) {
  const source = await chooseSource(root, uri);
  return source && file("scenario" in source ? source.scenario : source.log);
}

async function failureRun(uri?: vscode.Uri) {
  const artifact =
    uri ??
    (
      await vscode.window.showOpenDialog({
        title: "Open m1-failure.json",
        canSelectMany: false,
        filters: { "M1 CI failure": ["json"] },
      })
    )?.[0];
  if (!artifact) return;
  const folders = vscode.workspace.workspaceFolders ?? [];
  const folder =
    vscode.workspace.getWorkspaceFolder(artifact) ??
    (folders.length === 1
      ? folders[0]
      : await vscode.window.showWorkspaceFolderPick({
          placeHolder: "Select the checkout used by CI",
        }));
  if (!folder) return;
  const failure = await readFailure(artifact.fsPath, folder.uri.fsPath);
  for (const managed of clients.values()) {
    if (
      managed.root &&
      (await fs.realpath(managed.root).catch(() => undefined)) ===
        path.dirname(failure.project)
    ) {
      return { project: managed as Project, failure };
    }
  }
  throw new Error(
    "Open the checkout containing the recorded project and restart m1-lsp.",
  );
}

function ownsScript(root: string, uri: vscode.Uri) {
  return (
    uri.scheme === "file" &&
    /\.m1scr$/i.test(uri.fsPath) &&
    projectRootForFile(uri) === root
  );
}

async function sourceRevision(uri: vscode.Uri) {
  const stat = await fs
    .lstat(uri.fsPath, { bigint: true })
    .catch(() => undefined);
  if (!stat?.isFile()) return undefined;
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

// A trace can contain many calculations from one script. Stamp each owned
// source once per response, without opening documents just to render the panel.
async function sourceRevisions(root: string, view: TraceView) {
  const locations = new Set(
    view.events.flatMap(({ location }) => (location ? [location.uri] : [])),
  );
  const revisions = new Map<string, string>();
  await Promise.all(
    [...locations].map(async (location) => {
      const uri = vscode.Uri.parse(location);
      if (!ownsScript(root, uri)) return;
      const revision = await sourceRevision(uri);
      if (revision) revisions.set(location, revision);
    }),
  );
  return revisions;
}

async function openTrace(project: Project, source: string, failure?: Failure) {
  if (
    project.client.initializeResult?.capabilities.experimental
      ?.m1TraceDebugger !== true
  ) {
    throw new Error(
      "Set m1.server.path to m1-lsp with m1TraceDebugger and restart the server. Start Simulation still offers hover and inlay values.",
    );
  }
  const descriptor = projectFileIn(project.root);
  if (!descriptor)
    throw new Error("Open a saved M1 project and restart the server.");
  if (
    failure &&
    (await fs.realpath(descriptor).catch(() => undefined)) !== failure.project
  )
    throw new Error("Open the project recorded by CI and restart the server.");
  let state: TraceState = {
    project: file(descriptor),
    run: {
      input: source,
      config: failure?.config && file(failure.config),
      skipProjectConfig: failure && !failure.config ? true : undefined,
    },
    tick: failure?.tick ?? 0,
    watches: failure?.channel ? [failure.channel] : [],
    conditions: [],
  };
  const request = async (candidate: TraceState, advance?: string) => {
    const { conditions, ...params } = candidate;
    const sources = vscode.debug.breakpoints.flatMap((bp) =>
      bp instanceof vscode.SourceBreakpoint &&
      bp.enabled &&
      !bp.logMessage &&
      !bp.hitCondition &&
      projectRootForFile(bp.location.uri) === project.root &&
      /\.m1scr$/i.test(bp.location.uri.fsPath)
        ? [
            {
              uri: bp.location.uri.toString(),
              line: bp.location.range.start.line,
              condition: bp.condition || undefined,
            },
          ]
        : [],
    );
    if (![...clients.values()].includes(project))
      throw new Error("The server restarted. Reopen the trace.");
    const result = await project.client.sendRequest<TraceView>(method, {
      ...params,
      advance,
      breakpoints: [
        ...sources,
        ...conditions.map((condition) => ({ condition })),
      ],
    });
    return {
      view: result,
      revisions: await sourceRevisions(project.root, result),
    };
  };
  let { view, revisions } = await request(state);
  const previous = panels.get(project.root);
  const panel = vscode.window.createWebviewPanel(
    "m1Trace",
    "M1 · " + path.basename(project.root),
    vscode.ViewColumn.Beside,
    { enableScripts: true, localResourceRoots: [] },
  );
  panels.set(project.root, panel);
  previous?.dispose();
  let disposed = false;
  let busy = false;
  const render = () => {
    panel.webview.html = panelHtml(state, view, failure);
  };
  render();

  async function update(patch: Partial<TraceState>, advance?: string) {
    const candidate = { ...state, inspect: undefined, ...patch };
    const result = await request(candidate, advance);
    if (disposed) return;
    state = { ...candidate, tick: result.view.tick };
    ({ view, revisions } = result);
    render();
  }
  async function handle(action: string, index: number) {
    switch (action) {
      case "previous":
        return update({ tick: Math.max(0, view.tick - 1) });
      case "next":
        return update({ tick: Math.min(view.tick + 1, view.ticks - 1) });
      case "jump": {
        const answer = await vscode.window.showInputBox({
          title: "Go to simulation tick",
          value: String(view.tick),
          validateInput: (text) =>
            /^\d+$/.test(text) && Number(text) < view.ticks
              ? undefined
              : `Enter a tick from 0 to ${view.ticks - 1}.`,
        });
        if (answer !== undefined) await update({ tick: Number(answer) });
        break;
      }
      case "continue":
        return update({}, "next");
      case "back":
        return update({}, "previous");
      case "failure":
        if (failure) await update({ tick: failure.tick });
        break;
      case "refresh":
        await project.client.sendRequest(method, {
          project: state.project,
          close: true,
        });
        return update({});
      case "watch": {
        const selected = await vscode.window.showQuickPick(
          view.channels.map((name) => ({
            label: name,
            picked: state.watches.includes(name),
          })),
          {
            title: "Watch channels",
            canPickMany: true,
          },
        );
        if (selected)
          await update({ watches: selected.map((item) => item.label) });
        break;
      }
      case "condition": {
        const condition = await vscode.window.showInputBox({
          title: "Break when a channel comparison is true",
          placeHolder: "Root.Fan.Temperature >= 95",
        });
        if (condition)
          await update(
            { conditions: [...state.conditions, condition] },
            "next",
          );
        break;
      }
      case "clear":
        return update({ conditions: [] });
      case "compare": {
        const other = await input(project.root);
        if (other)
          await update({
            baseline: {
              input: other,
              config: state.run.config,
              skipProjectConfig: state.run.skipProjectConfig,
            },
          });
        break;
      }
      case "uncompare":
        return update({ baseline: undefined });
      case "inject": {
        const name = await vscode.window.showQuickPick(
          [...new Set([...view.inputs, ...view.channels])],
          { title: "Override an input for this simulation" },
        );
        if (!name) return;
        const text = await vscode.window.showInputBox({
          title: "Temporary input for " + name,
          prompt: "Enter a number, true, false, or a scenario series",
          placeHolder: '{"series":[[0,20],[0.1,100]]}',
        });
        if (!text) return;
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          throw new Error("Use JSON for the override value.");
        }
        const run = {
          ...state.run,
          overrides: { ...state.run.overrides, [name]: value },
        };
        return update({
          run,
          baseline: state.baseline ?? state.run,
          watches: [...new Set([...state.watches, name])],
        });
      }
      case "restore":
        return update({ run: { ...state.run, overrides: undefined } });
      case "all":
        return update({});
      case "difference": {
        const difference = view.differences[index];
        if (difference)
          await update({
            tick: difference.tick,
            watches: [...new Set([...state.watches, difference.name])],
          });
        break;
      }
      case "inspect": {
        const event = view.events[index];
        if (event) await update({ tick: event.tick, inspect: event.id });
        break;
      }
      case "source": {
        const loc = view.events[index]?.location;
        if (!loc) return;
        const uri = vscode.Uri.parse(loc.uri);
        if (!ownsScript(project.root, uri)) return;
        const saved = revisions.get(loc.uri);
        const stale = new Error(
          "Save the script and reload the trace before opening this calculation.",
        );
        if (!saved || (await sourceRevision(uri)) !== saved) throw stale;
        const doc = await Promise.resolve(
          vscode.workspace.openTextDocument(uri),
        ).catch(() => undefined);
        // Opening a document can yield to a save or a project change.
        if (
          !doc ||
          (await sourceRevision(uri)) !== saved ||
          doc.isClosed ||
          doc.isDirty ||
          !ownsScript(project.root, uri)
        )
          throw stale;
        const { start, end } = loc.range;
        await vscode.window.showTextDocument(doc, {
          viewColumn: vscode.ViewColumn.One,
          selection: new vscode.Range(
            start.line,
            start.character,
            end.line,
            end.character,
          ),
        });
        break;
      }
    }
  }
  panel.webview.onDidReceiveMessage(async (message) => {
    if (
      busy ||
      disposed ||
      typeof message?.action !== "string" ||
      !Number.isSafeInteger(message.index)
    )
      return;
    busy = true;
    try {
      await handle(message.action, message.index);
    } catch (error) {
      warn(error);
    } finally {
      busy = false;
    }
  });
  panel.onDidDispose(() => {
    disposed = true;
    if (panels.get(project.root) === panel) {
      panels.delete(project.root);
      if ([...clients.values()].includes(project)) {
        void project.client
          .sendRequest(method, { project: state.project, close: true })
          .catch(() => {});
      }
    }
  });
}

export function registerDebugger(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    {
      dispose: () => {
        for (const panel of panels.values()) panel.dispose();
      },
    },
    vscode.commands.registerCommand(
      "m1.debugSimulation",
      async (uri?: vscode.Uri) => {
        try {
          const project = await pickProject();
          if (!project) return;
          const source = await input(
            project.root,
            uri && !/\.m1scr$/i.test(uri.fsPath) ? uri : undefined,
          );
          if (source) await openTrace(project, source);
        } catch (error) {
          warn(error);
        }
      },
    ),
    vscode.commands.registerCommand(
      "m1.openSimulationFailure",
      async (uri?: vscode.Uri) => {
        try {
          const selected = await failureRun(uri);
          if (selected)
            await openTrace(
              selected.project,
              file(selected.failure.scenario),
              selected.failure,
            );
        } catch (error) {
          warn(error);
        }
      },
    ),
  );
}
