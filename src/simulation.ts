import * as path from "path";
import * as vscode from "vscode";

import {
  clients,
  ManagedClient,
  projectRootForFile,
  supportsNumericTicks,
  syncClientSettings,
} from "./lsp-client";

type Tick = "first" | "last" | number;
export type Project = ManagedClient & { root: string };
interface SimulationState {
  enabled: boolean;
  scenario?: string;
  log?: string;
  tick: Tick | undefined;
  inlay_values: boolean;
}

interface Overrides {
  enabled?: boolean;
  source?: { scenario: string } | { log: string };
  tick?: Tick;
  inlay_values?: boolean;
}

// A folder can contain several M1 projects. Stepping must never write shared
// workspace settings or affect another project in the same folder.
const sessions = new Map<string, Overrides>();
const numericHelp =
  "This server supports first and last only. Set m1.server.path to an m1-lsp build with m1EvalTick and run M1: Restart Language Server.";
const invalidTick = "Enter a whole number from 0 to 9,007,199,254,740,991.";

export function updateSimulationOverrides(
  e: vscode.ConfigurationChangeEvent,
): void {
  for (const [root, overrides] of sessions) {
    const folder = vscode.Uri.file(root);
    const changed = (key: string) =>
      e.affectsConfiguration(`m1.eval.${key}`, folder);
    if (changed("enabled")) delete overrides.enabled;
    if (changed("scenario") || changed("log")) delete overrides.source;
    if (changed("tick")) delete overrides.tick;
    if (changed("inlay_values")) delete overrides.inlay_values;
  }
}

function isIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readSimulation(root: string): SimulationState {
  const cfg = vscode.workspace.getConfiguration(
    "m1.eval",
    vscode.Uri.file(root),
  );
  const session = sessions.get(root);
  const file = (key: string) => {
    const value = cfg.get(key);
    return typeof value === "string" && value.trim() ? value : undefined;
  };
  const tick = session?.tick ?? cfg.get<unknown>("tick", "last");
  return {
    enabled: session?.enabled ?? cfg.get("enabled") === true,
    ...(session?.source ?? { scenario: file("scenario"), log: file("log") }),
    tick:
      tick === "first" || tick === "last" || isIndex(tick) ? tick : undefined,
    inlay_values: session?.inlay_values ?? cfg.get("inlay_values") === true,
  };
}

function tickIssue(tick: Tick | undefined, numericTicks: boolean) {
  if (tick === undefined) {
    return "Use first, last or a zero-based integer for m1.eval.tick.";
  }
  if (typeof tick === "number" && !numericTicks) return numericHelp;
  return undefined;
}

/** Defer numeric settings until initialize confirms the server understands them.
 * A different sample would be misleading, so leave evaluation off in the meantime. */
export function simulationSettings(
  folder: vscode.Uri | undefined,
  numericTicks: boolean,
) {
  if (!folder) return undefined;
  const state = readSimulation(folder.fsPath);
  if (!state.enabled) {
    return sessions.has(folder.fsPath) ? { enabled: false } : undefined;
  }
  return tickIssue(state.tick, numericTicks) ? { enabled: false } : state;
}

function projects(): Project[] {
  return [...clients.values()].filter((c): c is Project => !!c.root);
}

function scriptOrigin(arg?: unknown): vscode.Uri | undefined {
  if (arg instanceof vscode.Uri && /\.m1scr$/i.test(arg.fsPath)) return arg;
  const doc = vscode.window.activeTextEditor?.document;
  if (doc && (doc.languageId === "m1scr" || /\.m1scr$/i.test(doc.uri.fsPath))) {
    return doc.uri;
  }
}

function activeProject(
  uri = vscode.window.activeTextEditor?.document.uri,
): Project | undefined {
  if (!uri) return undefined;
  const root = projectRootForFile(uri);
  return projects().find((project) => project.root === root);
}

