import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const source = readFileSync(resolve(import.meta.dirname, "../website/components/t262-view-state.js"), "utf8");
function page(query = "", { hash = "", stored, navigation = "navigate" } = {}) {
  let url = new URL(`https://website.test/project/${query}${hash}`);
  const requests = [];
  let reloads = 0;
  const location = {
    get href() {
      return url.href;
    },
    get origin() {
      return url.origin;
    },
    get search() {
      return url.search;
    },
    get pathname() {
      return url.pathname;
    },
    get hash() {
      return url.hash;
    },
    reload() {
      reloads++;
    },
    replace(next) {
      url = new URL(next, url);
      reloads++;
    },
  };
  const storage = new Map(stored ? [["js2-target", stored]] : []);
  const listeners = {};
  const window = {
    location,
    localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    performance: { getEntriesByType: () => [{ type: navigation }] },
    Event,
    addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
    dispatchEvent: ({ type }) => listeners[type]?.forEach((listener) => listener()),
    document: { baseURI: "https://website.test/project/" },
    history: {
      state: { preserved: true },
      replaceState(_state, _unused, next) {
        url = new URL(next, url);
      },
    },
    fetch: async (href) => {
      requests.push(href);
      return { ok: true, json: async () => ({ compilerPath: "ir", compilerPathVerified: false }) };
    },
  };
  vm.runInNewContext(source, { window, URL, URLSearchParams });
  return { state: window.t262ViewState, window, requests, storage, href: () => url.href, reloads: () => reloads };
}

describe("the target of the whole website (#11021)", () => {
  const shown = (view) => [...view.state.read().shown];

  it("is every target until the visitor or a link chooses one", () => {
    assert.deepEqual(shown(page()), ["wasmgc", "linear", "native"]);
    assert.deepEqual(shown(page("?target=unknown")), ["wasmgc", "linear", "native"]);
    assert.deepEqual(shown(page("?target=native")), ["native"]);
    assert.equal(page("?target=native").state.read().backend, "native");
  });

  it("is remembered for the other pages, and their address names it", () => {
    const view = page("?keep=yes", { hash: "#part" });
    let changes = 0;
    view.state.targets.onChange(() => changes++);
    view.state.targets.choose("linear");
    view.state.targets.choose("linear");
    assert.equal(changes, 1);
    assert.equal(new URL(view.href()).search + new URL(view.href()).hash, "?keep=yes&target=linear#part");
    const next = page("", { stored: view.storage.get("js2-target") });
    assert.deepEqual(shown(next), ["linear"]);
    assert.equal(new URL(next.href()).search, "?target=linear");
    next.state.targets.choose("all");
    assert.equal(new URL(next.href()).search, "");
  });

  it("follows an opened link, but not the old address of a page one returns to", () => {
    assert.deepEqual(shown(page("?target=native", { stored: "linear" })), ["native"]);
    for (const navigation of ["reload", "back_forward"])
      assert.deepEqual(shown(page("?target=native", { stored: "linear", navigation })), ["linear"]);
  });

  it("names the targets only where their counts differ", () => {
    const { lowestOf } = page().state;
    const [a, b] = [{ label: "A", pass: 2, total: 2 }, { label: "B", pass: 1, total: 2 }]; // prettier-ignore
    assert.equal(lowestOf([a, { ...a, label: "C" }], ["A", "C"]).countText, "2 / 2");
    assert.equal(lowestOf([a, b], ["A", "B"]).countText, "A 2 / 2 · B 1 / 2");
    assert.equal(lowestOf([a, b], ["A", "B"]).pass, 1);
  });
});

