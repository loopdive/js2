/**
 * <t262-path-comparison> — the standalone test262 pass rate of BOTH compiler
 * paths, side by side, for the scope the page is showing (#7656).
 *
 *   <t262-path-comparison
 *     results-base="./benchmarks/results"   directory holding the result files
 *     scope="overall|overall+proposal|ES2015|…"
 *     scope-label="ECMAScript 2015"         caption for that scope
 *     strict                                strict-mode tests only
 *     without-annex-b>                      overall scope without Annex B
 *   </t262-path-comparison>
 *
 * The two paths are measured by different CI runs, usually at different
 * commits and dates, so each row carries its own commit and date and is read
 * only from its own files (the IR ones through t262ViewState's IR routing and
 * measurement check). A path whose file is missing, stale, unmeasured or
 * labelled with the other path reads "no measurement" — never a zero and never
 * the other path's figure.
 *
 * Each row's button switches the page's detailed views to that path
 * (t262ViewState.selectIr); the comparison itself is the same in both views.
 */
import { T262_EDITION_SCOPE_RANK, t262NormalizeEditionLabel } from "./t262-charts.js";
import { es5IrCheckpoints } from "./t262-es5-checkpoints.js";

const T262_COMPILER_PATHS = [
  { ir: true, label: "IR path" },
  { ir: false, label: "Legacy path" },
];

const STATUSES = ["pass", "fail", "ce", "skip"];

/** The four status counts of one summary-shaped row; a standalone pass is a host-free pass. */
const statusCounts = (row) => {
  const total = Number(row?.total);
  if (!(total > 0) || Number(row.stale) > 0) return null;
  const pass = Number(row.host_free_pass ?? row.pass);
  const ce = Number(row.ce ?? Number(row.compile_error ?? 0) + Number(row.compile_timeout ?? 0));
  const skip = Number(row.skip ?? 0);
  return { pass, fail: total - pass - ce - skip, ce, skip };
};

const editionRank = (label) => T262_EDITION_SCOPE_RANK.get(t262NormalizeEditionLabel(String(label ?? "")));

/** Every edition up to and including `scope`, summed — an edition scope is cumulative (#3458). */
const cumulativeEditionCounts = (editions, scope) => {
  const selected = editionRank(scope);
  if (selected === undefined) return null;
  const sum = { pass: 0, fail: 0, ce: 0, skip: 0 };
  let matched = false;
  for (const row of editions) {
    // Proposals and unclassified buckets have no rank and never count.
    if (!(editionRank(row?.edition) <= selected)) continue;
    const counts = statusCounts(row);
    if (!counts) continue;
    for (const status of STATUSES) sum[status] += counts[status];
    matched = true;
  }
  return matched ? sum : null;
};

/**
 * Strict mode is not measured per edition, so an edition scope is scaled by the
 * path's own strict share of each status — the same estimate the landing
 * page's donut draws.
 */
const scaleToStrict = (counts, report) => {
  const all = statusCounts(report.summary);
  const strict = statusCounts(report.strict_summary);
  if (!all || !strict) return null;
  const scaled = {};
  for (const status of STATUSES) {
    scaled[status] = Math.round(counts[status] * (all[status] > 0 ? strict[status] / all[status] : 1));
  }
  return scaled;
};

/**
 * One path's pass / total for a scope, or null when that path has no
 * measurement for it. `estimated` marks a figure that no run counted.
 */
function t262PathScopeSummary(path, { scope = "overall", strictOnly = false, excludeAnnexB = false } = {}) {
  const report = path?.report;
  if (!report) return null;
  let counts;
  let estimated = false;
  if (scope === "overall") {
    counts = statusCounts(
      strictOnly ? report.strict_summary : excludeAnnexB ? report.scope_summaries?.standard : report.summary,
    );
  } else if (scope === "overall+proposal") {
    counts = statusCounts(strictOnly ? report.strict_full_summary : report.full_summary);
  } else {
    counts = path.editions && cumulativeEditionCounts(path.editions, scope);
    estimated = strictOnly;
    if (counts && strictOnly) counts = scaleToStrict(counts, report);
  }
  if (!counts) return null;
  return { pass: counts.pass, total: STATUSES.reduce((total, status) => total + counts[status], 0), estimated };
}

/**
 * Reads one path's report and edition buckets. `fetchData(href, field, ir)` is
 * t262ViewState's. Anything not provably that path's resolves to "absent".
 */
