/**
 * One test262 donut for each target the visitor looks at (t262-view-state.js): on the homepage, the conformance report and
 * the blog. A target without a measurement says so.
 *
 *   const donuts = window.t262TargetDonuts(host, "./benchmarks/results/");
 *   donuts.show({ editions: ["ES5", "ES2015"], caption: "ECMAScript 2015", strict: false, legacy: true });
 *   const measured = await donuts.loaded; // [{ label, report }]
 *
 * A plain script, so that inline scripts can call it synchronously.
 */
(function attachT262TargetDonuts(global) {
  const STYLE = `
    .target-donuts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 32px; }
    .target-donuts .unmeasured {
      display: grid; align-content: center; gap: 8px; min-height: 360px; text-align: center; color: var(--fg-faint, #ffffff75);
    }
    .target-donuts strong { font-size: 24px; color: var(--fg-soft, #ffffffad); }
  `;

  /** Reports count compile errors and timeouts apart, edition rows together as `ce`. */
  const counts = (summary) => {
    const count = (key) => Number(summary[key] ?? 0);
    const ce = count("ce") || count("compile_error") + count("compile_timeout");
    return { pass: count("pass"), fail: count("fail"), ce, skip: count("skip"), total: count("total") };
  };

  const sum = (rows) =>
    rows
      .map(counts)
      .reduce(
        (total, row) => Object.fromEntries(Object.keys(total).map((key) => [key, total[key] + row[key]])),
        counts({}),
      );

  /** The run measures strict mode for the whole corpus only: another selection is scaled by the ratio of the two. */
  function strictShare(summary, report) {
    const [overall, strict] = [counts(report.summary), counts(report.strict_summary)];
    const scaled = Object.fromEntries(
      ["pass", "fail", "ce", "skip"].map((key) => [
        key,
        Math.round(summary[key] * (overall[key] > 0 ? Math.min(1, strict[key] / overall[key]) : 1)),
      ]),
    );
    return { ...scaled, total: scaled.pass + scaled.fail + scaled.ce + scaled.skip };
  }

  /** The counts of a selection: every test, the added up `editions`, or what the editions count together. */
  function summaryOf({ report, editions }, selection) {
    const { all = false, strict = false, legacy = true } = selection;
    if (!all && !selection.editions) {
      if (strict && report.strict_summary) return counts(report.strict_summary);
      return counts((!legacy && report.scope_summaries?.standard) || report.summary);
    }
    const chosen = all
      ? counts(report.full_summary ?? report.summary)
      : sum(editions.filter(({ edition }) => selection.editions.includes(edition)));
    return strict ? strictShare(chosen, report) : chosen;
  }

  function message(title, label, detail) {
    const node = global.document.createElement("div");
    node.className = "unmeasured";
    node.setAttribute("role", "status");
    const heading = global.document.createElement("strong");
    heading.textContent = title;
    node.append(heading, label, global.document.createElement("br"), detail);
    return node;
  }

  function targetDonut(results, backend) {
    const { BACKENDS, fetchData } = global.t262ViewState;
    const { label } = BACKENDS[backend];
    const cell = global.document.createElement("div");
    cell.dataset.backend = backend;
    cell.append(message("Loading…", label, ""));
    let data;
    let selection = {};
    const draw = () => {
      if (!data) return;
      const summary = summaryOf(data, selection);
      if (summary.total === 0) {
        cell.replaceChildren(message("Not measured", label, selection.caption ?? ""));
        return;
      }
      const donut = cell.querySelector("t262-donut") ?? global.document.createElement("t262-donut");
      for (const [name, value] of Object.entries(summary)) donut.setAttribute(name, String(value));
      donut.setAttribute("caption-main", selection.caption ?? "ECMAScript");
      donut.setAttribute("caption-sub", `${selection.strict ? "strict mode, " : ""}${label}`);
      donut.style.setProperty("--t262-bg", "var(--bg, #060a14)");
      if (!donut.isConnected) cell.replaceChildren(donut);
    };
    const loaded = (async () => {
      try {
        const report = await fetchData(`${results}test262-standalone-report.json`, undefined, backend);
        const load = fetchData(`${results}test262-standalone-editions.json`, "editions", backend);
        data = { report, editions: await load.catch(() => []) };
        draw();
        return { backend, label, report };
      } catch {
        cell.replaceChildren(
          message("Not measured yet", label, "Its results appear here after the first complete run."),
        );
        return null;
      }
    })();
    return {
      cell,
      loaded,
      show(next) {
        selection = next;
        draw();
      },
    };
  }

  global.t262TargetDonuts = (host, results) => {
    const donuts = global.t262ViewState.read().shown.map((backend) => targetDonut(results, backend));
    const style = global.document.createElement("style");
    style.textContent = STYLE;
    host.classList.add("target-donuts");
    host.classList.toggle("several", donuts.length > 1);
    host.replaceChildren(style, ...donuts.map(({ cell }) => cell));
    return {
      loaded: Promise.all(donuts.map(({ loaded }) => loaded)).then((reports) => reports.filter(Boolean)),
      show: (selection) => donuts.forEach((donut) => donut.show(selection)),
    };
  };
})(typeof window !== "undefined" ? window : globalThis);
