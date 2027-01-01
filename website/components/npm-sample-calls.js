// <npm-sample-calls src="npm-sample-calls.json" parents-src="npm-package-parents.json">
//
// Lists every package of the sample-call set (benchmarks/results/npm-sample-calls.json,
// written by scripts/npm-corpus/run.mts): how many calls returned what Node
// returns, and the first error otherwise. These are a few calls per package,
// not the package's own tests, so the list stays apart from <npm-compat-chart>.
// Packages that others bring along (`parents-src`) follow the ones installed for themselves.

import { element } from "./benchmark-bar.js";
import { CHOICE_STYLE, choiceButtons } from "./choice-buttons.js";

const OUTCOMES = [
  { key: "matches", label: "Same as Node", tone: "good" },
  { key: "wrong", label: "Wrong result", tone: "bad" },
  { key: "stops", label: "Stops with an error", tone: "warn" },
  { key: "refused", label: "Does not compile", tone: "bad" },
];

const STYLE = `
  :host { display: block; }
  ${CHOICE_STYLE}
  .choice { margin-bottom: 36px; }
  .scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 15px; }
  th, td { padding: 13px 32px 13px 0; border-top: 1px solid var(--line); text-align: left; vertical-align: baseline; }
  th {
    padding: 0 32px 10px 0; border: 0; white-space: nowrap;
    font: 500 11px var(--mono, monospace); letter-spacing: 0.1em; text-transform: uppercase; color: var(--fg-soft);
  }
  td:not(:last-child) { white-space: nowrap; }
  td:last-child { min-width: 260px; padding-right: 0; overflow-wrap: anywhere; }
  a { color: inherit; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .version, .source, .message { color: var(--fg-faint); font-size: 13px; line-height: 1.45; }
  .version { display: block; }
  .calls { font-variant-numeric: tabular-nums; }
  .error { font-family: var(--mono, monospace); font-size: 13px; color: var(--fg-faint); }
  npm-package-links { display: flex; gap: 16px; font-size: 13px; color: var(--fg-faint); }
  npm-package-links a { text-decoration: underline; text-underline-offset: 3px; }
  .good { color: #87ddc0; }
  .warn { color: #e3b341; }
  .bad { color: #ffae91; }
  .source { margin-top: 20px; }
`;

const packageRow = (pkg, parent) => {
  const outcome = OUTCOMES.find(({ key }) => key === pkg.outcome);
  const link = element("a", "", pkg.name);
  link.href = `https://www.npmjs.com/package/${pkg.name}/v/${encodeURIComponent(pkg.version)}`;
  link.target = "_blank";
  link.rel = "noopener";
  const sources = element("npm-package-links");
  sources.setAttribute("package-version", `${pkg.name}@${pkg.version}`);
  const row = element(
    "tr",
    "",
    element(
      "td",
      "",
      link,
      element("span", "version", parent ? `${pkg.version} · comes with ${parent}` : pkg.version),
      sources,
    ),
    element("td", outcome.tone, outcome.label),
    element("td", "calls", `${pkg.matched} of ${pkg.total}`),
    element("td", "error", pkg.error ?? ""),
  );
  row.dataset.outcome = pkg.outcome;
  return row;
};

class NpmSampleCalls extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: "open" });
    this._load();
  }

  async _load() {
    let content;
    try {
      const response = await fetch(this.getAttribute("src"), { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      content = this._content(await response.json(), await this._parents());
    } catch (error) {
      content = [element("p", "message", `The sample-call results failed to load: ${error.message}`)];
    }
    this.shadowRoot.replaceChildren(element("style", "", STYLE), ...content);
  }

  /** Only the order depends on the parents, so the results show without them too. */
  async _parents() {
    try {
      const response = await fetch(this.getAttribute("parents-src"));
      return response.ok ? await response.json() : {};
    } catch {
      return {};
    }
  }

  _content({ packages, generatedAt, commit, node }, parents) {
    const rank = (pkg) => OUTCOMES.findIndex(({ key }) => key === pkg.outcome);
    const helper = ({ name }) => Number(Object.hasOwn(parents, name));
    const rows = [...packages]
      .sort(
        (left, right) =>
          rank(left) - rank(right) || helper(left) - helper(right) || left.name.localeCompare(right.name),
      )
      .map((pkg) => packageRow(pkg, parents[pkg.name]));
    const head = element(
      "tr",
      "",
      ...["Package", "Result", "Calls", "First error"].map((name) => element("th", "", name)),
    );
    const table = element("table", "", element("thead", "", head), element("tbody", "", ...rows));
    const source = `Measured ${generatedAt.slice(0, 10)} at commit ${commit.slice(0, 9)} against Node ${node}.`;
    return [this._filters(rows), element("div", "scroll", table), element("p", "source", source)];
  }

  _filters(rows) {
    const counted = OUTCOMES.map(({ key, label }) => ({
      key,
      label,
      count: rows.filter((row) => row.dataset.outcome === key).length,
    }));
    const labels = { all: `All · ${rows.length}` };
    for (const { key, label, count } of counted) if (count > 0) labels[key] = `${label} · ${count}`;
    const filters = choiceButtons({ label: "Result", labels }, (key) => {
      filters.show(key);
      for (const row of rows) row.hidden = key !== "all" && row.dataset.outcome !== key;
    });
    filters.show("all");
    return filters.group;
  }
}

customElements.define("npm-sample-calls", NpmSampleCalls);
