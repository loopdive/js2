// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const percent = (row) => (100 * row.passed) / row.total;
const runs = "https://github.com/js-runtimes/js-runtimes.github.io/actions/runs/";

class NodeTestResults extends HTMLElement {
  async connectedCallback() {
    try {
      const response = await fetch(this.getAttribute("src"));
      if (!response.ok) throw new Error("Missing history");
      const rows = await response.json();
      const last = rows.at(-1);
      if (!last || !last.total) throw new Error("No measurements");
      await Promise.all(["trend-chart", "node-module-rates"].map((name) => customElements.whenDefined(name)));
      this.show(rows, last);
    } catch {
      this.textContent = "Node.js test history is unavailable. ";
      const link = document.createElement("a");
      link.href = "https://runtimes.js.org/#node";
      link.textContent = "View the source results";
      this.append(link);
    }
  }

  show(rows, last) {
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { display:block; margin:32px 0; font-variant-numeric:tabular-nums }
        .charts { display:grid; grid-template-columns:minmax(400px,1fr) minmax(0,1.15fr); gap:32px; align-items:center }
        h3 { font-size:clamp(19px,2.4vw,25px); letter-spacing:-.03em; margin:0 0 8px }
        p,summary,li { font-size:14px; line-height:1.55; color:var(--fg-soft,#b5b9c3) }
        p { margin:6px 0 12px }
        a { color:inherit; text-underline-offset:3px }
        strong { color:var(--fg,#fff) }
        summary { cursor:pointer; padding:10px 0 }
        details { border-top:1px solid var(--line,#ffffff26) }
        ol { margin:0; padding:0; max-height:218px; overflow:auto }
        li { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px 12px; padding:5px 0 }
        li a { font-family:var(--mono,monospace) }
        trend-chart { margin:14px 0 4px }
        @media (max-width:900px) { .charts { grid-template-columns: minmax(0,1fr); gap:24px } }
      </style>
      <div class="charts">
        <t262-donut role="img" caption-main="Node.js" caption-sub="test pass rate"></t262-donut>
        <div>
          <h3>Official Node.js tests over time</h3>
          <p><strong></strong> · <span></span></p>
          <trend-chart mode="line" x-key="measuredAt" utc-dates height="215" role="img"
            series='[{"key":"rate","percent":true,"color":"#fff","fill":true}]'></trend-chart>
          <p class="scope"></p>
          <details><summary>Measurement history</summary><ol></ol></details>
        </div>
      </div>
      <node-module-rates></node-module-rates>`;
    const find = (selector) => root.querySelector(selector);
    const count = last.passed + " of " + last.total + " test files passed";
    find("strong").textContent = percent(last).toFixed(1) + "% · " + count;
    find("span").textContent = date.format(last.measuredAt);
    const gauge = find("t262-donut");
    gauge.setAttribute("pass", last.passed);
    gauge.setAttribute("fail", last.total - last.passed);
    gauge.setAttribute("total", last.total);
    gauge.setAttribute("aria-label", find("strong").textContent);

    // Runs saved before the counts of each area were kept have none.
    if (last.areas) find("node-module-rates").areas = last.areas;

    // The rate of a sample stands for that of all tests. Only another version of Node.js has other tests.
    const series = rows.filter((row) => row.node === last.node);
    const chart = find("trend-chart");
    chart.setAttribute(
      "aria-label",
      "Pass rate from " + date.format(series[0].measuredAt) + " to " + date.format(last.measuredAt),
    );
    if (series.length > 1) chart.data = series.map((row) => ({ measuredAt: row.measuredAt, rate: percent(row) }));
    else chart.remove();

    const source = document.createElement("a");
    source.href = "https://runtimes.js.org/#node";
    source.textContent = "runtimes.js.org";
    const scopeOf = ({ every }) => (every === 1 ? "all test files" : "one in every " + every + " test files");
    const sampled = last.every === 1 && series.findLast((row) => row.every > 1);
    find(".scope").append(
      "JS² on WasmGC · Node.js " + last.node + ". ",
      source,
      " runs " + scopeOf(last) + " that pass on Node.js after bundling. Skips count as failures.",
      sampled ? ` Up to ${date.format(sampled.measuredAt)} it ran ${scopeOf(sampled)}.` : "",
    );
    for (const row of rows.slice().reverse()) {
      const li = document.createElement("li");
      const link = document.createElement("a");
      link.href = runs + row.run;
      link.textContent = row.version.slice(0, 7);
      link.title = "View run for JS² " + link.textContent + " against Node.js " + row.node;
      const result = document.createElement("strong");
      result.textContent = row.passed + " / " + row.total + " · " + percent(row).toFixed(1) + "%";
      li.append(date.format(row.measuredAt), link, result);
      find("ol").append(li);
    }
  }
}

customElements.define("node-test-results", NodeTestResults);
