import { randomBytes } from "crypto";
import { Failure, Scalar, TraceState, TraceView } from "./trace-data";

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
const display = (v: unknown) => (v == null ? "—" : esc(JSON.stringify(v)));
const button = (action: string, label: string, index?: number) =>
  `<button data-action="${action}" data-index="${index ?? ""}">${esc(label)}</button>`;

/** Use the same vertical scale for both runs. A gap starts a new segment. */
function plot(
  samples: Scalar[] | undefined,
  baseline: Scalar[] | undefined,
  tick: number,
) {
  const numeric = (v: Scalar) =>
    typeof v === "boolean" ? Number(v) : typeof v === "number" ? v : undefined;
  let min = Infinity,
    max = -Infinity;
  for (const column of [samples, baseline]) {
    for (const sample of column ?? []) {
      const v = numeric(sample);
      if (v !== undefined) {
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
  }
  if (!Number.isFinite(min)) return "";
  const count = (samples ?? baseline)!.length;
  const x = (i: number) => (count === 1 ? 200 : (i * 396) / (count - 1) + 2);
  const y = (v: number) =>
    max === min ? 32 : 60 - ((v - min) * 56) / (max - min);
  const line = (column: Scalar[] | undefined, cls: string) => {
    let path = "",
      move = true;
    column?.forEach((sample, i) => {
      const v = numeric(sample);
      if (v === undefined) {
        move = true;
        return;
      }
      path += (move ? "M" : "L") + x(i).toFixed(2) + " " + y(v).toFixed(2);
      if (move) path += "h0.01";
      move = false;
    });
    return `<path class="${cls}" d="${path}"/>`;
  };
  return `<svg viewBox="0 0 400 64" role="img" aria-label="Range ${min} to ${max}">
    <path class="cursor" d="M${x(tick)} 0v64"/>${line(baseline, "baseline")}${line(samples, "current")}</svg>
    <small>${min} – ${max} · ticks 0–${count - 1}</small>`;
}

export function panelHtml(
  state: TraceState,
  view: TraceView,
  failure?: Failure,
) {
  const nonce = randomBytes(18).toString("hex");
  const watches = view.watches
    .map(
      (row) => `<article><strong>${esc(row.name)}</strong>
    <div class="value">${display(row.samples?.[view.tick])}</div>
    <small>${esc(row.origin)} ${state.baseline ? " · baseline " + display(row.baseline?.[view.tick]) : ""}</small>
    ${plot(row.samples, row.baseline, view.tick)}</article>`,
    )
    .join("");
  const changes = view.differences
    .map(
      (d, i) =>
        `<tr><td>${esc(d.name)}</td><td>${display(d.before)} → ${display(d.after)}</td><td>${button("difference", "Tick " + d.tick, i)}</td></tr>`,
    )
    .join("");
  const events = view.events
    .map(
      (event, i) => `<tr>
    <td>${button("inspect", "#" + event.id, i)} <small>${event.tick} · ${esc(event.phase)}</small></td>
    <td>${esc(event.kind)} <code>${esc(event.name)}</code><br><small>${esc(event.expression)}</small></td>
    <td>${display(event.value)}</td><td>${event.inputs.map((n) => "#" + n).join(", ")}</td>
    <td>${event.location ? button("source", event.script + ":" + (event.location.range.start.line + 1), i) : esc(event.script)}</td></tr>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
  body{padding:12px 18px 24px} h1{font-size:1.5em} h2{font-size:1.1em;margin-top:1.6em}
  nav{display:flex;flex-wrap:wrap;gap:5px;margin:8px 0}
  button{font:inherit;border:1px solid var(--vscode-contrastBorder,transparent);padding:4px 8px;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);cursor:pointer;border-radius:3px}
  button:hover{background:var(--vscode-button-secondaryHoverBackground)}button:focus-visible{outline:1px solid var(--vscode-focusBorder)}
  small,header{color:var(--vscode-descriptionForeground)}code,small,td,article{overflow-wrap:anywhere}
  section{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:10px}
  article,aside{background:var(--vscode-editorWidget-background);padding:12px;border-left:3px solid var(--vscode-charts-blue)}
  aside{margin:12px 0;border-color:var(--vscode-charts-orange)} .value{font-size:1.45em;font-variant-numeric:tabular-nums}
  svg{display:block;width:100%;margin:6px 0}path{stroke:var(--vscode-charts-blue);fill:none;stroke-width:2;stroke-linecap:round}
  .baseline{stroke:var(--vscode-charts-orange);stroke-dasharray:5 5}.cursor{stroke:var(--vscode-foreground);opacity:.65;stroke-width:1}
  table{border-collapse:collapse;width:100%}td,th{text-align:left;vertical-align:top;padding:6px 4px;border-bottom:1px solid var(--vscode-panel-border)}
  </style></head><body>
  <header>Recorded simulation · ${esc(decodeURIComponent(state.run.input.split("/").pop()!))}</header>
  <h1>Tick ${view.tick} of ${view.ticks - 1} · ${view.time} s</h1>
  ${
    failure
      ? `<aside><strong>CI case ${esc(failure.case_index)} · ${esc(failure.case)}</strong> ${button("failure", "Tick " + failure.tick)}
    <p>${esc(failure.channel)} · Expected ${display(failure.expected)} · Recorded ${display(failure.actual)}</p>${esc(failure.details)}</aside>`
      : ""
  }
  <nav>${button("previous", "← Step")}${button("next", "Step →")}${button("jump", "Go to tick…")}${button("back", "Previous stop")}${button("continue", "Continue")}${button("refresh", "Reload")}</nav>
  <nav>${button("watch", "Watches…")}${button("condition", "Add condition…")}${state.conditions.length ? button("clear", "Clear conditions") : ""}
  ${button("compare", "Compare run…")}${state.baseline ? button("uncompare", "End comparison") : ""}
  ${view.execution ? button("inject", "Inject input…") : ""}${state.run.overrides ? button("restore", "Restore inputs") : ""}</nav>
  <p role="status">${esc(view.notice)}</p>
  <p>${view.execution ? "Use F9 in a script to set a source breakpoint." : "Channel playback only. Install m1-eval with --debug-trace for calculations, source breakpoints and overrides."}
  ${state.conditions.map((text) => `<code>${esc(text)}</code>`).join(" · ")}</p>
  ${state.run.overrides ? `<aside>Temporary inputs · <code>${display(state.run.overrides)}</code></aside>` : ""}
  <h2>Watches</h2><section>${watches || "Choose Watches to plot a channel."}</section>
  ${state.baseline ? `<h2>First differences</h2><p>Dashed lines show the baseline.</p>${changes ? `<table><tr><th>Channel</th><th>Baseline → Current</th><th>First change</th></tr>${changes}</table>` : "The channel values match."}` : ""}
  ${
    view.execution
      ? `<h2>${state.inspect == null ? "Calculations" : "Inputs to #" + state.inspect + " " + button("all", "All calculations")}</h2>
    <p>Select a calculation number to trace its inputs, or a source location to open the script.</p>
    <table><tr><th>Event</th><th>Calculation</th><th>Value</th><th>Inputs</th><th>Source</th></tr>${events}</table>`
      : ""
  }
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (button) vscode.postMessage({ action:button.dataset.action, index:Number(button.dataset.index) });
    });
  </script></body></html>`;
}
