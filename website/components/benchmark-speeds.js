// <benchmark-speeds series="acorn|octane|npm|small|wasmtime|python" view="near-v8|median" results="./benchmarks/results/">
//
// The homepage's summary of a series: speed of compiled programs relative to V8, the first run and the speed after many
// in one bar. All figures come from the files CI publishes (benchmark-speed-data.js). Without a view it lists every row, a
// failed one with the reason. While no program is near V8, the view "near-v8" has nothing to show and the element is
// `hidden`, so that the page can leave out its group. The visitor chooses which lanes it shows (benchmark-engine.js).
// `results` is the folder of the published files, seen from the page.
import { BAR_STYLE, element, speedBar, speedRange, speedScale } from "./benchmark-bar.js";
import { benchmarkSetup, SETUP_STYLE } from "./benchmark-setup.js";
import {
  comparable,
  groupBy,
  lanesFor,
  loadResults,
  medians,
  missingFrom,
  nearV8,
  SERIES,
} from "./benchmark-speed-data.js";
import { whenChosen } from "./benchmark-engine.js";

const VIEWS = {
  all: (rows) => rows,
  "near-v8": nearV8,
  median: (rows) => medians(comparable([...groupBy(rows, ({ program }) => program).values()])),
};

const STYLE = `
  :host { display: block; color: var(--fg); }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: var(--mono, monospace); font-size: 13px; }
  th, td { padding: 8px 0; text-align: left; font-weight: 400; }
  * + th, * + td { padding-left: 24px; }
  thead th { padding-bottom: 0; }
  .title { color: var(--fg-faint); font-size: 11px; font-weight: 500; letter-spacing: 0.1em; text-transform: uppercase; }
  .better { margin-left: 12px; color: var(--fg-soft); font-size: 12px; }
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
  ${SETUP_STYLE}
  .track { height: 28px; }
  @media (max-width: 640px) {
    table, thead, tbody { display: block; }
    colgroup { display: none; }
    tr { display: block; }
    tr > * { display: block; }
    * + th, * + td { padding-left: 0; }
    thead th.names { display: none; }
    tbody th { padding-bottom: 0; }
    td.build { padding-left: 0; }
    tbody tr:first-child > td { padding-top: 4px; }
  }
`;

const speedCell = (row, range) =>
  row.warm === null ? element("td", "problem", row.problem) : element("td", "", speedBar(row, range));

/** One program with a row for each of its builds. */
function programBody([program, builds], range) {
  const name = element("th", "", program);
  name.scope = "rowgroup";
  name.rowSpan = builds.length;
  const rows = builds.map((row) => element("tr", "", element("td", "build", row.build), speedCell(row, range)));
  rows[0].prepend(name);
  return element("tbody", "", ...rows);
}

function table(rows, { baseline }) {
  const range = speedRange(rows, { baseline });
  const columns = element("colgroup", "", element("col", "program"), element("col", "build"), element("col"));
  const names = element("th", "names", element("span", "title", "Program"));
  names.colSpan = 2;
  const titles = [
    names,
    element(
      "th",
      "",
      element("span", "title", "Speed"),
      element("span", "better", "higher is better"),
      speedScale(range),
    ),
  ];
  for (const title of titles) title.scope = "col";
  const programs = [...groupBy(rows, ({ program }) => program)];
  return element(
    "table",
    "",
    columns,
    element("thead", "", element("tr", "", ...titles)),
    ...programs.map((program) => programBody(program, range)),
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
      const results = await loadResults(folder + file);
      if (!results) return { rows: [] };
      return { rows: rows(results), setup: await benchmarkSetup(this.getAttribute("series"), folder) };
    } catch (error) {
      return { message: `The results failed to load: ${error.message}` };
    }
  }

  _show(content, { rows, setup, message }, choice) {
    const view = this.getAttribute("view") ?? "all";
    if (!rows?.length) return content.replaceChildren(element("p", "message", message ?? "Not measured yet."));
    const measured = lanesFor(choice, rows);
    const shown = VIEWS[view](measured);
    // "near-v8" says nothing about a series that has no program there.
    this.hidden = shown.length === 0 && view === "near-v8" && measured.length > 0;
    const missing = missingFrom(choice, rows) ?? (shown.length === 0 ? "Not measured yet." : null);
    content.replaceChildren(
      ...(shown.length > 0 ? [table(shown, this._series)] : []),
      ...(missing ? [element("p", "message", missing)] : []),
      ...setup,
    );
  }
}

customElements.define("benchmark-speeds", BenchmarkSpeeds);
