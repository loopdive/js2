// The rows of a speed table, on the benchmark page and on the npm page: a program per row, its first run and its
// speed after many in one bar or as runtimes (benchmark-chart.js), the trend beside it. A program with a source, a trend or details opens to show them.
//
// A program is { name, note, href, source, details, tests, lanes }. `lanes` are the ways to run it (benchmark-programs.js);
// `details()` and `tests` are nodes: what an open program shows first, and what stands in the column with its tests. A lane
// can have `tests` of its own instead.
import { element } from "./benchmark-bar.js";
import { CHART_STYLE, chartsOf } from "./benchmark-chart.js";
import { PROBLEM_STYLE, problemNote } from "./benchmark-problem.js";
import { SETUP_STYLE } from "./benchmark-setup.js";
import { date, sparkline, trendChart } from "./benchmark-trend.js";

export const hasTrend = ({ trend }) => trend?.length > 1;

/** The shape of a history and its change since the first run. Less than 5 % is noise. */
function trendCell(lane) {
  if (!hasTrend(lane)) return element("td", "trend");
  const { trend } = lane;
  const change = Math.round((trend.at(-1).speed / trend[0].speed - 1) * 100);
  const direction = change > 5 ? "faster" : change < -5 ? "slower" : "same";
  const text = `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change)}%`;
  return element(
    "td",
    "trend",
    element("div", "history", sparkline(trend), element("span", `change ${direction}`, text)),
  );
}

/** A column with a figure. */
const costColumn = (title, name) => ({
  title,
  better: "lower",
  kind: "cost",
  cell: (lane) => element("td", "cost", lane[name] ?? "–"),
});

/** A column whose chart draws the bars. */
const chartColumn = (name) => ({ kind: name, cell: (lane, bars) => element("td", name, bars[name](lane)) });

const COLUMNS = {
  speed: chartColumn("speed"),
  compile: costColumn("Compile", "compile"),
  size: chartColumn("size"),
  trend: { title: "Trend", kind: "trend", better: "higher", cell: trendCell },
};

/** `better` says whether the higher or the lower figure of a column is the better one. The heading of the bars says its own. */
function heading({ title, kind, better }, note, ...more) {
  const notes = [note, better && `${better} is better`].filter(Boolean).join(" · ");
  const cell = element("th", `head ${kind}`, element("span", "title", title), element("span", "note", notes), ...more);
  cell.scope = "col";
  return cell;
}

/** The source of a program, filled in once it has loaded. */
function sourceCode(program) {
  const code = element("pre", "", "Loading…");
  program.source().then(
    (source) => (code.textContent = source),
    (error) => (code.textContent = `The source failed to load: ${error.message}`),
  );
  return code;
}

function detailRow(program, columnCount) {
  const parts = element("div", "parts", ...(program.details ? [program.details()] : []));
  if (program.source) parts.append(element("div", "", element("h4", "", "Source"), sourceCode(program)));
  const lanes = program.lanes.filter(hasTrend);
  if (lanes.length > 0) {
    parts.append(element("div", "", element("h4", "", "Warm speed over time, higher is better"), trendChart(lanes)));
  }
  const cell = element("td", "detail", parts);
  cell.colSpan = columnCount;
  return element("tr", "detail-row", cell);
}

/** An overview row links to its section, a program with something to show opens. */
function programName({ name, href, source, details, lanes }) {
  if (href) {
    const link = element("a", "", name);
    link.href = href;
    return link;
  }
  if (!source && !details && !lanes.some(hasTrend)) return name;
  const button = element("button", "", name);
  button.type = "button";
  button.ariaExpanded = "false";
  return button;
}

function nameCell(program) {
  const cell = element("th", "program", programName(program));
  if (program.note) cell.append(element("span", "note", program.note));
  cell.scope = "rowgroup";
  cell.rowSpan = program.lanes.length;
  return cell;
}

/** The cells with tests in the row of a lane: its own, or in the first row those of the program. */
function testsCells(program, lane) {
  if (lane.tests) return [element("td", "tests of-build", lane.tests)];
  if (lane !== program.lanes[0]) return [];
  const cell = element("td", "tests", program.tests);
  cell.rowSpan = program.lanes.length;
  return [cell];
}

function laneCells(lane, columns, bars) {
  if (lane.warm !== null || !lane.problem) return columns.map((name) => COLUMNS[name].cell(lane, bars));
  const problem = element("td", "problem", problemNote(lane));
  problem.colSpan = columns.length;
  return [problem];
}

function programBody(program, columns, { showTests, charts }) {
  const bars = Object.fromEntries(Object.entries(charts).map(([name, chart]) => [name, chart.barsOf(program.lanes)]));
  const rows = program.lanes.map((lane) =>
    element(
      "tr",
      "",
      ...(showTests ? testsCells(program, lane) : []),
      element("td", "build", lane.build),
      ...laneCells(lane, columns, bars),
    ),
  );
  rows[0].prepend(nameCell(program));
  const body = element("tbody", "", ...rows);
  const button = body.querySelector("button");
  button?.addEventListener("click", () => {
    const open = button.ariaExpanded === "true";
    button.ariaExpanded = String(!open);
    if (open) body.lastChild.remove();
    else body.append(detailRow(program, columns.length + 2 + Number(showTests)));
  });
  return body;
}

/** What a shadow root needs to show `speedTable`. */
export function tableStyles() {
  const layout = element("link");
  layout.rel = "stylesheet";
  layout.href = new URL("./benchmark-table.css", import.meta.url).href;
  return [element("style", "", CHART_STYLE + SETUP_STYLE + PROBLEM_STYLE), layout];
}

/**
 * The table of `programs`. `notes` says in a few words what a column measures, and with `notes.tests` there is a column for
 * the tests. `options` are those of `chartsOf`. Without any size there is no column for it.
 */
export function speedTable({ title = "", programs }, { columns: wanted, notes = {}, ...options }) {
  const lanes = programs.flatMap((program) => program.lanes);
  const charts = chartsOf(lanes, options);
  const columns = wanted.filter((name) => name !== "size" || charts.size);
  const shown = { showTests: notes.tests !== undefined, charts };
  const headings = columns.map((name) => {
    const chart = charts[name];
    return chart
      ? heading({ ...COLUMNS[name], title: chart.title }, notes[name], chart.heading())
      : heading(COLUMNS[name], notes[name]);
  });
  headings.unshift(element("th", "head build"));
  if (shown.showTests) headings.unshift(heading({ title: "Tests", kind: "tests" }, notes.tests));
  return element(
    "table",
    "",
    element("thead", "", element("tr", "", element("th", "head program", title), ...headings)),
    ...programs.map((program) => programBody(program, columns, shown)),
  );
}

/** Since when a trend is recorded, for programs whose trends begin together. */
export function trendStart(programs) {
  const starts = programs.flatMap(({ lanes }) => lanes.filter(hasTrend).map(({ trend }) => trend[0].time));
  return starts.length > 0 ? `since ${date(Math.min(...starts))}` : "not recorded yet";
}