export async function pickProject(
  origin = scriptOrigin(),
): Promise<Project | undefined> {
  const active = activeProject(origin);
  if (active) return active;
  if (origin) {
    void vscode.window.showWarningMessage(
      "No M1 server is running for this script. Open its project folder or run M1: Restart Language Server.",
    );
    return undefined;
  }
  const available = projects();
  if (available.length === 0) {
    void vscode.window.showWarningMessage(
      "Open a folder with Project.m1prj and start the M1 language server first.",
    );
    return undefined;
  }
  if (available.length === 1) return available[0];
  const picked = await vscode.window.showQuickPick(
    available.map((project) => ({
      label: path.basename(project.root),
      description: project.root,
      project,
    })),
    { placeHolder: "Choose an M1 project to simulate" },
  );
  return picked?.project;
}

export async function chooseSource(
  root: string,
  uri?: vscode.Uri,
): Promise<Overrides["source"]> {
  const file =
    uri ??
    (
      await vscode.window.showOpenDialog({
        title: "Start M1 Simulation",
        openLabel: "Start Simulation",
        defaultUri: vscode.Uri.file(root),
        canSelectMany: false,
        filters: { "M1 scenarios and logs": ["toml", "json", "csv"] },
      })
    )?.[0];
  if (!file) return undefined;
  if (file.scheme !== "file" || !/\.(toml|json|csv)$/i.test(file.fsPath)) {
    void vscode.window.showWarningMessage(
      "Choose a local TOML or JSON scenario, or a CSV log.",
    );
    return undefined;
  }
  return /\.csv$/i.test(file.fsPath)
    ? { log: file.fsPath }
    : { scenario: file.fsPath };
}

async function askTick(current: Tick | undefined): Promise<number | undefined> {
  const answer = await vscode.window.showInputBox({
    title: "Go to M1 Tick",
    prompt: "Enter a zero-based tick. The first tick is 0.",
    value: isIndex(current) ? String(current) : "0",
    validateInput: (value) =>
      /^\d+$/.test(value.trim()) && isIndex(Number(value))
        ? undefined
        : invalidTick,
  });
  return answer === undefined ? undefined : Number(answer);
}

const commands = {
  startSimulation: "Start Simulation…",
  stopSimulation: "Stop Simulation",
  goToTick: "Go to Tick…",
  previousTick: "Previous Tick",
  nextTick: "Next Tick",
  firstTick: "First Tick",
  lastTick: "Last Tick",
  toggleSimulationInlays: "Toggle Simulation Inlay Values",
};
type Action = keyof typeof commands;

async function pickAction(
  root: string,
  state: SimulationState,
  numeric: boolean,
) {
  const actions: Action[] = [
    "firstTick",
    "lastTick",
    "toggleSimulationInlays",
    "startSimulation",
    "stopSimulation",
  ];
  if (numeric) actions.unshift("goToTick");
  const picked = await vscode.window.showQuickPick(
    actions.map((id) => ({
      label: commands[id],
      id,
      description:
        id === "toggleSimulationInlays"
          ? state.inlay_values
            ? "On"
            : "Off"
          : undefined,
    })),
    {
      title: `M1 Simulation · ${path.basename(root)}`,
      placeHolder:
        tickIssue(state.tick, numeric) ??
        (numeric
          ? "Choose a simulation control"
          : "This server supports first and last only."),
    },
  );
  return picked?.id;
}

async function selectTick(
  action: "goToTick" | "previousTick" | "nextTick",
  current: Tick | undefined,
  arg: unknown,
): Promise<number | undefined> {
  let tick: unknown;
  if (action === "goToTick") {
    tick = arg === undefined ? await askTick(current) : arg;
    if (tick === undefined) return undefined;
  } else {
    // First and last select samples per channel. A late channel's first
    // recorded value may be well after absolute tick zero.
    if (!isIndex(current)) {
      void vscode.window.showInformationMessage(
        "Use M1: Go to Tick before stepping. First and last select samples by channel.",
      );
      return undefined;
    }
    if (current === 0 && action === "previousTick") return undefined;
    tick = current + (action === "nextTick" ? 1 : -1);
  }
  if (isIndex(tick)) return tick;
  void vscode.window.showWarningMessage(invalidTick);
  return undefined;
}

