// <benchmark-table section="octane|npm|micro|kernels|wasmtime|eval|overview" cold="…" warm="…" extra="…" baseline="V8">
//
// The one form of every section on the benchmark page: a program per row, cold (blue) left of warm (red), the trend
// beside them. All bars share one scale, so the baseline stands at the same place on the whole page and no bar is cut. A program with a
// source or a trend opens to show both. `cold`, `warm` and `extra` say in a few words what the column measures.
import { loadSection, medianLanes } from "./benchmark-programs.js";
import { date, sparkline, trendChart } from "./benchmark-trend.js";

/** Where the baseline stands in a bar, and how often the speed doubles between it and the end of the bar. */
const BASELINE = 0.36;
const DOUBLINGS = 6;
const MARKS = [4, 16];

/** Up to the baseline the bar is proportional to the speed, beyond it every doubling adds the same length. */
const barLength = (speed) =>
  speed <= 1 ? speed * BASELINE : BASELINE + (Math.log2(speed) / DOUBLINGS) * (1 - BASELINE);
const percent = (share) => `${(Math.min(share, 1) * 100).toFixed(2)}%`;

const element = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
};

const factor = (speed) => `${speed.toFixed(speed < 10 ? 2 : 1)}×`;

function bar(kind, speed) {
  const track = element("div", `track ${kind}`);
  if (speed !== null) {
    const fill = element("div", "fill");
    fill.style.width = percent(barLength(speed));
    track.append(fill);
  }
  const value = element("span", speed === null ? "value none" : "value", speed === null ? "–" : factor(speed));
  if (speed === null) value.title = "Not measured yet";
  return element("td", `speed ${kind}`, element("div", "bar", track, value));
}

function trendCell({ trend }) {
  if (!trend || trend.length < 2) return element("td", "trend", "");
  const change = (trend.at(-1).speed / trend[0].speed - 1) * 100;
  const direction = change > 5 ? "faster" : change < -5 ? "slower" : "same";
  const rounded = Math.round(change);
  const text = `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded)}%`;
  return element(
    "td",
    "trend",
    element("div", "history", sparkline(trend), element("span", `change ${direction}`, text)),
  );
}

const COLUMNS = {
  cold: { title: "Cold", cell: (lane) => bar("cold", lane.cold) },
  warm: { title: "Warm", cell: (lane) => bar("warm", lane.warm) },
  prepared: { title: "Prepared", cell: (lane) => bar("warm", lane.prepared) },
  size: { title: "Size", cell: (lane) => element("td", "size", lane.extra ?? "–") },
  trend: { title: "Trend", cell: trendCell },
};

function heading(name, note, baseline) {
  const isSpeed = name !== "size" && name !== "trend";
  const cell = element(
    "th",
    `head ${name}`,
    element("span", "title", COLUMNS[name].title),
    element("span", "note", note),
  );
  if (isSpeed) {
    const scale = element("div", "scale");
    for (const [speed, label] of [[1, baseline], ...MARKS.map((mark) => [mark, `${mark}×`])]) {
      const mark = element("span", speed === 1 ? "" : "mark", label);
      mark.style.left = percent(barLength(speed));
      scale.append(mark);
    }
    cell.append(element("div", "bar", scale, element("span")));
  }
  cell.scope = "col";
  return cell;
}

function detail(program, columnCount) {
  const cell = element("td", "detail");
  cell.colSpan = columnCount;
  const parts = element("div", "parts");
  cell.append(parts);
  const lanes = program.lanes.filter(({ trend }) => trend?.length > 1);
  if (program.source) {
    const code = element("pre", "", "Loading…");
    program.source().then(
      (source) => (code.textContent = source),
      (error) => (code.textContent = `The source failed to load: ${error.message}`),
    );
    parts.append(element("div", "", element("h4", "", "Source"), code));
  }
  if (lanes.length > 0) {
    parts.append(element("div", "", element("h4", "", "Warm speed over time"), trendChart(lanes)));
  }
  return element("tr", "detail-row", cell);
}