describe("website conformance data selection", () => {
  it("shows the details of WasmGC unless the address names another target", () => {
    for (const query of ["", "?backend=", "?backend=wasmgc", "?backend=unknown", "?edition=ES2015"])
      assert.equal(page(query).state.read().backend, "wasmgc", query);
    for (const backend of ["linear", "native"]) assert.equal(page(`?backend=${backend}`).state.read().backend, backend);
  });

  it("has no view of the older compiler path or the JS host (#9212)", () => {
    for (const query of ["?ir=0", "?ir=", "?mode=host", "?mode=standalone&ir=0"]) {
      const view = page(query);
      assert.deepEqual([view.state.read().backend, view.state.read().edition], ["wasmgc", null]);
      view.state.write({ edition: "ES5" });
      assert.equal(new URL(view.href()).search, "?edition=ES5");
    }
  });

  it("keeps backend, unrelated query and hash when the edition changes", () => {
    const view = page("?backend=linear&edition=ES2015&keep=yes", { hash: "#language" });
    view.state.write({ edition: "ES5" });
    const url = new URL(view.href());
    assert.equal(url.searchParams.get("backend"), "linear");
    assert.equal(url.searchParams.get("edition"), "ES5");
    assert.equal(url.searchParams.get("keep"), "yes");
    assert.equal(url.hash, "#language");
    view.state.write({ edition: "overall" });
    assert.equal(new URL(view.href()).searchParams.has("edition"), false);
  });

  it("carries the view and the destination's query and hash to the other surface", () => {
    const { state } = page("?backend=linear&edition=ES2020");
    assert.equal(
      state.linkTo("./benchmarks/report.html?keep=yes#errors"),
      "./benchmarks/report.html?keep=yes&backend=linear&edition=ES2020#errors",
    );
    assert.equal(state.linkTo("/", { backend: "wasmgc", edition: "overall" }), "/");
  });

  it("switches with links that take the current edition along", () => {
    const view = page("?backend=linear");
    const element = () => ({
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      addEventListener(_type, listener) {
        this.click = listener;
      },
      append(...children) {
        this.children = children;
      },
    });
    view.window.document.createElement = element;
    let links;
    view.state.renderBackendSwitch({ replaceChildren: (...nodes) => (links = nodes) }, "#goals", [
      "wasmgc",
      "linear",
      "native",
    ]);
    assert.deepEqual(
      links.map((link) => link.children[0]),
      ["WasmGC", "Linear memory", "Native"],
    );
    assert.deepEqual(
      links.map((link) => link.attributes["aria-current"]),
      [undefined, "true", undefined],
    );
    assert.equal(links[0].href, "/project/#goals");
    view.state.write({ edition: "ES2015" });
    links[0].click();
    assert.equal(links[0].href, "/project/?edition=ES2015#goals");
  });

  it("ships placeholder statuses that name what replaces them", () => {
    const results = resolve(import.meta.dirname, "../benchmarks/results");
    const read = (name) => JSON.parse(readFileSync(resolve(results, name), "utf8"));
    const standalone = read("test262-standalone-ir-status.json");
    const host = read("test262-ir-status.json");
    assert.equal(standalone.state, "unavailable");
    assert.equal(host.state, "unavailable");
    assert.equal(standalone.reason, "Placeholder: deploy-pages replaces it with the latest completed IR measurement.");
    assert.equal(host.reason, "The JS-host lane is retired; it has no IR measurement.");
  });

  it("routes every artifact to the selected backend's folder", () => {
    const results = "https://website.test/project/benchmarks/results";
    for (const [file, wasmgc, linear] of [
      [
        "test262-standalone-report.json",
        "test262-standalone-ir-report.json",
        "ir/linear/test262-standalone-ir-report.json",
      ],
      [
        "test262-standalone-editions.json",
        "ir/test262-standalone-editions.json",
        "ir/linear/test262-standalone-editions.json",
      ],
      [
        "test262-category-editions.json",
        "ir/test262-category-editions.json",
        "ir/linear/test262-category-editions.json",
      ],
      ["runs/standalone-index.json", "ir/runs/standalone-index.json", "ir/linear/runs/standalone-index.json"],
    ]) {
      const href = `./benchmarks/results/${file}`;
      assert.equal(page("").state.dataUrl(href), `${results}/${wasmgc}`);
      assert.equal(page("?backend=linear").state.dataUrl(href), `${results}/${linear}`);
      assert.equal(page("?backend=native").state.dataUrl(href), `${results}/${linear.replace("linear", "native")}`);
      // The trend graph asks for a lane by name, whatever the page shows.
      assert.equal(page("").state.dataUrl(href, "linear"), `${results}/${linear}`);
      assert.equal(page("").state.dataUrl(href, "direct"), href);
    }
    assert.throws(() => page("").state.dataUrl("https://raw.githubusercontent.com/legacy/report.json"));
  });

  it("refuses another backend's measurement and reports a missing one", async () => {
    const view = page("?backend=linear");
    await assert.rejects(view.state.fetchData("./benchmarks/results/test262-standalone-report.json"));
    view.window.fetch = async () => ({ ok: false, json: async () => ({}) });
    await assert.rejects(view.state.fetchData("./benchmarks/results/test262-standalone-report.json"));
    assert.deepEqual(view.requests, [
      "https://website.test/project/benchmarks/results/ir/linear/test262-standalone-ir-report.json",
    ]);
    assert.equal(view.state.measurementLabel({}), "Linear memory · not measured yet");
  });

  it("refuses unlabelled, request-only, unknown-execution and incomplete IR envelopes", () => {
    const view = page("");
    for (const payload of [
      { summary: {} },
      { compilerPath: "ir" },
      { compilerPath: "ir", compilerPathVerified: false, executionCompilerPath: "ir" },
      { compilerPath: "ir", compilerPathVerified: true, executionCompilerPath: "unknown" },
    ]) {
      assert.throws(() => view.state.readData(payload));
    }
    const metadata = { compilerPath: "ir", compilerPathVerified: true, executionCompilerPath: "ir" };
    assert.throws(() => view.state.readData(metadata, "editions"));
    // A path label plus an empty format envelope is not measured data.
    const envelope = { ...metadata, editions: [] };
    assert.throws(() => view.state.readData(envelope, "editions"));
  });

  it("accepts a synthetic measured all-compile-error envelope without claiming verified execution", () => {
    const view = page("");
    // Synthetic reader-contract control only: not an actual compiler run,
    // corpus result, published measurement or execution proof.
    const rows = [
      { status: "compile_error", execution: "unknown" },
      { status: "compile_timeout", execution: "unknown" },
      { status: "compile_error", execution: "unknown" },
    ];
    const envelope = {
      compilerPath: "ir",
      requestedCompilerPath: "ir",
      measurementState: "measured",
      compilerPathVerified: false,
      executionCompilerPath: "unknown",
      mode: { target: "standalone" },
      attemptedCases: rows.length,
      completedCases: rows.length,
      skippedCases: rows.filter((row) => row.status === "skip").length,
      compileErrorCases: rows.filter((row) => row.status === "compile_error").length,
      compileTimeoutCases: rows.filter((row) => row.status === "compile_timeout").length,
      verifiedExecutionCases: rows.filter((row) => row.execution === "ir").length,
      unverifiedExecutionCases: rows.filter((row) => row.execution === "unknown").length,
      editions: [],
    };
    assert.equal(envelope.verifiedExecutionCases, 0);
    assert.equal(envelope.unverifiedExecutionCases, rows.length);
    assert.equal(view.state.readData(envelope, "editions"), envelope.editions);
    assert.equal(view.state.readData(envelope), envelope);
    assert.match(view.state.measurementLabel(envelope), /verified IR executions 0/);
    assert.throws(() => view.state.readData(envelope, "editions", "linear"));
    assert.throws(() => view.state.readData({ ...envelope, attemptedCases: 0 }, "editions"));
    assert.throws(() => view.state.readData({ ...envelope, compilerPathVerified: true }, "editions"));
  });

  it("accepts a synthetic measured verified envelope only with matching count and runtime identity", () => {
    const view = page("");
    // A failed runtime case can still have a verified compiler path. These
    // synthetic row identities establish counts only for this format control.
    const rows = [
      { status: "pass", execution: "ir" },
      { status: "runtime_error", execution: "ir" },
    ];
    const envelope = {
      compilerPath: "ir",
      requestedCompilerPath: "ir",
      measurementState: "measured",
      compilerPathVerified: true,
      executionCompilerPath: "ir",
      mode: { target: "standalone" },
      attemptedCases: rows.length,
      completedCases: rows.length,
      skippedCases: rows.filter((row) => row.status === "skip").length,
      compileErrorCases: rows.filter((row) => row.status === "compile_error").length,
      compileTimeoutCases: rows.filter((row) => row.status === "compile_timeout").length,
      verifiedExecutionCases: rows.filter((row) => row.execution === "ir").length,
      unverifiedExecutionCases: rows.filter((row) => row.execution === "unknown").length,
      editions: [],
    };
    assert.equal(envelope.verifiedExecutionCases, rows.length);
    assert.equal(envelope.unverifiedExecutionCases, 0);
    assert.equal(view.state.readData(envelope, "editions"), envelope.editions);
    assert.equal(view.state.readData(envelope), envelope);
    assert.throws(() => view.state.readData(envelope, "editions", "linear"));
    assert.throws(() => view.state.readData({ ...envelope, requestedCompilerPath: "legacy" }, "editions"));
    assert.throws(() => view.state.readData({ ...envelope, verifiedExecutionCases: rows.length - 1 }, "editions"));
    assert.throws(() => view.state.readData({ ...envelope, executionCompilerPath: "unknown" }, "editions"));
  });
});

