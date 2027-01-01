// <npm-compat-chart src="npm-compat.json" history-src="npm-compat-history.json" parents-src="npm-package-parents.json">
// <npm-compat-chart … view="summary" limit="8">
//
// The tested npm packages in the form of the benchmark page: a package per row with its tests, its cold and its warm speed
// relative to Node. A package opens to show the results behind the figures. The visitor chooses the order
// (`?sort=warm|cold`) and the latest ECMAScript edition that a package may need. <benchmark-targets> chooses the lanes.
// The view "summary" is for the homepage: the totals, and the most popular packages that are tested with their own tests.
import { element } from "./benchmark-bar.js";
import { speedTable, tableStyles, trendStart } from "./benchmark-rows.js";
import { whenChosen } from "./benchmark-targets.js";
import { CHOICE_STYLE, choiceButtons } from "./choice-buttons.js";
import {
  EDITIONS,
  forChoice,
  hasScore,
  loadReport,
  measuredSummary,
  missingChoice,
  ordered,
  suiteOf,
  totals,
  withinEdition,
} from "./npm-compat-data.js";
import { packageDetails, testResult } from "./npm-compat-details.js";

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

const SORTS = { popular: "Popularity", warm: "Warm speed", cold: "Cold speed" };

const NOTES = { tests: "passed", cold: "first run in a new process", warm: "after many calls" };

function sortIn(href) {
  const sort = new URL(href).searchParams.get("sort");
  return Object.hasOwn(SORTS, sort) ? sort : "popular";
}

function withSort(href, sort) {
  const url = new URL(href);
  if (sort === "popular") url.searchParams.delete("sort");
  else url.searchParams.set("sort", sort);
  return url.href;
}

const rowOf = (program) => ({
  ...program,
  tests: testResult(program.pkg),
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

/** A line for a choice without figures. */
const choiceMessage = (programs, choice) => {
  const text = missingChoice(programs, choice);
  return text ? [element("p", "message", text)] : [];
};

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
      content.replaceChildren(...(sources.view === "summary" ? this._summary(programs) : this._page(programs)));
    } catch (error) {
      content.replaceChildren(element("p", "message", `The results failed to load: ${error.message}`));
    }
  }

  _page(programs) {
    const filter = { limit: EDITIONS.length, withUnknown: true };
    const results = element("div", "results");
    const show = (choice) => {
      const shown = withinEdition(programs, filter.limit, filter.withUnknown);
      const groups = ordered(sortIn(location.href), forChoice(shown, choice));
      const tables = groups.map(({ title, programs: group }) =>
        speedTable(
          { title: title && `${title} (${group.length})`, programs: group.map(rowOf) },
          { columns: ["cold", "warm", "trend"], notes: { ...NOTES, trend: trendStart(group) }, baseline: "Node" },
        ),
      );
      const nothing = element("p", "message", "No tested package runs with this edition.");
      results.replaceChildren(
        totalsList(shown),
        ...choiceMessage(shown, choice),
        ...(tables.length > 0 ? tables : [nothing]),
      );
    };
    let chosen;
    const sort = choiceButtons({ name: "Sort by", labels: SORTS }, (value) => {
      history.replaceState(history.state, "", withSort(location.href, value));
      sort.show(value);
      show(chosen);
    });
    sort.show(sortIn(location.href));
    whenChosen((choice) => show((chosen = choice)));
    return [
      element(
        "div",
        "controls",
        sort.group,
        editionFilter(filter, () => show(chosen)),
      ),
      results,
    ];
  }

  _summary(programs) {
    const popular = ordered("popular", programs)[0]?.programs ?? [];
    const own = popular.filter(({ pkg }) => hasScore(pkg.tests) && !suiteOf(pkg).startsWith("sample"));
    const shown = own.slice(0, Number(this.getAttribute("limit")));
    const table = element("div");
    whenChosen((choice) => {
      const rows = forChoice(shown, choice).map(({ name, pkg, lanes }) => ({
        name,
        tests: testResult(pkg),
        lanes: lanes.map(withoutTrend),
      }));
      table.replaceChildren(
        ...choiceMessage(shown, choice),
        speedTable({ programs: rows }, { columns: ["cold", "warm"], notes: NOTES, baseline: "Node" }),
      );
    });
    return [totalsList(programs), table];
  }
}

/** Without a trend, a row has nothing to open. */
const withoutTrend = ({ trend, ...lane }) => lane;

customElements.define("npm-compat-chart", NpmCompatChart);
