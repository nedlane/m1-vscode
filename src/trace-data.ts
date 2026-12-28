import * as fs from "fs/promises";
import * as path from "path";

export type Scalar = number | boolean | string | null;
export interface Run {
  input: string;
  config?: string;
  skipProjectConfig?: boolean;
  overrides?: Record<string, unknown>;
}
export interface Failure {
  project: string;
  scenario: string;
  config?: string;
  tick: number;
  channel?: string;
  case: string;
  case_index?: number;
  expected?: Scalar;
  actual?: Scalar;
  details?: string;
}

export interface TraceState {
  project: string;
  run: Run;
  baseline?: Run;
  tick: number;
  watches: string[];
  conditions: string[];
  inspect?: number;
}

interface Position {
  line: number;
  character: number;
}
export interface Calculation {
  id: number;
  tick: number;
  phase: string;
  kind: string;
  name: string;
  value: Scalar;
  script: string;
  inputs: number[];
  expression?: string;
  location?: { uri: string; range: { start: Position; end: Position } };
}
export interface TraceView {
  tick: number;
  time: number;
  ticks: number;
  notice?: string;
  execution: boolean;
  channels: string[];
  inputs: string[];
  watches: {
    name: string;
    origin?: string;
    samples?: Scalar[];
    baseline?: Scalar[];
  }[];
  differences: { name: string; tick: number; before: Scalar; after: Scalar }[];
  events: Calculation[];
}

/** The artifact may come from another machine. Resolve its paths against
 * the selected checkout only, including after following symlinks. */
export async function readFailure(
  filename: string,
  workspace: string,
): Promise<Failure> {
  let failure;
  try {
    failure = JSON.parse(await fs.readFile(filename, "utf8"));
  } catch {
    // Parser errors can quote the original artifact in an editor notification.
    throw new Error("Choose a readable m1-failure.json with valid JSON.");
  }
  if (
    failure?.version !== 1 ||
    typeof failure.case !== "string" ||
    !failure.case.trim() ||
    !Number.isSafeInteger(failure.tick) ||
    failure.tick < 0 ||
    (failure.case_index != null &&
      (!Number.isSafeInteger(failure.case_index) || failure.case_index < 1)) ||
    (failure.channel != null && typeof failure.channel !== "string")
  ) {
    throw new Error(
      "Choose a version 1 m1-failure.json with a case and a nonnegative tick.",
    );
  }
  const root = await fs.realpath(workspace).catch(() => {
    throw new Error("Open the checkout used by CI.");
  });
  async function local(value: unknown, pattern: RegExp) {
    if (
      typeof value !== "string" ||
      !pattern.test(value) ||
      path.win32.isAbsolute(value) ||
      value.includes(":") ||
      value.split(/[\\/]/).some((part) => part === ".." || !part)
    ) {
      throw new Error(
        "Failure paths must be relative to the selected workspace.",
      );
    }
    const resolved = await fs
      .realpath(path.join(root, ...value.split(/[\\/]/)))
      .catch(() => undefined);
    if (!resolved)
      throw new Error("A recorded input is missing from the checkout.");
    const rel = path.relative(root, resolved);
    if (
      !rel ||
      rel === ".." ||
      rel.startsWith(".." + path.sep) ||
      path.isAbsolute(rel) ||
      !pattern.test(resolved) ||
      !(await fs.stat(resolved).catch(() => undefined))?.isFile()
    ) {
      throw new Error("Failure files must stay inside the selected workspace.");
    }
    return resolved;
  }
  return {
    ...failure,
    project: await local(failure.project, /(^|[\\/])Project\.m1prj$/i),
    scenario: await local(failure.scenario, /\.(json|toml|csv)$/i),
    config:
      failure.config == null
        ? undefined
        : await local(failure.config, /\.m1cfg$/i),
  };
}
