// Run the real command handlers with an in-memory extension API and server.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "m1-replay-"));
const root = path.join(work, "repo");
const project = path.join(root, "PROJECT.M1PRJ");
const input = path.join(root, "failure scenario.json");
const receipt = path.join(work, "m1-failure.json");
const channel = "Root.Fan.Requested";
const commands = new Map(),
  errors = [],
  calls = [];
let panel, selected, answer, reveal, beforeOpen;
let dirty = false;
const uri = (fsPath) => ({
  scheme: "file",
  fsPath,
  toString: () => pathToFileURL(fsPath).href,
});
const script = uri(path.join(root, "Fan Update.m1scr"));
const location = {
  uri: script.toString(),
  range: { start: { line: 15, character: 0 }, end: { line: 15, character: 9 } },
};
class SourceBreakpoint {
  enabled = true;
  condition = channel + " == 1";
  constructor(uri) {
    this.location = { uri, range: location.range };
  }
}

try {
  fs.mkdirSync(root);
  for (const file of [project, input]) fs.writeFileSync(file, "");
  fs.writeFileSync(script.fsPath, "Fan = 0;\n");
  const failure = {
    version: 1,
    project: path.basename(project),
    scenario: path.basename(input),
    case: "Cooling <Fan>",
    case_index: 2,
    tick: 3,
    channel,
    expected: false,
    actual: true,
    details: "<script>private</script>",
  };
  const write = (overrides) =>
    fs.writeFileSync(receipt, JSON.stringify({ ...failure, ...overrides }));
  write({});
  const managed = {
    root,
    client: {
      initializeResult: {
        capabilities: { experimental: { m1TraceDebugger: true } },
      },
      sendRequest: async (method, params) => {
        assert.equal(method, "m1/debugTrace");
        calls.push(params);
        if (params.close) return;
        const tick = params.advance === "next" ? 5 : params.tick;
        return {
          tick,
          time: tick / 10,
          ticks: 8,
          execution: true,
          channels: [channel],
          inputs: ["Root.Fan.Temperature"],
          watches: [{ name: channel, samples: [null, 0, 1, 1, 1, 0, 0, 1] }],
          differences: params.baseline
            ? [{ name: channel, tick: 2, before: 0, after: 1 }]
            : [],
          events: [
            {
              id: 12,
              tick,
              kind: "write",
              name: channel,
              expression: "a < b",
              value: 1,
              inputs: [10, 11],
              location,
              script: "Fan Update.m1scr",
            },
          ],
        };
      },
    },
  };
  const shim = {
    SourceBreakpoint,
    Uri: { file: uri, parse: (value) => uri(fileURLToPath(value)) },
    Range: class {
      constructor(...args) {
        this.args = args;
      }
    },
    ViewColumn: { One: 1, Beside: 2 },
    commands: { registerCommand: (name, fn) => commands.set(name, fn) },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }],
      getWorkspaceFolder: () => undefined,
      openTextDocument: async (uri) => {
        beforeOpen?.();
        return { uri, isDirty: dirty };
      },
    },
    debug: {
      SourceBreakpoint,
      breakpoints: [
        new SourceBreakpoint(script),
        new SourceBreakpoint(uri(path.join(work, "Other.m1scr"))),
      ],
    },
    window: {
      showErrorMessage: (text) => errors.push(text),
      showQuickPick: async () => selected,
      showInputBox: async () => answer,
      showTextDocument: async (_doc, opts) => {
        reveal = opts.selection;
      },
      createWebviewPanel: (_view, _title, _column, options) => {
        assert.deepEqual(options.localResourceRoots, []);
        panel = {
          webview: {
            onDidReceiveMessage(fn) {
              panel.message = fn;
            },
          },
          onDidDispose(fn) {
            panel.dispose = fn;
          },
        };
        return panel;
      },
    },
  };
  const aliases = {
    vscode: shim,
    "lsp-client": {
      clients: new Map([[root, managed]]),
      projectRootForFile: (u) => path.dirname(u.fsPath),
    },
    simulation: {
      pickProject: async () => managed,
      chooseSource: async () => ({ scenario: input }),
    },
  };
  globalThis.__traceTest = aliases;
  const bundled = path.join(work, "debugger.cjs");
  await build({
    entryPoints: [path.join(repo, "src/debugger.ts")],
    outfile: bundled,
    bundle: true,
    platform: "node",
    plugins: [
      {
        name: "shim",
        setup(build) {
          build.onResolve(
            { filter: /^(vscode|\.\/(lsp-client|simulation))$/ },
            ({ path: name }) => ({
              path: path.basename(name),
              namespace: "mock",
            }),
          );
          build.onLoad(
            { filter: /.*/, namespace: "mock" },
            ({ path: name }) => ({
              contents: `module.exports=globalThis.__traceTest[${JSON.stringify(name)}];`,
            }),
          );
        },
      },
    ],
  });
  const { registerDebugger } = createRequire(import.meta.url)(bundled);
  registerDebugger({ subscriptions: [] });
  const open = () => commands.get("m1.openSimulationFailure")(uri(receipt));
  await open();
  assert.deepEqual(errors, []);
  assert.equal(calls[0].tick, 3);
  assert.equal(calls[0].project, uri(project).toString());
  assert.deepEqual(calls[0].watches, [channel]);
  assert.equal(calls[0].breakpoints.length, 1);
  assert.equal(calls[0].breakpoints[0].line, 15);
  assert.equal(calls[0].run.input, uri(input).toString());
  assert.equal(calls[0].run.skipProjectConfig, true);
  assert.match(panel.webview.html, /Cooling &lt;Fan&gt;/);
  assert.doesNotMatch(panel.webview.html, /<script>private/);
  assert.match(panel.webview.html, /default-src 'none'/);
  assert.match(panel.webview.html, /<svg/);
  const action = (action, index = 0) => panel.message({ action, index });
  await action("continue");
  assert.equal(calls.at(-1).advance, "next");
  await action("inspect");
  assert.equal(calls.at(-1).inspect, 12);
  await action("source");
  assert.deepEqual(reveal.args, [15, 0, 15, 9]);
  reveal = undefined;
  dirty = true;
  await action("source");
  assert.equal(reveal, undefined);
  assert.match(errors.pop(), /reload the trace/i);
  // Saving clears isDirty. The range in this panel still belongs to the old file.
  dirty = false;
  fs.writeFileSync(script.fsPath, "// saved edit\nFan = 0;\n");
  await action("source");
  assert.equal(reveal, undefined, "saved edit opened a stale source range");
  assert.match(errors.pop(), /reload the trace/i);
  await action("refresh");
  await action("source");
  assert.deepEqual(reveal.args, [15, 0, 15, 9]);
  reveal = undefined;
  // Replacing a file with another of the same length invalidates the range.
  const replacement = path.join(root, "replacement.m1scr");
  fs.writeFileSync(replacement, "// saved edit\nFan = 1;\n");
  fs.renameSync(replacement, script.fsPath);
  await action("source");
  assert.equal(reveal, undefined);
  assert.match(errors.pop(), /reload the trace/i);
  fs.unlinkSync(script.fsPath);
  await action("refresh");
  fs.writeFileSync(script.fsPath, "Fan = 2;\n");
  await action("source");
  assert.equal(reveal, undefined, "no source revision was available at render");
  assert.match(errors.pop(), /reload the trace/i);
  await action("refresh");
  beforeOpen = () => fs.appendFileSync(script.fsPath, "// edit during open\n");
  await action("source");
  beforeOpen = undefined;
  assert.equal(reveal, undefined, "edit during open revealed a stale range");
  assert.match(errors.pop(), /reload the trace/i);
  selected = "Root.Fan.Temperature";
  answer = "105";
  await action("inject");
  assert.deepEqual(calls.at(-1).run.overrides, { [selected]: 105 });
  assert.equal(calls.at(-1).baseline.overrides, undefined);
  assert.equal(calls.at(-1).baseline.skipProjectConfig, true);
  await action("compare");
  assert.equal(calls.at(-1).baseline.skipProjectConfig, true);
  await action("difference");
  assert.equal(calls.at(-1).tick, 2);
  await action("restore");
  assert.equal(calls.at(-1).run.overrides, undefined);
  await action("failure");
  assert.equal(calls.at(-1).tick, 3);
  panel.dispose();
  assert.equal(calls.at(-1).close, true);
  const config = path.join(root, "test.m1cfg");
  fs.writeFileSync(config, "");
  write({ config: "test.m1cfg" });
  await open();
  assert.equal(calls.at(-1).run.config, uri(config).toString());
  assert.equal(calls.at(-1).run.skipProjectConfig, undefined);
  await action("compare");
  assert.equal(calls.at(-1).baseline.config, uri(config).toString());
  panel.dispose();
  await commands.get("m1.debugSimulation")();
  assert.equal(calls.at(-1).run.skipProjectConfig, undefined);
  panel.dispose();
  const before = calls.length;
  const invalid = [
    { tick: -1 },
    { version: 2 },
    { scenario: "../outside.json" },
    { project: "C:\\private\\Project.m1prj" },
  ];
  if (process.platform !== "win32") {
    fs.symlinkSync(receipt, path.join(root, "linked.json"));
    invalid.push({ scenario: "linked.json" });
  }
  for (const bad of invalid) {
    write(bad);
    await open();
  }
  assert.equal(errors.length, invalid.length);
  write({ scenario: "private channel data.toml" });
  await open();
  assert.match(errors.at(-1), /missing/);
  assert.doesNotMatch(errors.at(-1), /private channel data/);
  fs.writeFileSync(receipt, "private channel data");
  await open();
  assert.match(errors.at(-1), /valid JSON/);
  assert.doesNotMatch(errors.at(-1), /private channel data/);
  assert.equal(calls.length, before);
  managed.client.initializeResult.capabilities.experimental = {};
  await commands.get("m1.debugSimulation")();
  assert.match(errors.at(-1), /m1TraceDebugger/);
  console.log(
    "Trace debugger: private receipts, project ownership, breakpoints, inspection and overrides passed",
  );
} finally {
  delete globalThis.__traceTest;
  fs.rmSync(work, { recursive: true, force: true });
}