function nameCell(program) {
  const canOpen = program.source || program.lanes.some(({ trend }) => trend?.length > 1);
  let name = program.name;
  if (program.href) {
    name = element("a", "", program.name);
    name.href = program.href;
  } else if (canOpen) {
    name = element("button", "", program.name);
    name.type = "button";
    name.ariaExpanded = "false";
  }
  const cell = element("th", "program", name, program.note ? element("span", "note", program.note) : null);
  cell.scope = "rowgroup";
  cell.rowSpan = program.lanes.length;
  return cell;
}

function programBody(program, columns, showLabel) {
  const body = element("tbody", "");
  program.lanes.forEach((lane, index) => {
    const row = element("tr", "", index === 0 ? nameCell(program) : null);
    if (showLabel) row.append(element("td", "label", lane.label ?? ""));
    if (lane.warm === null && lane.problem) {
      const problem = element("td", "problem", lane.problem);
      problem.colSpan = columns.length;
      row.append(problem);
    } else row.append(...columns.map((name) => COLUMNS[name].cell(lane)));
    body.append(row);
  });
  const button = body.querySelector("button");
  button?.addEventListener("click", () => {
    const open = button.ariaExpanded === "true";
    button.ariaExpanded = String(!open);
    if (open) body.querySelector(".detail-row").remove();
    else body.append(detail(program, columns.length + 1 + (showLabel ? 1 : 0)));
  });
  return body;
}

const OVERVIEW = [
  ["octane", "Octane", "programs"],
  ["npm", "npm packages", "packages"],
  ["micro", "Micro benchmarks", "programs"],
  ["kernels", "Optimizer on and off", "programs"],
  ["wasmtime", "In Wasmtime", "programs"],
];

async function overview() {
  const programs = await Promise.all(
    OVERVIEW.map(async ([section, name, unit]) => {
      const all = await medianLanes(section);
      const lanes = all?.filter(({ label }) => label !== "Interpreter" && label !== "Engine");
      const missing = [{ label: "", warm: null, cold: null, problem: "Not measured yet" }];
      const count = lanes && Math.max(...lanes.map((lane) => lane.count));
      const note = count ? `Median of ${count} ${unit}` : null;
      return { name, note, href: `#${section}`, lanes: lanes ?? missing };
    }),
  );
  // An overview row links to its section; it does not open.
  return [{ programs }];
}

class BenchmarkTable extends HTMLElement {
  async connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: "open" });
    const style = element("link");
    style.rel = "stylesheet";
    style.href = new URL("./benchmark-table.css", import.meta.url).href;
    root.append(style);
    try {
      const section = this.getAttribute("section");
      const groups = await (section === "overview" ? overview() : loadSection(section));
      root.append(
        ...(groups ? groups.map((group) => this._group(group)) : [element("p", "message", "Not measured yet.")]),
      );
    } catch (error) {
      root.append(element("p", "message", `The results failed to load: ${error.message}`));
    }
  }

  _group({ title, programs }) {
    const columns = (this.getAttribute("columns") ?? "cold warm trend").split(" ");
    const showLabel = !this.hasAttribute("no-builds");
    const since = Math.min(...programs.flatMap(({ lanes }) => lanes.flatMap(({ trend }) => trend?.[0]?.time ?? [])));
    const notes = {
      trend: this.getAttribute("section") !== "overview" && since < Infinity ? `since ${date(since)}` : "",
    };
    const headings = columns.map((name) =>
      heading(name, this.getAttribute(name) ?? notes[name] ?? "", this.getAttribute("baseline") ?? "V8"),
    );
    const first = element("th", "head program", title ?? "");
    const label = showLabel ? element("th", "head label", "") : null;
    const table = element(
      "table",
      `columns-${columns.length}${showLabel ? " builds" : ""}`,
      element("thead", "", element("tr", "", first, label, ...headings)),
      ...programs.map((program) => programBody(program, columns, showLabel)),
    );
    return table;
  }
}

customElements.define("benchmark-table", BenchmarkTable);
