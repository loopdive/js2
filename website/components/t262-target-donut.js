/**
 * The test262 donut of the homepage, the conformance report and the blog. It shows linear memory,
 * or the target that the visitor chose (t262-view-state.js), and the other shown targets in a line below. A target without a
 * measurement says so.
 *
 *   const donut = window.t262TargetDonut(host, "./benchmarks/results/");
 *   donut.show({ editions: ["ES5", "ES2015"], caption: "ECMAScript 2015", strict: false, legacy: true });
 *   const measured = await donut.loaded; // [{ backend, label, report }], that of the donut first
 *
 * A plain script, so that inline scripts can call it synchronously.
 */
(function attachT262TargetDonut(global) {
  /** The target of the donut while all are shown. */
  const PRIMARY = "linear";

  const STYLE = `
    .target-donut .unmeasured {
      display: grid; align-content: center; gap: 8px; min-height: 360px; text-align: center; color: var(--fg-faint, #ffffff75);
    }
    .target-donut .unmeasured strong { font-size: 24px; color: var(--fg-soft, #ffffffad); }
    /* The labels around the ring overhang its box where they stand outside of it. */
    .target-donut .other-targets { margin: 44px 0 0; font-size: 13px; text-align: center; color: var(--fg-faint, #ffffff75); }
    .target-donut .other-targets:empty { display: none; }
    @media (max-width: 440px) { .target-donut .other-targets { margin-top: 12px; } }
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

  /** The report of a backend with its editions, or null while it has none. */
  async function measurement(results, backend) {
    const { fetchData } = global.t262ViewState;
    try {
      const report = await fetchData(`${results}test262-standalone-report.json`, undefined, backend);
      const editions = fetchData(`${results}test262-standalone-editions.json`, "editions", backend);
      return { report, editions: await editions.catch(() => []) };
    } catch {
      return null;
    }
  }

  function drawDonut(cell, label, data, selection) {
    if (!data) {
      cell.replaceChildren(message("Not measured yet", label, "Its results appear here after the first complete run."));
      return;
    }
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
  }

  /** What another target passes of the same selection, in a few words. */
  function shareOf(label, data, selection) {
    const { pass, total } = data ? summaryOf(data, selection) : { total: 0 };
    if (total === 0) return `${label} not measured`;
    return `${label} ${((pass / total) * 100).toFixed(1)}%, ${pass.toLocaleString()} of ${total.toLocaleString()}`;
  }

  global.t262TargetDonut = (host, results) => {
    const { BACKENDS, read } = global.t262ViewState;
    const { shown } = read();
    const main = shown.includes(PRIMARY) ? PRIMARY : shown[0];
    const others = shown.filter((backend) => backend !== main);
    const cell = global.document.createElement("div");
    cell.dataset.backend = main;
    cell.append(message("Loading…", BACKENDS[main].label, ""));
    const note = global.document.createElement("p");
    note.className = "other-targets";
    const style = global.document.createElement("style");
    style.textContent = STYLE;
    host.classList.add("target-donut");
    host.replaceChildren(style, cell, note);

    /** The measurements that have arrived. The donut does not wait for the other targets. */
    const measured = new Map();
    let selection = {};
    const draw = () => {
      if (measured.has(main)) drawDonut(cell, BACKENDS[main].label, measured.get(main), selection);
      const known = others.filter((other) => measured.has(other));
      note.textContent = known
        .map((other) => shareOf(BACKENDS[other].label, measured.get(other), selection))
        .join(" · ");
    };
    const load = async (backend) => {
      const data = await measurement(results, backend);
      measured.set(backend, data);
      draw();
      return data && { backend, label: BACKENDS[backend].label, report: data.report };
    };
    const loaded = Promise.all([main, ...others].map(load)).then((reports) => reports.filter(Boolean));
    return {
      loaded,
      show(next) {
        selection = next;
        draw();
      },
    };
  };
})(typeof window !== "undefined" ? window : globalThis);
