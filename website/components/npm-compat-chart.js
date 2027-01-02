// <npm-compat-chart src="npm-compat.json" history-src="npm-compat-history.json" parents-src="npm-package-parents.json">
// <npm-compat-chart … view="summary" limit="8">
//
// The tested npm packages in the form of the benchmark page: a package per row, and a line for each build
// with its first run and its speed after many relative to V8. A package opens to show the results behind the figures. The
// visitor chooses the order (`?sort=warm|cold`), the results to list (`?compile=no`, `?tests=own-fail`) and the latest
// ECMAScript edition that a package may need.
// The view "summary" is for the homepage: the totals, and the most popular packages that are tested with their own tests.
import { element } from "./benchmark-bar.js";
import { sizeButtons, whenChosen } from "./benchmark-engine.js";
import { npmSetup } from "./benchmark-setup.js";
import { engineNote } from "./benchmark-size-bar.js";
import { speedTable, tableStyles, trendStart } from "./benchmark-rows.js";
import { ALL, lanesFor } from "./benchmark-speed-data.js";
import { CHOICE_STYLE, choiceButtons } from "./choice-buttons.js";
import {
  EDITIONS,
  hasScore,
  loadReport,
  measuredSummary,
  ordered,
  ownTests,
  RESULTS,
  totals,
  withinEdition,
  withResults,
} from "./npm-compat-data.js";
import { packageDetails, testResults } from "./npm-compat-details.js";

const STYLE = `
  .totals { display: flex; flex-wrap: wrap; gap: 28px 64px; margin: 0 0 44px; }
  .totals div { display: flex; flex-direction: column-reverse; justify-content: flex-end; max-width: 210px; }
  .totals dd { margin: 0 0 6px; font-size: 30px; font-weight: 650; letter-spacing: -0.03em; }
  .totals dd span { color: var(--fg-faint); font-weight: 400; }
  .totals dt { font-size: 14px; line-height: 1.45; color: var(--fg-soft); }
  .controls { display: flex; flex-wrap: wrap; gap: 20px 48px; align-items: center; margin-bottom: 36px; }
  .edition { display: flex; flex: 1; flex-wrap: wrap; gap: 8px 16px; align-items: center; font-size: 14px; color: var(--fg-soft); }
  .edition output { min-width: 11ch; color: var(--fg); }
  .edition input[type="range"] { flex: 1; min-width: 160px; max-width: 360px; accent-color: #fff; cursor: pointer; }
  ${CHOICE_STYLE}
`;

const resultLabels = (results) => ({
  all: "All",
  ...Object.fromEntries(Object.entries(results).map(([value, { label }]) => [value, label])),
});

/** What the visitor chooses with buttons, by its name in the address. The first value of each is the default. */
const CHOICES = {
  sort: { name: "Sort by", labels: { popular: "Popularity", warm: "Warm speed", cold: "Cold speed" } },
  compile: { name: "Compiles", labels: resultLabels(RESULTS.compile) },
  tests: { name: "Tests", labels: resultLabels(RESULTS.tests) },
};

const NOTES = {
  tests: "own tests passed, unless noted",
  speed: "first call in a new process, and after many",
  size: "package with the calls",
};

function choiceIn(choice) {
  const { labels } = CHOICES[choice];
  const value = new URL(location.href).searchParams.get(choice);
  return Object.hasOwn(labels, value ?? "") ? value : Object.keys(labels)[0];
}

/** Keeps a choice in the address, where the default is left out. */
function keep(choice, value) {
  const url = new URL(location.href);
  if (value === Object.keys(CHOICES[choice].labels)[0]) url.searchParams.delete(choice);
  else url.searchParams.set(choice, value);
  history.replaceState(history.state, "", url.href);
}

/** The buttons of every choice. */
const choices = (changed) =>
  Object.entries(CHOICES).map(([choice, { name, labels }]) => {
    const buttons = choiceButtons({ name, labels }, (value) => {
      keep(choice, value);
      buttons.show(value);
      changed();
    });
    buttons.show(choiceIn(choice));
    return buttons.group;
  });

const rowOf = (program) => ({
  ...program,
  ...testResults(program),
  details: () => packageDetails(program),
});

function totalsList(programs) {
  const figures = totals(programs).map(({ count, of, label }) =>
    element("div", "", element("dt", "", label), element("dd", "", `${count} `, element("span", "", `of ${of}`))),
  );
  return element("dl", "totals", ...figures);
}