it("draws a backend's overall history from report-shaped rows", () => {
  const trend = readFileSync(resolve(import.meta.dirname, "../website/components/t262-conformance-trend.js"), "utf8");
  assert.match(trend, /pass: run\?\.pass \?\? run\?\.summary\?\.pass,/);
  assert.match(trend, /total: run\?\.total \?\? run\?\.summary\?\.total,/);
});

describe("the trend graph's lanes", () => {
  it("plots each published ledger on the WasmGC lane's ES5 series only", async () => {
    const { es5IrCheckpoints } = await import("../website/components/t262-es5-checkpoints.js");
    const { t262BackendHistory } = await import("../website/components/t262-conformance-trend.js");
    const future = { timestampRaw: "2027-01-01T00:00:00Z", pass: 8100, total: 9029 };
    const series = (scope, backend) => t262BackendHistory([future], (row) => row, scope, backend);
    const irPoints = series("ES5", "wasmgc");
    for (const { timestamp, ledger } of es5IrCheckpoints) {
      const file = new URL(`../website/public/benchmarks/checkpoints/${ledger}`, import.meta.url);
      const rows = gunzipSync(readFileSync(file)).toString().trimEnd().split("\n").slice(1);
      const passed = rows.filter((row) => row.split("\t")[1] === "pass").length;
      const atCheckpoint = (point) => point.timestamp === timestamp;
      const point = irPoints.find(atCheckpoint);
      assert.equal(point.pass, passed);
      assert.equal(point.total, rows.length);
      assert.equal(point.rate, (passed / rows.length) * 100);
      for (const [scope, backend] of [
        ["ES5", "linear"],
        ["ES2015", "wasmgc"],
        ["overall", "wasmgc"],
        ["ES3 / Core", "wasmgc"],
      ]) {
        assert.equal(series(scope, backend).some(atCheckpoint), false);
      }
    }
    assert.equal(irPoints.find((point) => point.timestamp === future.timestampRaw).pass, future.pass);
  });

  it("names the newest measured run of a lane, whichever file shape it has", async () => {
    const { t262LatestMeasurement } = await import("../website/components/t262-conformance-trend.js");
    const extract = (run) => ({ pass: run.pass, total: run.total, timestampRaw: run.timestamp });
    const latest = t262LatestMeasurement(
      [
        { timestamp: "20261224-183453", gitHash: "d554daa4", pass: 88, total: 100 },
        { timestamp: "2026-12-20T00:00:00Z", baseline_sha: "a".repeat(40), pass: 50, total: 100 },
      ],
      extract,
    );
    assert.deepEqual(latest, { rate: 88, sha: "d554daa4", date: new Date("2026-12-24T18:34:53Z") });
    assert.equal(t262LatestMeasurement(null, extract), null);
  });
});
