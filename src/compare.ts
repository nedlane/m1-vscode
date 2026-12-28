import * as path from "path";
import * as vscode from "vscode";

import { activeProjectFile, resolveProjectBin } from "./project-commands";
import { compare, Comparison, presentChanges } from "./project-diff";

const modes = [
  { label: "Project files", mode: "project" },
  { label: "Calibration files for this project", mode: "calibration" },
  { label: "Project and calibration files", mode: "both" },
  { label: "Project against a Git revision", mode: "git" },
  { label: "Project and calibration against a Git revision", mode: "gitBoth" },
] as const;

async function pick(title: string, extension: string, near?: string) {
  const selected = await vscode.window.showOpenDialog({
    title,
    canSelectMany: false,
    canSelectFolders: false,
    defaultUri: near ? vscode.Uri.file(path.dirname(near)) : undefined,
    filters: { "MoTeC M1": [extension] },
  });
  return selected?.[0]?.fsPath;
}

async function choose(): Promise<Comparison | undefined> {
  const project =
    (await activeProjectFile()) ?? (await pick("Current project", "m1prj"));
  if (!project) return;
  const choice = await vscode.window.showQuickPick(modes, {
    title: "Compare saved files · " + path.dirname(project),
  });
  if (!choice) return;
  let calibration: string | undefined;
  if (choice.mode !== "project" && choice.mode !== "git") {
    calibration = await pick("Current calibration", "m1cfg", project);
    if (!calibration) return;
  }
  if (choice.mode === "git" || choice.mode === "gitBoth") {
    const revision = await vscode.window.showInputBox({
      title: "Compare with a local Git revision",
      value: "HEAD",
    });
    if (revision) return { project, calibration, baseline: { revision } };
    return;
  }
  const previous =
    choice.mode === "calibration"
      ? project
      : await pick("Previous project", "m1prj", project);
  if (!previous) return;
  const baseline: { project: string; calibration?: string } = {
    project: previous,
  };
  if (calibration) {
    baseline.calibration = await pick(
      "Previous calibration",
      "m1cfg",
      previous,
    );
    if (!baseline.calibration) return;
  }
  return { project, calibration, baseline };
}

/** Keep both sides read-only and discard their values when the tabs close. */
export function registerComparison(context: vscode.ExtensionContext) {
  let sequence = 0;
  const documents = new Map<string, string>();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("m1-compare", {
      provideTextDocumentContent: (uri) => documents.get(uri.toString()),
    }),
    vscode.workspace.onDidCloseTextDocument((doc) =>
      documents.delete(doc.uri.toString()),
    ),
    vscode.commands.registerCommand("m1.compareProject", async () => {
      try {
        const bin = resolveProjectBin(context);
        if (!bin)
          throw new Error(
            "Set m1.project.path to an m1-project binary with diff support.",
          );
        const target = await choose();
        if (!target) return;
        const rows = presentChanges(await compare(bin, target));
        if (!rows.length) {
          void vscode.window.showInformationMessage(
            "No project or calibration changes.",
          );
          return;
        }
        const items: (vscode.QuickPickItem & { line?: number })[] = [];
        const sides = { before: [] as string[], after: [] as string[] };
        let group = "";
        for (const row of rows) {
          if (row.group !== group) {
            group = row.group;
            items.push({
              label: group,
              kind: vscode.QuickPickItemKind.Separator,
            });
            sides.before.push(group);
            sides.after.push(group);
          }
          items.push({
            label: row.label,
            description: row.description,
            detail: row.before + " → " + row.after,
            line: sides.before.length,
          });
          const prefix = row.label + " · " + row.description + "  ";
          sides.before.push(prefix + row.before);
          sides.after.push(prefix + row.after);
        }
        const selected = await vscode.window.showQuickPick(items, {
          title: `${rows.length} changes · select a row to view both versions`,
          matchOnDescription: true,
          matchOnDetail: true,
        });
        if (selected?.line === undefined) return;
        const id = ++sequence;
        const before = vscode.Uri.parse(`m1-compare:/${id}/Previous`);
        const after = vscode.Uri.parse(`m1-compare:/${id}/Current`);
        documents.set(before.toString(), sides.before.join("\n"));
        documents.set(after.toString(), sides.after.join("\n"));
        const position = new vscode.Position(selected.line, 0);
        try {
          await vscode.commands.executeCommand(
            "vscode.diff",
            before,
            after,
            "M1 · " +
              ("revision" in target.baseline
                ? target.baseline.revision
                : "Previous") +
              " ↔ Current",
            { selection: new vscode.Range(position, position) },
          );
        } catch (error) {
          documents.delete(before.toString());
          documents.delete(after.toString());
          throw error;
        }
      } catch (error) {
        void vscode.window.showErrorMessage(
          "M1 comparison failed. " +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }),
  );
}
