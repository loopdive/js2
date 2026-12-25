// <benchmark-speeds series="acorn|octane|npm|small|wasmtime" view="all|near-v8|median" results="./benchmarks/results/">
//
// Speed of compiled programs relative to V8, warm beside cold. All figures come from the files CI publishes
// (benchmark-speed-data.js); a program that does not run is listed with the reason. While no program is near V8, the
// view "near-v8" has nothing to show and the element is `hidden`, so that the page can leave out its group.
import { allRows, medians, nearV8, SERIES } from "./benchmark-speed-data.js";

const VIEWS = { all: allRows, "near-v8": nearV8, median: medians };

/** The bars end at twice V8's speed. A faster program fills the bar and its number says by how much. */
const BAR_END = 2;

const STYLE = `
  :host { display: block; color: var(--fg, #fff); }
  table { width: 100%; border-collapse: collapse; font-size: 14px; table-layout: fixed; }
  th, td { padding: 9px 0; border-bottom: 1px solid var(--line, rgba(255, 255, 255, 0.12)); text-align: left; font-weight: 400; }
  * + th, * + td { padding-left: 24px; }
  thead th { color: var(--fg-faint, rgba(255, 255, 255, 0.46)); font-size: 12px; }
  col.program { width: 30%; }
  .build, .none, .error { color: var(--fg-faint, rgba(255, 255, 255, 0.46)); }
  .build { display: block; font-size: 12px; }
  .error { overflow-wrap: anywhere; font-size: 12px; }
  .speed { display: grid; grid-template-columns: 1fr 6ch; align-items: center; gap: 12px; }
  .value { font-family: var(--mono, monospace); font-size: 13px; text-align: right; }
  .track { position: relative; height: 10px; background: var(--surface, rgba(255, 255, 255, 0.05)); }
  .fill { height: 100%; background: rgba(255, 255, 255, 0.8); }
  .track::after { content: ""; position: absolute; top: -4px; bottom: -4px; left: ${100 / BAR_END}%; width: 1px; background: var(--fg, #fff); }
  .message { margin: 0; color: var(--fg-faint, rgba(255, 255, 255, 0.46)); font-size: 14px; line-height: 1.6; }
  @media (max-width: 640px) {
    * + th, * + td { padding-left: 14px; }
    .speed { grid-template-columns: 1fr; gap: 6px; }
    .value { text-align: left; }
  }
`;

const element = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const factor = (speed) => `${speed.toFixed(speed < 10 ? 2 : 1)}×`;

function speedCell(speed) {
  if (speed === null) return element("td", "none", "not measured yet");
  const fill = element("div", "fill");
  fill.style.width = `${(Math.min(speed, BAR_END) / BAR_END) * 100}%`;
  return element(
    "td",
    "",
    element("div", "speed", element("div", "track", fill), element("span", "value", factor(speed))),
  );
}

function tableRow({ program, build, warm, cold, problem }, showBuild) {
  const name = element("th", "", program, ...(showBuild ? [element("span", "build", build)] : []));
  name.scope = "row";
  if (warm !== null) return element("tr", "", name, speedCell(warm), speedCell(cold));
  const reason = element("td", "error", problem);
  reason.colSpan = 2;
  return element("tr", "", name, reason);
}

function table(rows) {
  const columns = element("colgroup", "", element("col", "program"), element("col"), element("col"));
  const titles = ["Program", "Warm, V8 = 1×", "Cold, V8 = 1×"].map((title) => element("th", "", title));
  for (const title of titles) title.scope = "col";
  const showBuild = new Set(rows.map(({ build }) => build)).size > 1;
  const body = rows.map((row) => tableRow(row, showBuild));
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
