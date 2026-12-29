// Run the simulation commands with real project discovery and delayed pickers.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "m1-simulation-"));
const root = path.join(work, "project");
const child = path.join(root, "nested");
const marker = path.join(child, "PROJECT.M1PRJ");
const commands = new Map();
const sent = [];
class Uri {
  scheme = "file";
  static file = (filename) => new Uri(filename);
  constructor(fsPath) {
    this.fsPath = fsPath;
  }
}
const script = Uri.file(path.join(child, "Update.m1scr"));
const other = Uri.file(path.join(root, "Other.m1scr"));
const source = Uri.file(path.join(root, "run.toml"));
const editor = (uri) => ({ document: { languageId: "m1scr", uri } });
const window = {
  activeTextEditor: editor(script),
  createStatusBarItem: () => ({ show() {}, hide() {} }),
  onDidChangeActiveTextEditor() {},
};
try {
  fs.mkdirSync(child, { recursive: true });
  for (const file of [
    path.join(root, "Project.m1prj"),
    script.fsPath,
    other.fsPath,
    source.fsPath,
  ])
    fs.writeFileSync(file, "");
  globalThis.__simulationTest = {
    Uri,
    StatusBarAlignment: { Right: 2 },
    Disposable: class {},
    window,
    commands: { registerCommand: (key, handler) => commands.set(key, handler) },
    workspace: { getConfiguration: () => ({ get: (_key, value) => value }) },
  };
  const shim = path.join(work, "vscode.cjs");
  fs.writeFileSync(shim, "module.exports = globalThis.__simulationTest;");
  const bundled = path.join(work, "commands.cjs");
  await build({
    stdin: {
      contents: 'export * from "./simulation"; export * from "./lsp-client";',
      resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    },
    bundle: true,
    platform: "node",
    outfile: bundled,
    alias: { vscode: shim, "vscode-languageclient/node": shim },
  });
  const api = createRequire(import.meta.url)(bundled);
  const client = {
    initializeResult: { capabilities: { experimental: { m1EvalTick: true } } },
    sendNotification: (_method, params) => sent.push(params.settings.eval),
  };
  api.clients.set(root, { root, client });
  api.initLspClient({}, (uri, numeric) => ({
    eval: api.simulationSettings(uri, numeric),
  }));
  api.registerSimulation({ subscriptions: [] });
  const settings = () => api.simulationSettings(Uri.file(root), true);
  const start = commands.get("m1.startSimulation");
  // The parent server stays alive. Focus moves to a script it still owns.
  function transfer() {
    fs.writeFileSync(marker, "");
    window.activeTextEditor = editor(other);
  }
  window.showOpenDialog = async () => {
    transfer();
    return [source];
  };
  await start();
  assert.equal(sent.length, 0, "stale file pick reached the parent server");
  assert.equal(settings(), undefined, "stale file pick created a session");
  fs.unlinkSync(marker);
  // The editor context menu can supply a script while another tab is active.
  await start(script);
  assert.equal(sent.length, 0, "the context menu lost its originating URI");
  fs.unlinkSync(marker);
  window.activeTextEditor = editor(script);
  fs.mkdirSync(marker);
  await start(source);
  fs.rmdirSync(marker);
  assert.equal(sent.length, 1);
  assert.equal(settings().tick, 0);
  window.showInputBox = async () => {
    transfer();
    return "5";
  };
  await commands.get("m1.goToTick")();
  assert.equal(sent.length, 1, "stale tick reached the parent server");
  assert.equal(settings().tick, 0, "stale tick changed the session");
  await commands.get("m1.nextTick")();
  assert.equal(sent.at(-1).tick, 1, "parent simulation still works");
  console.log("Simulation pickers recheck the original script's owner");
} finally {
  delete globalThis.__simulationTest;
  fs.rmSync(work, { recursive: true, force: true });
}
