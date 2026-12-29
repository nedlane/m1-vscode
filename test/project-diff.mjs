import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m1-diff-"));
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
try {
  const bundled = path.join(dir, "diff.cjs");
  const mock = path.join(dir, "mock.cjs");
  fs.writeFileSync(
    mock,
    "exports.runLocal = (...a) => globalThis.__runLocal(...a);",
  );
  await build({
    entryPoints: [path.join(repo, "src/project-diff.ts")],
    outfile: bundled,
    bundle: true,
    platform: "node",
    plugins: [
      {
        name: "local commands",
        setup(build) {
          build.onResolve({ filter: /^\.\/local-tool$/ }, () => ({
            path: mock,
          }));
        },
      },
    ],
  });
  const { compare, parseChanges, presentChanges } = require(bundled);
  const project = path.join(dir, "Current Project.m1prj");
  const calibration = path.join(dir, "Map.m1cfg");
  fs.writeFileSync(project, "current");
  fs.writeFileSync(calibration, "current map");
  const id = "a".repeat(40);
  const revision = "HEAD~1";
  const rows = [
    {
      section: "component",
      path: "Root.Pump",
      field: "Props.Security",
      change: "added",
      before: null,
      after: "",
    },
    {
      section: "calibration",
      path: "Root.Map",
      field: "Body.Value",
      change: "changed",
      site: [1, 0, 0],
      before: "3.0",
      after: "3.5",
    },
    {
      section: "component",
      path: "Root.Tick",
      field: "Props.SelectedTrigger",
      change: "removed",
      before: "On 1Hz",
      after: null,
    },
  ];
  let temporary,
    old = false,
    invalid = false;
  globalThis.__runLocal = async (command, args, _cwd, diff) => {
    if (command === "git") {
      if (args[1] === "--show-toplevel") return Buffer.from(dir + "\n");
      if (args[1] === "--verify") {
        assert.deepEqual(args, [
          "rev-parse",
          "--verify",
          "--end-of-options",
          revision + "^{commit}",
        ]);
        return Buffer.from(id + "\n");
      }
      assert.deepEqual(args.slice(0, 2), ["cat-file", "blob"]);
      assert.ok(
        [id + ":Current Project.m1prj", id + ":Map.m1cfg"].includes(args[2]),
      );
      return Buffer.from([0xb0, 13, 10]);
    }
    if (args[1] === "--help")
      return Buffer.from(old ? "" : "--base-calibration --json");
    assert.equal(diff, true, "exit code 1 represents changes");
    temporary = path.dirname(args[2]);
    for (const flag of ["--base", "--base-calibration"]) {
      assert.deepEqual(
        fs.readFileSync(args[args.indexOf(flag) + 1]),
        Buffer.from([0xb0, 13, 10]),
      );
    }
    if (invalid) throw new Error("invalid project");
    return Buffer.from(JSON.stringify(rows));
  };
  const target = { project, calibration, baseline: { revision } };
  const formatted = presentChanges(await compare("m1-project", target));
  assert.equal(fs.existsSync(temporary), false);
  assert.deepEqual(
    formatted.map((row) => row.group),
    ["Permissions", "Schedules", "Table cells"],
  );
  assert.equal(formatted[2].label, "Root.Map [1, 0, 0]");
  assert.equal(formatted[0].before, "∅");
  assert.equal(formatted[0].after, '""');
  invalid = true;
  await assert.rejects(compare("m1-project", target), /invalid project/);
  assert.equal(fs.existsSync(temporary), false);
  assert.equal(fs.readFileSync(project, "utf8"), "current");
  old = true;
  await assert.rejects(compare("m1-project", target), /m1.project.path/);
  assert.throws(() => parseChanges('[{"path":"Root.Map"}]'), /Unrecognized/);
  assert.throws(() => parseChanges("private output"), /Unrecognized/);
  assert.throws(
    () => parseChanges(JSON.stringify([{ ...rows[1], site: [1, 2] }])),
    /Unrecognized/,
  );
  const local = path.join(dir, "local-tool.cjs");
  await build({
    entryPoints: [path.join(repo, "src/local-tool.ts")],
    outfile: local,
    bundle: true,
    platform: "node",
  });
  const { runLocal } = require(local);
  await assert.rejects(
    runLocal(
      process.execPath,
      ["-e", "console.error('private output'); process.exit(2)"],
      dir,
      true,
    ),
    (error) => {
      assert.match(error.message, /could not compare/);
      assert.doesNotMatch(error.message, /private output/);
      return true;
    },
  );
  console.log(
    "Project comparison: grouped fields, Git blobs, cleanup and tool compatibility passed",
  );
} finally {
  delete globalThis.__runLocal;
  fs.rmSync(dir, { recursive: true, force: true });
}