export async function t262LoadPath(ir, base, fetchData) {
  const read = (file) => fetchData(`${base}/${file}`, undefined, ir).catch(() => null);
  const [report, editionData] = await Promise.all([
    read("test262-standalone-report.json"),
    read("test262-standalone-editions.json"),
  ]);
  // fetchData has already checked an IR file's label; a legacy one is only known not to be IR's.
  if (!report || (!ir && report.compilerPath === "ir")) return { ir, report: null, editions: null };
  // The IR buckets are an envelope naming their run (the report's metadata plus
  // `editions`); the legacy ones are the bare array generate-editions writes.
  const envelope = ir && report.baseline_sha && editionData?.baseline_sha === report.baseline_sha ? editionData : null;
  const editions = ir ? envelope?.editions : editionData;
  return { ir, report, editions: Array.isArray(editions) ? editions : null, currentEdition: envelope?.currentEdition };
}

/** The comparison's rows: per path its label, its figure for the scope and the run that measured it. */
export function t262PathRows(paths, options) {
  return T262_COMPILER_PATHS.map(({ ir, label }) => {
    const path = paths.find((candidate) => candidate.ir === ir);
    // The per-merge artifact measures one edition. ES5 is the first measured bucket,
    // so it can also supply the cumulative ES5 figure when no earlier bucket contributes.
    const current = path?.currentEdition;
    if (
      options?.scope === "ES5" &&
      !options.strictOnly &&
      !options.excludeAnnexB &&
      current?.edition === "ES5" &&
      current.sourceSha &&
      current.measuredAt &&
      Number.isInteger(current.total) &&
      current.total > 0 &&
      Number.isInteger(current.pass) &&
      current.pass >= 0 &&
      current.pass <= current.total &&
      path.editions?.some((row) => row.edition === "ES5") &&
      !path.editions.some((row) => editionRank(row.edition) < editionRank("ES5") && row.total > 0)
    ) {
      return {
        ir,
        label,
        summary: { pass: current.pass, total: current.total, estimated: false },
        source: { sha: current.sourceSha, date: current.measuredAt },
      };
    }
    const summary = t262PathScopeSummary(path, options);
    return {
      ir,
      label,
      summary,
      source: summary && {
        sha: path.report.baseline_sha ?? null,
        date: path.report.baseline_generated_at ?? path.report.timestamp ?? null,
      },
    };
  });
}

const STYLE = `
  :host {
    display: block;
    font-family: var(--t262-paths-font, inherit);
    color: var(--t262-paths-text, rgba(255, 255, 255, 0.92));
  }
  :host([hidden]) { display: none; }
  .title {
    margin: 0 0 10px;
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--t262-paths-muted, rgba(255, 255, 255, 0.6));
  }
  /* One grid for both rows, so the figures, bars and sources line up. */
  .rows {
    display: grid;
    grid-template-columns: auto auto minmax(4rem, 1fr) auto auto;
    gap: 8px 0;
  }
  .row {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
    gap: 6px 16px;
    padding: 10px 14px;
    border: 1px solid var(--t262-paths-border, rgba(255, 255, 255, 0.14));
    border-radius: 8px;
  }
  .row[data-selected="true"] { border-color: var(--t262-paths-accent, rgba(255, 255, 255, 0.55)); }
  .name { font-weight: 600; }
  .figure { font-variant-numeric: tabular-nums; }
  .figure strong { font-size: 1.25rem; margin-right: 8px; }
  .row[data-measured="false"] .figure { color: var(--t262-paths-muted, rgba(255, 255, 255, 0.6)); }
  .bar {
    height: 6px;
    border-radius: 3px;
    background: var(--t262-paths-border, rgba(255, 255, 255, 0.14));
    overflow: hidden;
  }
  .bar span { display: block; height: 100%; background: var(--t262-paths-accent, rgba(255, 255, 255, 0.85)); }
  .source {
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
    color: var(--t262-paths-muted, rgba(255, 255, 255, 0.6));
  }
  button {
    font: inherit;
    font-size: 0.78rem;
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid var(--t262-paths-border, rgba(255, 255, 255, 0.3));
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  button[aria-pressed="true"] {
    background: var(--t262-paths-accent, rgba(255, 255, 255, 0.85));
    color: var(--t262-paths-bg, #060a14);
    cursor: default;
  }
  button:disabled { opacity: 0.45; cursor: default; }
  .note {
    margin: 8px 0 0;
    font-size: 0.75rem;
    color: var(--t262-paths-muted, rgba(255, 255, 255, 0.6));
  }
  .note a { color: inherit; }
  @media (max-width: 720px) {
    .rows { grid-template-columns: 1fr auto; }
    .figure { grid-column: 1 / -1; grid-row: 2; }
    .bar { grid-column: 1 / -1; grid-row: 3; }
    .source { grid-column: 1 / -1; grid-row: 4; }
    button { grid-column: 2; grid-row: 1; }
  }
`;

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function rowElement({ ir, label, summary, source }, selectedIr) {
  const row = element("div", "row");
  row.dataset.path = ir ? "ir" : "legacy";
  row.dataset.selected = String(ir === selectedIr);
  row.dataset.measured = String(!!summary);
  const figure = element("span", "figure");
  const bar = element("span", "bar");
  const fill = bar.appendChild(element("span"));
  let sourceText = "";
  if (summary) {
    const percent = (summary.pass / summary.total) * 100;
    const approximately = summary.estimated ? "≈ " : "";
    figure.append(
      element("strong", "", `${approximately}${percent.toFixed(1)}%`),
      `${approximately}${summary.pass.toLocaleString("en-US")} / ${summary.total.toLocaleString("en-US")} pass`,
    );
    fill.style.width = `${percent}%`;
    sourceText =
      (summary.estimated ? "estimate from " : "") +
      `commit ${source.sha ? source.sha.slice(0, 9) : "unknown"} · ${source.date ? source.date.slice(0, 10) : "date unknown"}`;
  } else {
    figure.textContent = "no measurement";
    fill.style.width = "0";
  }
  const button = element("button", "", ir === selectedIr ? "Details shown below" : "Show details");
  button.type = "button";
  button.setAttribute("aria-label", `${label}: ${button.textContent.toLowerCase()}`);
  button.setAttribute("aria-pressed", String(ir === selectedIr));
  button.disabled = ir !== selectedIr && !summary;
  if (ir !== selectedIr) button.addEventListener("click", () => globalThis.t262ViewState.selectIr(ir));
  row.append(element("span", "name", label), figure, bar, element("span", "source", sourceText), button);
  return row;
}

