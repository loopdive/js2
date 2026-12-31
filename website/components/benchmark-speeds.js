// <benchmark-speeds series="acorn|octane|npm|small|wasmtime|python" view="near-v8|median" results="./benchmarks/results/">
//
// The homepage's summary of a series: speed of compiled programs relative to V8, cold beside warm. All figures come from
// the files CI publishes (benchmark-speed-data.js). Without a view it lists every row, a failed one with the reason. While
// no program is near V8, the view "near-v8" has nothing to show and the element is `hidden`, so that the page can leave
// out its group. <benchmark-targets> chooses which lanes it shows, except of a series that always shows all. `results`
// is the folder of the published files, seen from the page.
import { BAR_STYLE, element, speedBar, speedScale } from "./benchmark-bar.js";
import {
  comparable,
  groupBy,
  lacksChosen,
  lanesFor,
  medians,
  nearV8,
  notMeasured,
  SERIES,
} from "./benchmark-speed-data.js";
import { whenChosen } from "./benchmark-targets.js";

const VIEWS = {
  all: (rows) => rows,
  "near-v8": nearV8,
  median: (rows) => medians(comparable([...groupBy(rows, ({ program }) => program).values()])),
};

const SCENARIOS = ["cold", "warm"];

const STYLE = `
  :host { display: block; color: var(--fg); }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: var(--mono, monospace); font-size: 13px; }
  th, td { padding: 8px 0; text-align: left; font-weight: 400; }
  * + th, * + td { padding-left: 24px; }
  thead th { padding-bottom: 0; }
  .title { color: var(--fg-faint); font-size: 11px; font-weight: 500; letter-spacing: 0.1em; text-transform: uppercase; }
  tbody th { color: var(--fg-soft); line-height: 20px; overflow-wrap: anywhere; vertical-align: top; }
  tbody > tr > * { padding-top: 4px; padding-bottom: 4px; }
  tbody tr:first-child > * { padding-top: 14px; }
  tbody tr:first-child > th { padding-top: 18px; }
  col.program { width: 17%; }
  col.build { width: 15%; }
  td.build { padding-left: 24px; font-size: 12px; color: var(--fg-faint); }
  .problem { color: var(--fg-faint); font-size: 12px; overflow-wrap: anywhere; }
  .message { margin: 0; color: var(--fg-faint); font-size: 14px; line-height: 1.6; }
  ${BAR_STYLE}
  .track { height: 28px; }
  @media (max-width: 640px) {
    table, thead, tbody { display: block; }
    colgroup { display: none; }
    tr { display: grid; grid-template-columns: 1fr 1fr; column-gap: 14px; }
    * + th, * + td { padding-left: 0; }
    thead th.names { display: none; }
    :host([series="python"]) .scale span:first-child { transform: translateX(-75%); }
    .problem { grid-column: 1 / -1; }
    tbody th { grid-column: 1 / -1; padding-bottom: 0; }
    td.build { grid-column: 1 / -1; padding-left: 0; }
    tbody tr:first-child > td { padding-top: 4px; }
  }
`;

const scenarioTitle = (scenario, baseline) =>
  element("th", "", element("span", "title", `${scenario} speed`), speedScale(baseline));

function speedCells({ problem, ...speeds }) {
  if (speeds.warm !== null) return SCENARIOS.map((kind) => element("td", "", speedBar(kind, speeds[kind])));
  const reason = element("td", "problem", problem);
  reason.colSpan = SCENARIOS.length;
  return [reason];
}

/** One program with a row for each of its builds. */
function programBody([program, builds]) {
  const name = element("th", "", program);
  name.scope = "rowgroup";
  name.rowSpan = builds.length;
  const rows = builds.map((row) => element("tr", "", element("td", "build", row.build), ...speedCells(row)));
  rows[0].prepend(name);
  return element("tbody", "", ...rows);
}

function table(rows, baseline) {
  const columns = element("colgroup", "", element("col", "program"), element("col", "build"));
  columns.append(...SCENARIOS.map(() => element("col")));
  const names = element("th", "names", element("span", "title", "Program"));
  names.colSpan = 2;
  const titles = [names, ...SCENARIOS.map((scenario) => scenarioTitle(scenario, baseline))];
  for (const title of titles) title.scope = "col";
  const programs = [...groupBy(rows, ({ program }) => program)];
  return element(
    "table",
    "",
    columns,
    element("thead", "", element("tr", "", ...titles)),
    ...programs.map(programBody),
  );
}

class BenchmarkSpeeds extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const content = element("div");
    this.attachShadow({ mode: "open" }).append(element("style", "", STYLE), content);
    const loaded = this._load();
    whenChosen(async (choice) => this._show(content, await loaded, choice));
  }

  get _series() {
    return SERIES[this.getAttribute("series")];
  }

  /** The rows, or a message in their place. */
  async _load() {
    const { file, rows } = this._series;
    const folder = this.getAttribute("results") ?? "./benchmarks/results/";
    try {
      const response = await fetch(folder + file, { cache: "no-store" });
      if (response.status === 404) return { rows: [] };
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { rows: rows(await response.json()) };
    } catch (error) {
      return { message: `The results failed to load: ${error.message}` };
    }
  }

  _show(content, { rows, message }, choice) {
    const view = this.getAttribute("view") ?? "all";
    if (!rows?.length) return content.replaceChildren(element("p", "message", message ?? "Not measured yet."));
    const { baseline = "JS", showsAll = false } = this._series;
    const measured = showsAll ? rows : lanesFor(choice, rows);
    const shown = VIEWS[view](measured);
    // "near-v8" says nothing about a series that has no program there.
    this.hidden = shown.length === 0 && view === "near-v8" && measured.length > 0;
    const lacking = !showsAll && (shown.length === 0 || lacksChosen(choice, rows));
    content.replaceChildren(
      ...(shown.length > 0 ? [table(shown, baseline)] : []),
      ...(lacking ? [element("p", "message", `${notMeasured(choice)}.`)] : []),
    );
  }
}

customElements.define("benchmark-speeds", BenchmarkSpeeds);