export function registerSimulation(
  context: vscode.ExtensionContext,
): () => void {
  const item = (id: string, name: string, text: string, priority: number) => {
    const bar = vscode.window.createStatusBarItem(
      id,
      vscode.StatusBarAlignment.Right,
      priority,
    );
    bar.name = name;
    bar.tooltip = name;
    bar.text = text;
    bar.command = id;
    context.subscriptions.push(bar);
    return bar;
  };
  const previous = item(
    "m1.previousTick",
    "Previous Tick",
    "$(chevron-left)",
    93,
  );
  const sample = item("m1.simulationControls", "M1 Simulation", "", 92);
  const next = item("m1.nextTick", "Next Tick", "$(chevron-right)", 91);

  function refresh() {
    previous.hide();
    next.hide();
    const project =
      vscode.window.activeTextEditor?.document.languageId === "m1scr"
        ? activeProject()
        : undefined;
    if (!project) {
      sample.hide();
      return;
    }
    const state = readSimulation(project.root);
    const numeric = supportsNumericTicks(project.client);
    const issue = tickIssue(state.tick, numeric);
    sample.command = state.enabled
      ? "m1.simulationControls"
      : "m1.startSimulation";
    if (!state.enabled) {
      sample.text = "$(debug-start) Simulate";
      sample.tooltip = "Start M1 Simulation";
    } else if (issue) {
      sample.text = "$(warning) M1 Tick unavailable";
      sample.tooltip = issue;
    } else {
      const source = state.scenario ?? state.log ?? "Offline defaults";
      if (isIndex(state.tick)) {
        sample.text = `$(debug-alt-small) M1 Tick ${state.tick}`;
        if (state.tick > 0) previous.show();
        if (state.tick !== Number.MAX_SAFE_INTEGER) next.show();
      } else {
        const label = state.tick === "first" ? "First" : "Last";
        sample.text = `$(debug-alt-small) M1 ${label} sample`;
      }
      sample.tooltip = `${project.root}\n${source}\nHover over a channel for its value. Click for simulation controls.`;
    }
    sample.show();
  }

  async function run(action?: Action, arg?: unknown) {
    const origin = scriptOrigin(arg);
    const project = await pickProject(origin);
    if (!project) return;
    const { root, client } = project;
    const state = readSimulation(root);
    const numeric = supportsNumericTicks(client);
    action ??= await pickAction(root, state, numeric);
    if (!action) return;
    if (!state.enabled && action !== "startSimulation") {
      void vscode.window.showInformationMessage(
        "Run M1: Start Simulation first.",
      );
      return;
    }
    let change: Overrides;
    switch (action) {
      case "startSimulation": {
        // The editor context menu may supply the script URI.
        const uri =
          arg instanceof vscode.Uri && !/\.m1scr$/i.test(arg.fsPath)
            ? arg
            : undefined;
        const source = await chooseSource(root, uri);
        if (!source) return;
        change = { enabled: true, source, tick: numeric ? 0 : "first" };
        break;
      }
      case "stopSimulation":
        change = { enabled: false };
        break;
      case "toggleSimulationInlays":
        change = { inlay_values: !state.inlay_values };
        break;
      case "firstTick":
      case "lastTick":
        change = { tick: action === "firstTick" ? "first" : "last" };
        break;
      default: {
        if (!numeric) {
          void vscode.window.showWarningMessage(numericHelp);
          return;
        }
        const tick = await selectTick(action, state.tick, arg);
        if (tick === undefined) return;
        change = { tick };
      }
    }
    // A nested project can claim the original script while a picker is open,
    // even if its parent server is still running and focus has moved.
    if (
      !projects().includes(project) ||
      (origin && projectRootForFile(origin) !== root)
    )
      return;
    sessions.set(root, { ...sessions.get(root), ...change });
    syncClientSettings(project);
    refresh();
  }

  context.subscriptions.push(
    ...Object.keys(commands).map((id) =>
      vscode.commands.registerCommand(`m1.${id}`, (arg?: unknown) =>
        run(id as Action, arg),
      ),
    ),
    vscode.commands.registerCommand("m1.simulationControls", () => run()),
    vscode.window.onDidChangeActiveTextEditor(refresh),
    new vscode.Disposable(() => sessions.clear()),
  );
  return refresh;
}