class T262PathComparison extends HTMLElement {
  static get observedAttributes() {
    return ["results-base", "scope", "scope-label", "strict", "without-annex-b"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    // The path this document's detailed views were loaded for.
    this._selectedIr = globalThis.t262ViewState.documentIr;
    this._renderToken = 0;
  }

  connectedCallback() {
    this._render();
  }

  attributeChangedCallback(name) {
    if (name === "results-base") this._paths = null;
    if (this.isConnected) this._render();
  }

  async _render() {
    const token = ++this._renderToken;
    const base = (this.getAttribute("results-base") || "./benchmarks/results").replace(/\/$/, "");
    this._paths ??= Promise.all(
      T262_COMPILER_PATHS.map(({ ir }) => t262LoadPath(ir, base, globalThis.t262ViewState.fetchData)),
    );
    const paths = await this._paths;
    if (token !== this._renderToken) return;
    const rows = t262PathRows(paths, {
      scope: this.getAttribute("scope") || "overall",
      strictOnly: this.hasAttribute("strict"),
      excludeAnnexB: this.hasAttribute("without-annex-b"),
    });
    const scopeLabel = this.getAttribute("scope-label");
    const list = element("div", "rows");
    list.append(...rows.map((row) => rowElement(row, this._selectedIr)));
    this.shadowRoot.replaceChildren(
      element("style", "", STYLE),
      element("h3", "title", `test262 pass rate by compiler path${scopeLabel ? ` · ${scopeLabel}` : ""}`),
      list,
      element(
        "p",
        "note",
        "Standalone target. Each path is measured by its own CI run; the commit and date beside a figure are that run's.",
      ),
    );
    // This development build includes compiler changes still under review.
    // The full ES5 run has its own scope and never feeds the CI rows above.
    if (
      ["overall", "ES5"].includes(this.getAttribute("scope") || "overall") &&
      !this.hasAttribute("strict") &&
      !this.hasAttribute("without-annex-b")
    ) {
      const checkpoint = element("p", "note");
      const { timestamp, pass, total, ledger } = es5IrCheckpoints.at(-1);
      const rate = ((100 * pass) / total).toFixed(2);
      const date = new Date(timestamp).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
      const results = element(
        "a",
        "",
        `${pass.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} files passed (${rate}%)`,
      );
      results.download = ledger;
      results.href = base + "/../checkpoints/" + results.download;
      results.title = "Download per-file Test262 results (compressed TSV)";
      checkpoint.append(`Development build · Standalone IR (WasmGC) · ES5 and earlier · ${date} · `, results);
      this.shadowRoot.append(checkpoint);
    }
  }
}

if (typeof customElements.get !== "function" || !customElements.get("t262-path-comparison")) {
  customElements.define("t262-path-comparison", T262PathComparison);
}
