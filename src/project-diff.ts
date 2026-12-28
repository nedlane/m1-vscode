import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import { runLocal } from "./local-tool";

export interface Change {
  section: "component" | "project" | "calibration";
  change: "added" | "removed" | "changed";
  path: string;
  field: string;
  site?: number[] | null;
  before?: string | null;
  after?: string | null;
}

export interface Comparison {
  project: string;
  calibration?: string;
  baseline: { project: string; calibration?: string } | { revision: string };
}

export function parseChanges(text: string): Change[] {
  let rows: Change[];
  try {
    rows = JSON.parse(text);
  } catch {
    throw new Error("Unrecognized m1-project diff output. Update m1-project.");
  }
  const value = (v: unknown) => v == null || typeof v === "string";
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (row) =>
        row &&
        ["project", "component", "calibration"].includes(row.section) &&
        ["added", "removed", "changed"].includes(row.change) &&
        typeof row.path === "string" &&
        typeof row.field === "string" &&
        value(row.before) &&
        value(row.after) &&
        (row.before != null || row.after != null) &&
        (row.site == null ||
          (Array.isArray(row.site) &&
            row.site.length === 3 &&
            row.site.every((n) => Number.isSafeInteger(n) && n >= 0))),
    )
  )
    throw new Error("Unrecognized m1-project diff output. Update m1-project.");
  return rows;
}

function group(row: Change): string {
  if (row.site) return "Table cells";
  if (/security|permission|access/i.test(row.field)) return "Permissions";
  if (/trigger|callrate|schedule/i.test(row.field)) return "Schedules";
  if (row.section === "calibration") return "Calibration";
  return row.section === "project" ? "Project" : "Components";
}

export function presentChanges(changes: Change[]) {
  const display = (value?: string | null) =>
    value == null ? "∅" : JSON.stringify(value);
  return changes
    .map((row) => ({
      group: group(row),
      label: row.path + (row.site ? ` [${row.site.join(", ")}]` : ""),
      description: row.field + " · " + row.change,
      before: display(row.before),
      after: display(row.after),
    }))
    .sort((a, b) => a.group.localeCompare(b.group));
}

async function gitBaseline(dir: string, target: Comparison, revision: string) {
  if (!revision.trim() || /[\0\r\n]/.test(revision))
    throw new Error("Enter a local Git revision.");
  const cwd = path.dirname(target.project);
  const git = (...args: string[]) => runLocal("git", args, cwd);
  const root = await fs.realpath(
    (await git("rev-parse", "--show-toplevel"))
      .toString()
      .replace(/\r?\n$/, ""),
  );
  const id = (
    await git(
      "rev-parse",
      "--verify",
      "--end-of-options",
      revision + "^{commit}",
    )
  )
    .toString()
    .trim();
  if (!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(id))
    throw new Error("Invalid Git revision.");
  async function read(file: string, name: string) {
    const rel = path.relative(root, await fs.realpath(file));
    if (
      !rel ||
      path.isAbsolute(rel) ||
      rel === ".." ||
      rel.startsWith(".." + path.sep)
    ) {
      throw new Error(
        "Choose files in the same repository as the current project.",
      );
    }
    const blob = await git(
      "cat-file",
      "blob",
      id + ":" + rel.split(path.sep).join("/"),
    );
    const destination = path.join(dir, name);
    await fs.writeFile(destination, blob, { flag: "wx", mode: 0o600 });
    return destination;
  }
  return {
    project: await read(target.project, "Project.m1prj"),
    calibration: target.calibration
      ? await read(target.calibration, "parameters.m1cfg")
      : undefined,
  };
}

export async function compare(
  bin: string,
  target: Comparison,
): Promise<Change[]> {
  const cwd = path.dirname(target.project);
  const help = await runLocal(bin, ["diff", "--help"], cwd).catch(
    () => undefined,
  );
  if (!help?.includes("--base-calibration") || !help.includes("--json")) {
    throw new Error(
      "Set m1.project.path to an m1-project binary that supports diff --json.",
    );
  }
  let dir: string | undefined;
  try {
    let base = target.baseline;
    if ("revision" in base) {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), "m1-compare-"));
      base = await gitBaseline(dir, target, base.revision);
    }
    const args = [
      "diff",
      "--base",
      base.project,
      "--project",
      target.project,
      "--json",
    ];
    if (base.calibration && target.calibration) {
      args.push(
        "--base-calibration",
        base.calibration,
        "--calibration",
        target.calibration,
      );
    } else if (base.calibration || target.calibration) {
      throw new Error("Choose a calibration file for both versions.");
    }
    return parseChanges((await runLocal(bin, args, cwd, true)).toString());
  } finally {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
}
