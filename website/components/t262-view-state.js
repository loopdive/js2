/**
 * Shared ?backend= / ?edition= URL state and test262 data access for the two
 * conformance surfaces (website/index.html and
 * website/public/benchmarks/report.html).
 *
 *   /?backend=linear&edition=ES2015
 *   /benchmarks/report.html?edition=ES2020
 *
 * Every figure comes from the IR compiler path. The visitor chooses the memory
 * model of the compiled program: WasmGC (the default) or linear memory (#9212),
 * or the program for linear memory built as a native executable (#9904).
 * The older lanes (direct codegen, JS host) are history the trend graph draws
 * in the background; no view shows them in detail.
 *
 * Loaded as a plain (non-module) script so page inline scripts can call it
 * synchronously; it attaches `window.t262ViewState`.
 *
 * The edition value is whatever scope string the <t262-edition-timeline>
 * itself uses ("overall", "overall+proposal", "ES2015", "ES3 / Core", …), so a
 * URL round-trips exactly. Callers MUST validate an incoming edition against
 * the timeline's own scope map before applying it — an unknown scope would
 * otherwise leave the slider showing a selection nothing else honours.
 */
(function attachT262ViewState(global) {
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

  /** Reads the URL knobs. An unknown backend is the default one; a missing edition is null. */
  const read = () => {
    const search = params();
    const backend = (search.get("backend") || "").trim().toLowerCase();
    return {
      backend: Object.hasOwn(BACKENDS, backend) ? backend : "wasmgc",
      edition: (search.get("edition") || "").trim() || null,
    };
  };

  // Defaults (WasmGC, overall) are dropped so a shared URL only names what differs.
  const applyKnobs = (search, { backend, edition }) => {
    if (backend === "wasmgc") search.delete("backend");
    else search.set("backend", backend);
    if (edition && edition !== "overall") search.set("edition", edition);
    else search.delete("edition");
    for (const name of RETIRED_PARAMS) search.delete(name);
  };

  /**
   * Writes the edition back with replaceState — the slider is not navigation,
   * so it must not stack history entries the Back button then has to unwind.
   */
  const write = ({ edition }) => {
    const search = params();
    applyKnobs(search, { backend: read().backend, edition });
    const query = search.toString();
    const next = `${global.location.pathname}${query ? `?${query}` : ""}${global.location.hash || ""}`;
    try {
      global.history.replaceState(global.history.state, "", next);
    } catch {
      // Non-browser / sandboxed context (file:// in some engines) — the knobs
      // still work, they just don't survive a reload.
    }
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
   * Fills `node` with the switch between the backends. The choices are links:
   * each opens a fresh document, so no figure of one backend survives on the
   * other's page. A click takes the edition selected at that moment along.
   */
  const renderBackendSwitch = (node, hash = "") => {
    const selected = read().backend;
    const links = Object.entries(BACKENDS).map(([backend, { label, note }]) => {
      const link = global.document.createElement("a");
      const target = () => linkTo(`${global.location.pathname}${global.location.search}${hash}`, { backend });
      link.href = target();
      link.addEventListener("click", () => (link.href = target()));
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

  /** The full provenance of a backend's report, for the report page. */
  const measurementLabel = (data) => {
    const { label, target } = BACKENDS[read().backend];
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
  const showProvenance = (node, label, editionsHref) => {
    node.textContent = label;
    fetchData(editionsHref)
      .then((envelope) => {
        if (node.textContent === label) node.textContent = label + currentEditionLabel(envelope);
      })
      .catch(() => {});
  };

  global.t262ViewState = {
    BACKENDS,
    DIRECT,
    read,
    write,
    linkTo,
    renderBackendSwitch,
    dataUrl,
    readData,
    fetchData,
    measurementLabel,
    showProvenance,
  };
})(typeof window !== "undefined" ? window : globalThis);