/** The slider for the latest edition a package may need. `limit` is an index of EDITIONS, or one more for all of them. */
function editionFilter(filter, changed) {
  const slider = element("input");
  slider.type = "range";
  slider.max = String(EDITIONS.length);
  slider.value = String(filter.limit);
  const chosen = element("output");
  const label = element("label", "", "Needs at most");
  slider.id = label.htmlFor = "edition";
  const unknown = element("input");
  unknown.type = "checkbox";
  unknown.checked = filter.withUnknown;
  const show = () => {
    const edition = EDITIONS[filter.limit];
    chosen.textContent = edition === undefined ? "any edition" : typeof edition === "number" ? `ES${edition}` : edition;
    slider.setAttribute("aria-valuetext", chosen.textContent);
  };
  slider.addEventListener("input", () => {
    filter.limit = Number(slider.value);
    show();
    changed();
  });
  unknown.addEventListener("change", () => {
    filter.withUnknown = unknown.checked;
    changed();
  });
  show();
  return element("div", "edition", label, slider, chosen, element("label", "", unknown, " or unknown"));
}

/** Resolves when `node` comes near the visible part of the page. */
const near = (node) =>
  new Promise((resolve) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
        observer.disconnect();
        resolve();
      },
      { rootMargin: "1000px" },
    );
    observer.observe(node);
  });

class NpmCompatChart extends HTMLElement {
  async connectedCallback() {
    if (this.shadowRoot) return;
    const content = element("div", "", element("p", "message", "Loading…"));
    this.attachShadow({ mode: "open" }).append(...tableStyles(), element("style", "", STYLE), content);
    try {
      const sources = Object.fromEntries([...this.attributes].map(({ name, value }) => [name, value]));
      // The report is large, and few visitors of the homepage read this far.
      if (sources.view === "summary") await near(this);
      const { report, programs } = await loadReport(sources);
      const measured = document.getElementById("npm-compat-measured");
      if (measured) measured.textContent = measuredSummary(report);
      const view = sources.view === "summary" ? this._summary() : this._page(programs);
      content.replaceChildren(...view.parts);
      whenChosen(({ target, bars, engines }) =>
        view.show(
          programs.map((program) => ({ ...program, lanes: lanesFor({ target, engine: ALL }, program.lanes) })),
          { bars, engines },
        ),
      );
    } catch (error) {
      content.replaceChildren(element("p", "message", `The results failed to load: ${error.message}`));
    }
  }

  /** The parts of the page, and `show` to fill them with the programs. */
  _page(programs) {
    const filter = { limit: EDITIONS.length, withUnknown: true };
    const results = element("div", "results");
    let charts;
    const show = () => {
      const counted = withinEdition(programs, filter.limit, filter.withUnknown);
      const shown = withResults(counted, choiceIn);
      const groups = ordered(choiceIn("sort"), shown);
      const tables = groups.map(({ title, programs: group }) =>
        speedTable(
          { title: title && `${title} (${group.length})`, programs: group.map(rowOf) },
          { ...charts, columns: ["speed", "size", "trend"], notes: { ...NOTES, trend: trendStart(group) } },
        ),
      );
      const nothing = element("p", "message", "No tested package fits this choice.");
      results.replaceChildren(
        totalsList(counted),
        ...(tables.length > 0 ? [...tables, ...npmFooter(shown, charts)] : [nothing]),
      );
    };
    return {
      parts: [element("div", "controls", ...choices(show), sizeButtons(), editionFilter(filter, show)), results],
      show(chosen, chosenCharts) {
        programs = chosen;
        charts = chosenCharts;
        show();
      },
    };
  }

  _summary() {
    const results = element("div");
    return { parts: [results], show: (...shown) => results.replaceChildren(...this._popular(...shown)) };
  }

  _popular(programs, charts) {
    const popular = ordered("popular", programs)[0]?.programs ?? [];
    const own = popular.filter(({ pkg }) => hasScore(pkg.tests) && ownTests(pkg));
    const shown = own.slice(0, Number(this.getAttribute("limit")));
    const rows = shown.map(({ name, pkg, lanes }) => ({
      name,
      ...testResults({ pkg, lanes: lanes.map(withoutTrend) }),
    }));
    return [
      totalsList(programs),
      speedTable({ programs: rows }, { ...charts, columns: ["speed", "size"], notes: NOTES }),
      ...npmFooter(shown, charts),
    ];
  }
}

/** What was measured with what, below the tables. */
const npmFooter = (programs, { engines }) => [
  npmSetup(programs),
  ...engineNote(
    programs.flatMap(({ lanes }) => lanes),
    engines,
  ),
];

/** Without a trend, a row has nothing to open. */
const withoutTrend = ({ trend, ...lane }) => lane;

customElements.define("npm-compat-chart", NpmCompatChart);
