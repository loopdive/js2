// <benchmark-table section="acorn|octane|npm|small-programs|kernels|wasmtime|eval|overview" columns="speed size trend">
//
// The one form of every section on the benchmark page: a program per row, its first run and its speed after many in
// one bar, the trend beside it. A program with a source or a trend opens to show both. `speed`,
// `compile` and `size` say in a few words what their column measures, `states="off on"` what blue and red stand for where
// that is not the first run and the speed after many.
// The visitor chooses which lanes it shows (benchmark-engine.js).
import { element } from "./benchmark-bar.js";
import { groupsFor, loadSection, medianLanes, RESULTS } from "./benchmark-programs.js";
import { engineNote } from "./benchmark-size-bar.js";
import { speedTable, tableStyles, trendStart } from "./benchmark-rows.js";
import { benchmarkSetup } from "./benchmark-setup.js";
import { missingFrom } from "./benchmark-speed-data.js";
import { whenChosen } from "./benchmark-engine.js";

const OVERVIEW = {
  octane: "Octane",
  npm: "npm packages",
  "small-programs": "Micro benchmarks",
  kernels: "Optimizer on and off",
  wasmtime: "In Wasmtime",
};

/** The other ways to run a program in Wasmtime. Their section compares them with js2. */
const OTHER_RUNTIMES = ["Interpreter", "Engine"];

/** The sections whose bars stay speeds (`states`). They have no runtimes to overlook. */
const ONLY_SPEED = ["kernels"];

/** The median program of every section. */
async function overview(choice) {
  const sections = Object.entries(OVERVIEW).filter(
    ([section]) => choice.bars === "speed" || !ONLY_SPEED.includes(section),
  );
  const programs = await Promise.all(
    sections.map(async ([section, name]) => {
      const lanes = (await medianLanes(section, choice)).filter(({ build }) => !OTHER_RUNTIMES.includes(build));
      if (lanes.length === 0)
        lanes.push({ build: "", warm: null, problem: "No program was measured in every build shown" });
      return { name, note: lanes[0].program ?? "", href: `#${section}`, lanes };
    }),
  );
  return [{ programs }];
}

class BenchmarkTable extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: "open" });
    const content = element("div");
    root.append(...tableStyles(), content);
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
      if (section === "overview") return (await overview(choice)).map((group) => this._table(group, choice));
      const groups = await loadSection(section);
      if (!groups) return [element("p", "message", "Not measured yet.")];
      const shown = groupsFor(choice, groups);
      const lanes = groups.flatMap(({ programs }) => programs.flatMap((program) => program.lanes));
      const missing = missingFrom(choice, lanes);
      return [
        ...shown.map((group) => this._table(group, choice)),
        ...(missing ? [element("p", "message", missing)] : []),
        ...(await benchmarkSetup(section, RESULTS)),
        ...engineNote(lanes, choice.engines),
      ];
    } catch (error) {
      return [element("p", "message", `The results failed to load: ${error.message}`)];
    }
  }

  _table(group, { bars, engines }) {
    const columns = (this.getAttribute("columns") ?? "speed size trend").split(" ");
    const notes = Object.fromEntries(columns.map((name) => [name, this.getAttribute(name) ?? ""]));
    // The trends of a section begin together, those of the overview do not.
    if (this.getAttribute("section") !== "overview") notes.trend = trendStart(group.programs);
    return speedTable(group, { columns, notes, bars, engines, states: this.getAttribute("states")?.split(" ") });
  }
}

customElements.define("benchmark-table", BenchmarkTable);
