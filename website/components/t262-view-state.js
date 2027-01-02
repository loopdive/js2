/**
 * What the visitor looks at, on every page of the website, and the access to the test262 data.
 *
 * Three choices for the whole website, remembered for every page and named by the address, so that a link shows the same:
 * the target (#11021), all beside each other (the default) or one of them (`?target=linear`), whether the bars of the
 * benchmarks are speeds or runtimes (#11078, `?bars=runtime`), both with their control in <site-nav>, and whether a size
 * counts the engine (#11082, `?size=program`), with its control beside the charts.
 *
 * Conformance pages (website/index.html, website/public/benchmarks/report.html) also have `?edition=ES2015`. Its value is
 * a scope of <t262-edition-timeline>. Callers MUST validate an incoming one against the timeline's own scope map: an
 * unknown scope would leave the slider on a selection nothing else honours. `?backend=linear` chooses whose details a page
 * shows where it has room for one target only.
 *
 * Every figure comes from the IR compiler path. The older lanes (direct codegen, JS host) are history the trend graph
 * draws in the background.
 *
 * A plain script, so that inline scripts can call it synchronously; it attaches `window.t262ViewState`.
 */
(function attachT262ViewState(global) {
  // A page can load this as a plain script and again as an import of a module.
  if (global.t262ViewState) return;

  /**
   * `note` is what a backend needs to run. Linear memory needs WebAssembly 3.0 too, for exceptions and tail calls (#10906).
   * `target` is the test262 target whose measurement a backend shows, `dir` its folder below results/ir/.
   */
  const BACKENDS = {
    wasmgc: { label: "WasmGC", note: "any Wasm 3.0 runtime", target: "standalone", dir: "" },
    linear: { label: "Linear memory", note: "Wasm 3.0, no GC needed", target: "linear", dir: "linear/" },
    native: { label: "Native", note: "executable, no Wasm runtime", target: "native", dir: "native/" },
  };
  /** Not a backend: the artifacts of direct codegen and the JS host, read as they are. */
  const DIRECT = "direct";
  // Knobs of earlier versions of the pages, dropped from every URL written.
  const RETIRED_PARAMS = ["mode", "ir"];

  const params = () => new URLSearchParams(global.location?.search || "");

  /** Puts `search` into the address. No navigation: the Back button must not have to unwind it. */
  const replaceSearch = (search) => {
    const query = search.toString();
    try {
      const { pathname, hash } = global.location;
      global.history.replaceState(global.history.state, "", `${pathname}${query ? `?${query}` : ""}${hash || ""}`);
    } catch {
      // A sandboxed context: the choice still works, it just doesn't survive a reload.
    }
  };

  /** An opened link decides. After a reload or a step back its address can be older than what the visitor chose since. */
  const isOpened = () => (global.performance?.getEntriesByType?.("navigation")[0]?.type ?? "navigate") === "navigate";

  /**
   * A choice of the visitor for the whole website: one of `labels`, an object from value to label whose first entry is the
   * default. It is remembered for every page, and the address names it as `param` unless it is the default.
   */
  const siteChoice = (param, labels) => {
    const key = `js2-${param}`;
    const event = `${key}-changed`;
    const [fallback] = Object.keys(labels);
    const isValue = (value) => Object.hasOwn(labels, value ?? "");

    const remembered = () => {
      try {
        return global.localStorage?.getItem(key);
      } catch {
        return null; // storage is blocked: a choice lasts until the next page
      }
    };
    const apply = (value) => {
      try {
        global.localStorage?.setItem(key, value);
      } catch {
        // see above
      }
      const search = params();
      const before = search.toString();
      if (value === fallback) search.delete(param);
      else search.set(param, value);
      if (search.toString() !== before) replaceSearch(search);
    };

    const linked = params().get(param);
    let chosen = (isOpened() ? [linked, remembered()] : [remembered(), linked]).find(isValue) ?? fallback;
    if (global.location) apply(chosen);

    const choose = (next) => {
      if (next === chosen || !isValue(next)) return;
      chosen = next;
      apply(chosen);
      global.dispatchEvent(new global.Event(event));
    };
    // Another tab, or a page that the browser kept while the visitor chose on another one.
    const follow = () => choose(remembered());
    global.addEventListener?.("storage", follow);
    global.addEventListener?.("pageshow", follow);

    return {
      labels,
      read: () => chosen,
      choose,
      /** Calls `changed` after every change. */
      onChange: (changed) => global.addEventListener?.(event, changed),
    };
  };

  const ALL = "all";
  const targets = siteChoice("target", {
    [ALL]: "All targets",
    ...Object.fromEntries(Object.entries(BACKENDS).map(([name, { label }]) => [name, label])),
  });
  /** (#11078) What the bars of the benchmarks show. */
  const bars = siteChoice("bars", { speed: "Speed", runtime: "Runtime" });
  /** (#11082) What the size of a program counts. */
  const sizes = siteChoice("size", { engine: "With engine", program: "Program only" });

  /** What the page shows: `shown` are the backends of the chosen target, `backend` the one whose details it shows. */
  const read = () => {
    const target = targets.read();
    const search = params();
    const detail = (search.get("backend") || "").trim().toLowerCase();
    return {
      target,
      shown: target === ALL ? Object.keys(BACKENDS) : [target],
      backend: target !== ALL ? target : Object.hasOwn(BACKENDS, detail) ? detail : "wasmgc",
      edition: (search.get("edition") || "").trim() || null,
    };
  };

  // Defaults (WasmGC, overall) are dropped so a shared URL only names what differs.
  const applyKnobs = (search, { backend, edition }) => {
    if (targets.read() !== ALL || backend === "wasmgc") search.delete("backend");
    else search.set("backend", backend);
    if (edition && edition !== "overall") search.set("edition", edition);
    else search.delete("edition");
    for (const name of RETIRED_PARAMS) search.delete(name);
  };

  const write = ({ edition }) => {
    const search = params();
    applyKnobs(search, { backend: read().backend, edition });
    replaceSearch(search);
  };

  /** A link to a conformance surface that keeps this view, apart from the knobs given. */
  const linkTo = (href, knobs = {}) => {
    const [, pathname, query = "", hash = ""] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(href);
    const search = new URLSearchParams(query);
    applyKnobs(search, { ...read(), ...knobs });
    const next = search.toString();
    return `${pathname}${next ? `?${next}` : ""}${hash}`;
  };

  /**
   * Fills `node` with the choice of `backends` whose details the page shows. The choices are links:
   * each opens a fresh document, so no figure of one backend survives on the
   * other's page. A click takes the edition selected at that moment along.
   */
  const renderBackendSwitch = (node, hash, backends) => {
    const selected = read().backend;
    const links = backends.map((backend) => {
      const { label, note } = BACKENDS[backend];
      const link = global.document.createElement("a");
      const address = () => linkTo(`${global.location.pathname}${global.location.search}${hash}`, { backend });
      link.href = address();
      link.addEventListener("click", () => (link.href = address()));
      if (backend === selected) link.setAttribute("aria-current", "true");
      const sub = global.document.createElement("span");
      sub.textContent = note;
      link.append(label, sub);
      return link;
    });
    node.replaceChildren(...links);
  };

  /** Where a results artifact of `source` (a backend, or "direct") is published. */
  const dataUrl = (href, source = read().backend) => {
    if (source === DIRECT) return href;
    const { dir } = BACKENDS[source];
    const url = new URL(href, global.document?.baseURI || global.location.href);
    // Measurements never fall back to a historical or remote copy.
    if (url.origin !== global.location.origin) throw new Error("conformance data has no remote fallback");
    if (!url.pathname.includes("/results/")) throw new Error("conformance data requires a results artifact");
    const isReport = url.pathname.endsWith("/results/test262-standalone-report.json");
    const folder = isReport && !dir ? "/results/" : `/results/ir/${dir}`;
    url.pathname = url.pathname.replace("/results/", folder);
    if (isReport) url.pathname = url.pathname.replace(/-report\.json$/, "-ir-report.json");
    return url.href;
  };

  const measuredIrData = (data, target) => {
    if (data?.compilerPath !== "ir" || data.requestedCompilerPath !== "ir" || data.measurementState !== "measured")
      return false;
    if (data.mode?.target !== target) return false;
    const counts = [
      "attemptedCases",
      "completedCases",
      "skippedCases",
      "compileErrorCases",
      "compileTimeoutCases",
      "verifiedExecutionCases",
      "unverifiedExecutionCases",
    ];
    if (!counts.every((key) => Number.isSafeInteger(data[key]) && data[key] >= 0)) return false;
    const nonSkipped = data.completedCases - data.skippedCases;
    if (
      data.attemptedCases <= 0 ||
      nonSkipped <= 0 ||
      data.verifiedExecutionCases + data.unverifiedExecutionCases !== nonSkipped ||
      data.compileErrorCases + data.compileTimeoutCases > data.unverifiedExecutionCases
    )
      return false;
    if (data.compilerPathVerified === true)
      return (
        data.executionCompilerPath === "ir" && data.verifiedExecutionCases > 0 && data.unverifiedExecutionCases === 0
      );
    return data.compilerPathVerified === false && ["unknown", "mixed"].includes(data.executionCompilerPath);
  };

  const readData = (data, field, source = read().backend) => {
    if (source === DIRECT) return data;
    if (!measuredIrData(data, BACKENDS[source].target))
      throw new Error("conformance data is unmeasured, unavailable or belongs to another backend");
    if (!field) return data;
    if (!Object.hasOwn(data, field)) throw new Error("conformance data envelope is incomplete");
    return data[field];
  };

  const fetchData = async (href, field, source = read().backend) => {
    const response = await global.fetch(dataUrl(href, source));
    if (!response.ok) throw new Error("Conformance data unavailable");
    return readData(await response.json(), field, source);
  };

  /** The artifact of every shown backend that has one, as `{ backend, label, data }`. */
  const fetchShown = async (href, field) => {
    const results = await Promise.all(
      read().shown.map((backend) =>
        fetchData(href, field, backend).then(
          (data) => ({ backend, label: BACKENDS[backend].label, data }),
          () => null,
        ),
      ),
    );
    return results.filter(Boolean);
  };

  /**
   * What several targets did with the same tests, `results` as `{ label, pass, total, … }`: the counts of the lowest one,
   * with a text that names the targets only where they differ or where one of `labels` was not measured.
   */
  const lowestOf = (results, labels = read().shown.map((backend) => BACKENDS[backend].label)) => {
    const rate = ({ pass, total }) => (total > 0 ? pass / total : 0);
    const count = ({ pass, total }) => `${pass.toLocaleString()} / ${total.toLocaleString()}`;
    const unmeasured = labels.filter((label) => !results.some((result) => result.label === label));
    const agree = unmeasured.length === 0 && new Set(results.map(count)).size === 1;
    const texts = [
      ...results.map((result) => `${result.label} ${count(result)}`),
      ...unmeasured.map((label) => `${label} not measured`),
    ];
    return {
      ...results.reduce((lowest, result) => (rate(result) < rate(lowest) ? result : lowest)),
      countText: agree ? count(results[0]) : texts.join(" · "),
    };
  };

  /** The full provenance of a backend's report, for the report page. */
  const measurementLabel = (data, source = read().backend) => {
    const { label, target } = BACKENDS[source];
    if (!measuredIrData(data, target)) return `${label} · not measured yet`;
    return (
      `${label} · measured ${data.completedCases} cases / ${data.attemptedCases} compiler attempts` +
      ` · verified IR executions ${data.verifiedExecutionCases}` +
      ` · unverified cases ${data.unverifiedExecutionCases}` +
      ` · source ${data.baseline_sha || "unknown"} · ${data.timestamp || "date unknown"}`
    );
  };

  // #7616: the merge queue's measurement of the current edition at a commit later than the full
  // run's, with its own commit and date. Every figure the page draws, sums or scales stays the full
  // run's, which measurementLabel names.
  const currentEditionLabel = (envelope) => {
    const row = envelope.currentEdition;
    if (!row) return "";
    return (
      " · newer " +
      row.edition +
      " measurement (edition only): " +
      row.pass +
      " / " +
      row.total +
      " pass (" +
      row.pct +
      "%) · source " +
      row.sourceSha +
      " · " +
      row.measuredAt +
      " · all other figures are the full run's"
    );
  };

  /** Sets a provenance line, then appends the newer current-edition measurement when one is published. */
  const showProvenance = (node, label, editionsHref, source) => {
    node.textContent = label;
    fetchData(editionsHref, undefined, source)
      .then((envelope) => {
        if (node.textContent === label) node.textContent = label + currentEditionLabel(envelope);
      })
      .catch(() => {});
  };

  global.t262ViewState = {
    BACKENDS,
    DIRECT,
    ALL,
    targets,
    bars,
    sizes,
    read,
    write,
    linkTo,
    renderBackendSwitch,
    dataUrl,
    readData,
    fetchData,
    fetchShown,
    lowestOf,
    measurementLabel,
    showProvenance,
  };
})(typeof window !== "undefined" ? window : globalThis);
