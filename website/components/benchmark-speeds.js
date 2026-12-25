// <benchmark-speeds series="acorn|octane|npm|small|wasmtime" view="all|near-v8|median" results="./benchmarks/results/">
//
// Speed of compiled programs relative to V8, cold (blue) beside warm (red). All figures come from the files CI publishes
// (benchmark-speed-data.js); a program that does not run is listed with the reason. While no program is near V8, the
// view "near-v8" has nothing to show and the element is `hidden`, so that the page can leave out its group.
import { allRows, medians, nearV8, SERIES } from "./benchmark-speed-data.js";
import { SPEED_TINTS } from "./benchmark-tints.js";

const VIEWS = { all: allRows, "near-v8": nearV8, median: medians };

const SCENARIOS = ["cold", "warm"];

const tintStyle = (name) => `
  .${name} .track { background: ${SPEED_TINTS[name].track}; }
  .${name} .fill { background: ${SPEED_TINTS[name].fill}; }`;

const STYLE = `
  :host { display: block; color: var(--fg, #fff); }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: var(--mono, monospace); font-size: 13px; }
  th, td { padding: 8px 0; text-align: left; font-weight: 400; }
  * + th, * + td { padding-left: 24px; }
  thead th { padding-bottom: 0; color: var(--fg-faint, rgba(255, 255, 255, 0.46)); font-size: 11px; font-weight: 500; letter-spacing: 0.1em; text-transform: uppercase; }
  tbody th { color: var(--fg-soft, rgba(255, 255, 255, 0.65)); overflow-wrap: anywhere; }
  col.program { width: 24%; }
  .build, .none, .error { color: var(--fg-faint, rgba(255, 255, 255, 0.46)); }
  .build { display: block; font-size: 11px; }
  .error { overflow-wrap: anywhere; font-size: 12px; }
  .scale { position: relative; height: 28px; margin-right: 7ch; }
  .scale > * { position: absolute; }
  .track, .fill { height: 100%; border-radius: 4px; }
  .fill { animation: grow 1.2s ease-out; }
  .v8 { top: -10px; bottom: -10px; width: 2px; background: var(--fg-soft, rgba(255, 255, 255, 0.55)); }
  .v8-label { bottom: 4px; transform: translateX(-50%); color: var(--fg-soft, rgba(255, 255, 255, 0.55)); letter-spacing: 0.05em; }
  .value { top: 50%; margin-left: 10px; transform: translateY(-50%); font-size: 12px; font-weight: 600; }
  .message { margin: 0; color: var(--fg-faint, rgba(255, 255, 255, 0.46)); font-size: 14px; line-height: 1.6; }
  ${SCENARIOS.map(tintStyle).join("")}
  @keyframes grow { from { width: 0; } }
  @media (prefers-reduced-motion: reduce) { .fill { animation: none; } }
  @media (max-width: 640px) {
    table, thead, tbody { display: block; }
    tr { display: grid; grid-template-columns: 1fr 1fr; column-gap: 14px; }
    * + th, * + td { padding-left: 0; }
    thead th:first-child { display: none; }
    tbody th { grid-column: 1 / -1; padding-bottom: 0; }
    .error { grid-column: 1 / -1; }
    .build { display: inline; margin-left: 1ch; }
  }
`;

const element = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const factor = (speed) => `${speed.toFixed(speed < 10 ? 2 : 1)}×`;

/** Something at `speed` on a scale that ends at `end`. */
function placed(className, property, speed, end, ...children) {
  const node = element("div", className, ...children);
  node.style[property] = `${(speed / end) * 100}%`;
  return node;
}

/** A bar from the left, the line where V8 is, and the figure right of both. */
function speedCell(scenario, speed, end) {
  if (speed === null) return element("td", "none", "not measured yet");
  const scale = element(
    "div",
    "scale",
    placed("track", "width", 1, end),
    placed("fill", "width", speed, end),
    placed("v8", "left", 1, end),
    placed("value", "left", Math.max(speed, 1), end, factor(speed)),
  );
  return element("td", scenario, scale);
}

const scenarioTitle = (scenario, end) =>
  element("th", "", `${scenario} speed`, element("div", "scale", placed("v8-label", "left", 1, end, "JS")));

function tableRow({ program, build, problem, ...speeds }, showBuild, end) {
  const name = element("th", "", program, ...(showBuild ? [element("span", "build", build)] : []));
  name.scope = "row";
  if (speeds.warm !== null) {
    return element("tr", "", name, ...SCENARIOS.map((scenario) => speedCell(scenario, speeds[scenario], end)));
  }
  const reason = element("td", "error", problem);
  reason.colSpan = 2;
  return element("tr", "", name, reason);
}

function table(rows) {
  const columns = element("colgroup", "", element("col", "program"), element("col"), element("col"));
  // One scale for all bars of a table, so that cold and warm can be compared.
  const end = Math.max(1, ...rows.flatMap(({ cold, warm }) => [cold ?? 0, warm ?? 0]));
  const titles = [element("th", "", "Program"), ...SCENARIOS.map((scenario) => scenarioTitle(scenario, end))];
  for (const title of titles) title.scope = "col";
  const showBuild = new Set(rows.map(({ build }) => build)).size > 1;
  const body = rows.map((row) => tableRow(row, showBuild, end));
  return element(
    "table",
    "",
    columns,
    element("thead", "", element("tr", "", ...titles)),
    element("tbody", "", ...body),
  );
}

class BenchmarkSpeeds extends HTMLElement {
  async connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: "open" });
    const content = await this._content();
    this.hidden = content === null;
    if (content) root.replaceChildren(element("style", "", STYLE), content);
  }

  /** The table or a message; null when the view "near-v8" has no program to show. */
  async _content() {
    const view = this.getAttribute("view") ?? "all";
    const { file, rows: toRows } = SERIES[this.getAttribute("series")];
    try {
      const response = await fetch(`${this.getAttribute("results") ?? "./benchmarks/results/"}${file}`, {
        cache: "no-store",
      });
      if (response.status === 404) return view === "near-v8" ? null : element("p", "message", "Not measured yet.");
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = VIEWS[view](toRows(await response.json()));
      return rows.length > 0 ? table(rows) : null;
    } catch (error) {
      return element("p", "message", `The results failed to load: ${error.message}`);
    }
  }
}

customElements.define("benchmark-speeds", BenchmarkSpeeds);
