// <benchmark-speeds series="acorn|octane|npm|small|wasmtime" view="near-v8|median">
//
// The homepage's summary of a series: speed of compiled programs relative to V8, cold beside warm. All figures come from
// the files CI publishes (benchmark-speed-data.js). Without a view it lists every row, a failed one with the reason. While no program is near V8, the view "near-v8" has nothing to show
// and the element is `hidden`, so that the page can leave out its group.
import { BAR_STYLE, element, speedBar, speedScale } from "./benchmark-bar.js";
import { medians, nearV8, SERIES } from "./benchmark-speed-data.js";

const VIEWS = { all: (rows) => rows, "near-v8": nearV8, median: medians };

const SCENARIOS = ["cold", "warm"];

const STYLE = `
  :host { display: block; color: var(--fg); }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: var(--mono, monospace); font-size: 13px; }
  th, td { padding: 8px 0; text-align: left; font-weight: 400; }
  * + th, * + td { padding-left: 24px; }
  thead th { padding-bottom: 0; }
  .title { color: var(--fg-faint); font-size: 11px; font-weight: 500; letter-spacing: 0.1em; text-transform: uppercase; }
  tbody th { color: var(--fg-soft); overflow-wrap: anywhere; }
  col.program { width: 24%; }
  .build { display: block; font-size: 11px; color: var(--fg-faint); }
  .problem { color: var(--fg-faint); font-size: 12px; overflow-wrap: anywhere; }
  .message { margin: 0; color: var(--fg-faint); font-size: 14px; line-height: 1.6; }
  ${BAR_STYLE}
  .track { height: 28px; }
  @media (max-width: 640px) {
    table, thead, tbody { display: block; }
    tr { display: grid; grid-template-columns: 1fr 1fr; column-gap: 14px; }
    * + th, * + td { padding-left: 0; }
    thead th:first-child { display: none; }
    .problem { grid-column: 1 / -1; }
    tbody th { grid-column: 1 / -1; padding-bottom: 0; }
    .build { display: inline; margin-left: 1ch; }
  }
`;

const scenarioTitle = (scenario) => element("th", "", element("span", "title", `${scenario} speed`), speedScale("JS"));

function tableRow({ program, build, problem, ...speeds }, showBuild) {
  const name = element("th", "", program, ...(showBuild ? [element("span", "build", build)] : []));
  name.scope = "row";
  if (speeds.warm !== null) {
    return element("tr", "", name, ...SCENARIOS.map((kind) => element("td", "", speedBar(kind, speeds[kind]))));
  }
  const reason = element("td", "problem", problem);
  reason.colSpan = SCENARIOS.length;
  return element("tr", "", name, reason);
}

function table(rows) {
  const columns = element("colgroup", "", element("col", "program"), element("col"), element("col"));
  const titles = [element("th", "", element("span", "title", "Program")), ...SCENARIOS.map(scenarioTitle)];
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
      const response = await fetch(`./benchmarks/results/${file}`, { cache: "no-store" });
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
