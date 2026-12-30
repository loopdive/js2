// <benchmark-table section="acorn|octane|npm|small-programs|kernels|wasmtime|eval|overview" columns="cold warm trend">
//
// The one form of every section on the benchmark page: a program per row, cold left of warm, the trend beside them. A
// program with a source or a trend opens to show both. `cold`, `warm`, `compile` and `size` say in a few words what their
// column measures, `no-builds` leaves out the column with the js2 build.
// <benchmark-targets> chooses which lanes it shows.
import { BAR_STYLE, element, speedBar, speedScale } from "./benchmark-bar.js";
import { groupsFor, loadSection, medianLanes } from "./benchmark-programs.js";
import { lacksChosen, notMeasured } from "./benchmark-speed-data.js";
import { whenChosen } from "./benchmark-targets.js";
import { date, sparkline, trendChart } from "./benchmark-trend.js";

const hasTrend = ({ trend }) => trend?.length > 1;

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

function heading(name, note) {
  const { title, kind } = COLUMNS[name];
  const cell = element("th", `head ${kind}`, element("span", "title", title), element("span", "note", note));
  if (kind === "cold" || kind === "warm") cell.append(speedScale("V8"));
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
  const parts = element("div", "parts");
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
function programName({ name, href, source, lanes }) {
  if (href) {
    const link = element("a", "", name);
    link.href = href;
    return link;
  }
  if (!source && !lanes.some(hasTrend)) return name;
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

function laneCells(lane, columns) {
  if (lane.warm !== null || !lane.problem) return columns.map((name) => COLUMNS[name].cell(lane));
  const problem = element("td", "problem", lane.problem);
  problem.colSpan = columns.length;
  return [problem];
}

function programBody(program, columns, showBuild) {
  const rows = program.lanes.map((lane) =>
    element("tr", "", ...(showBuild ? [element("td", "build", lane.build)] : []), ...laneCells(lane, columns)),
  );
  rows[0].prepend(nameCell(program));
  const body = element("tbody", "", ...rows);
  const button = body.querySelector("button");
  button?.addEventListener("click", () => {
    const open = button.ariaExpanded === "true";
    button.ariaExpanded = String(!open);
    if (open) body.lastChild.remove();
    else body.append(detailRow(program, columns.length + (showBuild ? 2 : 1)));
  });
  return body;
}

const OVERVIEW = {
  octane: "Octane",
  npm: "npm packages",
  "small-programs": "Micro benchmarks",
  kernels: "Optimizer on and off",
  wasmtime: "In Wasmtime",
};

/** The other ways to run a program in Wasmtime. Their section compares them with js2. */
const OTHER_RUNTIMES = ["Interpreter", "Engine"];

/** The median program of every section. */
async function overview(choice) {
  const programs = await Promise.all(
    Object.entries(OVERVIEW).map(async ([section, name]) => {
      const lanes = (await medianLanes(section, choice)).filter(({ build }) => !OTHER_RUNTIMES.includes(build));
      if (lanes.length === 0) lanes.push({ build: "", warm: null, problem: notMeasured(choice) });
      return { name, note: lanes[0].program ?? "", href: `#${section}`, lanes };
    }),
  );
  return [{ programs }];
}

class BenchmarkTable extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: "open" });
    const layout = element("link");
    layout.rel = "stylesheet";
    layout.href = new URL("./benchmark-table.css", import.meta.url).href;
    const content = element("div");
    root.append(element("style", "", BAR_STYLE), layout, content);
    let latest;
    whenChosen(async (choice) => {
      latest = choice;
      const parts = await this._content(choice);
      // Another choice may have been made while the results loaded.
      if (latest === choice) content.replaceChildren(...parts);
    });
  }

  async _content(choice) {
    const section = this.getAttribute("section");
    try {
      if (section === "overview") return (await overview(choice)).map((group) => this._table(group));
      const groups = await loadSection(section);
      if (!groups) return [element("p", "message", "Not measured yet.")];
      const shown = groupsFor(choice, groups);
      const lanes = groups.flatMap(({ programs }) => programs.flatMap((program) => program.lanes));
      const missing = lacksChosen(choice, lanes) ? [element("p", "message", `${notMeasured(choice)}.`)] : [];
      return [...shown.map((group) => this._table(group)), ...missing];
    } catch (error) {
      return [element("p", "message", `The results failed to load: ${error.message}`)];
    }
  }

  _table({ title = "", programs }) {
    const columns = (this.getAttribute("columns") ?? "cold warm trend").split(" ");
    const showBuild = !this.hasAttribute("no-builds");
    const headings = columns.map((name) => heading(name, this._note(name, programs)));
    if (showBuild) headings.unshift(element("th", "head build"));
    return element(
      "table",
      "",
      element("thead", "", element("tr", "", element("th", "head program", title), ...headings)),
      ...programs.map((program) => programBody(program, columns, showBuild)),
    );
  }

  /** What a column measures. The trends of a section begin together, those of the overview do not. */
  _note(name, programs) {
    if (name !== "trend" || this.getAttribute("section") === "overview") return this.getAttribute(name) ?? "";
    const starts = programs.flatMap(({ lanes }) => lanes.filter(hasTrend).map(({ trend }) => trend[0].time));
    return starts.length > 0 ? `since ${date(Math.min(...starts))}` : "not recorded yet";
  }
}

customElements.define("benchmark-table", BenchmarkTable);
