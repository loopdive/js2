// <npm-sample-calls src="...">
//
// Lists every package of the sample-call set (benchmarks/results/npm-sample-calls.json,
// written by scripts/npm-corpus/run.mts): how many calls returned what Node
// returns, and the first error otherwise. These are a few calls per package,
// not the package's own tests, so the list stays apart from <npm-compat-chart>.

const OUTCOMES = [
  { key: "matches", label: "Same as Node", tone: "good" },
  { key: "wrong", label: "Wrong result", tone: "bad" },
  { key: "stops", label: "Stops with an error", tone: "warn" },
  { key: "refused", label: "Does not compile", tone: "bad" },
];

const STYLE = `
  :host { display: block; color: var(--text, #fff); }
  .filters { display: flex; flex-wrap: wrap; gap: 8px; margin: 16px 0; }
  button {
    padding: 6px 12px;
    border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
    background: transparent;
    color: var(--text-muted, rgba(255, 255, 255, 0.46));
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  button[aria-pressed="true"] { background: var(--surface-2, rgba(255, 255, 255, 0.08)); color: inherit; }
  .scroll { overflow-x: auto; border: 1px solid var(--border, rgba(255, 255, 255, 0.12)); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td {
    padding: 8px 12px;
    border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.12));
    text-align: left;
    vertical-align: baseline;
  }
  tr:last-child td { border-bottom: 0; }
  th { color: var(--text-muted, rgba(255, 255, 255, 0.46)); font-weight: 500; white-space: nowrap; }
  td:not(:last-child) { white-space: nowrap; }
  td:last-child { min-width: 260px; overflow-wrap: anywhere; }
  a { color: inherit; font-weight: 600; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .version, .error { color: var(--text-muted, rgba(255, 255, 255, 0.46)); }
  .version, .calls, .error { font-family: var(--mono, monospace); font-size: 11px; }
  .version { margin-left: 8px; }
  npm-package-links { display: flex; gap: 12px; font-size: 11px; color: var(--accent, #8ba4ff); }
  npm-package-links:not(:empty) { margin-top: 4px; }
  .good { color: var(--green, #4ade80); }
  .warn { color: var(--yellow, #fbbf24); }
  .bad { color: var(--red, #f87171); }
  .message, .source { margin-top: 10px; color: var(--text-muted, rgba(255, 255, 255, 0.46)); font-size: 11px; }
`;

const element = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};

const packageRow = (pkg) => {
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
    element("td", "", link, element("span", "version", pkg.version), sources),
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
      content = this._content(await response.json());
    } catch (error) {
      content = [element("p", "message", `The sample-call results failed to load: ${error.message}`)];
    }
    this.shadowRoot.replaceChildren(element("style", "", STYLE), ...content);
  }

  _content({ packages, generatedAt, commit, node }) {
    const rank = (pkg) => OUTCOMES.findIndex(({ key }) => key === pkg.outcome);
    const rows = [...packages]
      .sort((left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name))
      .map(packageRow);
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
    const choices = [{ key: null, label: "All", count: rows.length }, ...counted.filter(({ count }) => count > 0)];
    const buttons = choices.map(({ key, label, count }) => {
      const button = element("button", "", `${label} · ${count}`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(key === null));
      button.addEventListener("click", () => {
        for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
        for (const row of rows) row.hidden = key !== null && row.dataset.outcome !== key;
      });
      return button;
    });
    return element("div", "filters", ...buttons);
  }
}

customElements.define("npm-sample-calls", NpmSampleCalls);
