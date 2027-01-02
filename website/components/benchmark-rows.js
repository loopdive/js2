// The rows of a speed table, on the benchmark page and on the npm page: a program per row, cold left of warm, the trend
// beside them. A program with a source, a trend or details opens to show them.
//
// A program is { name, note, href, source, details, tests, lanes }. `lanes` are the ways to run it (benchmark-programs.js);
// `details()` and `tests` are nodes: what an open program shows first, and what stands in the column with its tests. A lane
// can have `tests` of its own instead.
import { BAR_STYLE, element, speedBar, speedScale } from "./benchmark-bar.js";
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

const speedColumn = (title, kind, speedOf) => ({
  title,
  kind,
  cell: (lane) => element("td", "", speedBar(kind, speedOf(lane))),
});

const textColumn = (title, name) => ({
  title,
  kind: "size",
  cell: (lane) => element("td", "size", lane[name] ?? "–"),
});

const COLUMNS = {
  cold: speedColumn("Cold", "cold", ({ cold }) => cold),
  warm: speedColumn("Warm", "warm", ({ warm }) => warm),
  compile: textColumn("Compile", "compile"),
  size: textColumn("Size", "size"),
  trend: { title: "Trend", kind: "trend", cell: trendCell },
};

function heading({ title, kind }, note, baseline) {
  const cell = element("th", `head ${kind}`, element("span", "title", title), element("span", "note", note));
  if (kind === "cold" || kind === "warm") cell.append(speedScale(baseline));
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
    parts.append(element("div", "", element("h4", "", "Warm speed over time"), trendChart(lanes)));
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

function laneCells(lane, columns) {
  if (lane.warm !== null || !lane.problem) return columns.map((name) => COLUMNS[name].cell(lane));
  const problem = element("td", "problem", lane.problem);
  problem.colSpan = columns.length;
  return [problem];
}

function programBody(program, columns, { showBuild, showTests }) {
  const rows = program.lanes.map((lane) =>
    element(
      "tr",
      "",
      ...(showTests ? testsCells(program, lane) : []),
      ...(showBuild ? [element("td", "build", lane.build)] : []),
      ...laneCells(lane, columns),
    ),
  );
  rows[0].prepend(nameCell(program));
  const body = element("tbody", "", ...rows);
  const button = body.querySelector("button");
  button?.addEventListener("click", () => {
    const open = button.ariaExpanded === "true";
    button.ariaExpanded = String(!open);
    if (open) body.lastChild.remove();
    else body.append(detailRow(program, columns.length + 1 + Number(showBuild) + Number(showTests)));
  });
  return body;
}

/** What a shadow root needs to show `speedTable`. */
export function tableStyles() {
  const layout = element("link");
  layout.rel = "stylesheet";
  layout.href = new URL("./benchmark-table.css", import.meta.url).href;
  return [element("style", "", BAR_STYLE), layout];
}

/**
 * The table of `programs`. `notes` says in a few words what a column measures, and with `notes.tests` there is a column for
 * the tests. `baseline` names what the speeds are relative to.
 */
export function speedTable({ title = "", programs }, { columns, notes = {}, showBuild = true, baseline = "V8" }) {
  const shown = { showBuild, showTests: notes.tests !== undefined };
  const headings = columns.map((name) => heading(COLUMNS[name], notes[name] ?? "", baseline));
  if (showBuild) headings.unshift(element("th", "head build"));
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
