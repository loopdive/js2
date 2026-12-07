import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const source = readFileSync(resolve(import.meta.dirname, "../website/components/t262-view-state.js"), "utf8");
function page(query = "", hash = "") {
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
  const window = {
    location,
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
  return { state: window.t262ViewState, window, requests, href: () => url.href, reloads: () => reloads };
}

const unavailableStatus = (reason) => async () => ({
  ok: true,
  json: async () => ({
    schema: "test262-compiler-path-status-v1",
    compilerPath: "ir",
    state: "unavailable",
    reason,
  }),
});

describe("website IR data selection", () => {
  it("opens on the IR view and keeps the legacy view reachable", () => {
    for (const query of ["", "?ir=1", "?edition=ES2015"]) assert.equal(page(query).state.read().ir, true, query);
    // A bare `?ir` is `?ir=` to URLSearchParams.
    for (const query of ["?ir", "?ir=", "?ir=0", "?mode=host", "?mode=host&ir=1"])
      assert.equal(page(query).state.read().ir, false, query);
  });

  it("writes only the legacy choice and round-trips both views", () => {
    const view = page("?edition=ES2015");
    view.state.write({ ir: false });
    assert.equal(new URL(view.href()).searchParams.get("ir"), "0");
    assert.equal(view.state.read().ir, false);
    view.state.write({ ir: true });
    assert.equal(new URL(view.href()).searchParams.has("ir"), false);
    assert.equal(new URL(view.href()).searchParams.get("edition"), "ES2015");
    assert.equal(view.state.read().ir, true);
  });

  it("keeps lane, edition, unrelated query and hash when switching path and reloading", () => {
    const view = page("?ir=0&edition=ES2015&keep=yes", "#language");
    view.state.selectIr(true);
    const selected = new URL(view.href());
    assert.equal(selected.searchParams.has("ir"), false);
    assert.equal(selected.searchParams.get("edition"), "ES2015");
    assert.equal(selected.searchParams.get("keep"), "yes");
    assert.equal(selected.hash, "#language");
    assert.equal(view.reloads(), 1);
    view.state.selectIr(false);
    assert.equal(new URL(view.href()).searchParams.get("ir"), "0");
    assert.equal(view.reloads(), 2);
    view.state.write({ mode: "host", ir: false });
    assert.equal(new URL(view.href()).searchParams.get("ir"), "0");
    assert.equal(new URL(view.href()).searchParams.get("mode"), "host");
    assert.equal(view.state.read().ir, false);
  });

  it("reloads an IR document with an unavailable status as the legacy view", async () => {
    const view = page("?edition=ES5");
    // Even when replaceState is unavailable, the navigation itself carries ir=0,
    // so the legacy document cannot reload back into the IR view.
    view.window.history.replaceState = () => {
      throw new Error("SecurityError");
    };
    view.window.fetch = unavailableStatus("Placeholder");
    const node = { hidden: true, textContent: "" };
    await view.state.applyIrStatus("./benchmarks/results", "standalone", node);
    assert.equal(view.reloads(), 1);
    assert.equal(new URL(view.href()).searchParams.get("ir"), "0");
    assert.equal(new URL(view.href()).searchParams.get("edition"), "ES5");
    assert.equal(view.state.read().ir, false);
    assert.equal(node.hidden, true);
  });

  it("shows an unavailable status reason above the legacy numbers without reloading", async () => {
    for (const query of ["?ir=0", "?mode=host"]) {
      const view = page(query);
      view.window.fetch = unavailableStatus("Placeholder");
      const node = { hidden: true, textContent: "" };
      await view.state.applyIrStatus("./benchmarks/results", "standalone", node);
      assert.equal(view.reloads(), 0);
      assert.equal(node.hidden, false);
      assert.equal(node.textContent, "Placeholder");
    }
  });

  it("keeps the IR document when the status reports a measurement", async () => {
    const view = page("");
    view.window.fetch = async () => ({ ok: true, json: async () => ({ compilerPath: "ir", state: "measured" }) });
    const node = { hidden: true, textContent: "" };
    await view.state.applyIrStatus("./benchmarks/results", "standalone", node);
    assert.equal(view.reloads(), 0);
    assert.equal(view.state.read().ir, true);
    assert.equal(node.hidden, true);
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

  it("round-trips IR and destination query/hash between the two surfaces", () => {
    const view = page("?ir=0");
    const link = view.state.linkTo("./benchmarks/report.html?keep=yes#errors", { mode: "host", edition: "ES2020" });
    const next = new URL(link, view.href());
    assert.equal(next.searchParams.get("ir"), "0");
    assert.equal(next.searchParams.get("mode"), "host");
    assert.equal(next.searchParams.get("edition"), "ES2020");
    assert.equal(next.searchParams.get("keep"), "yes");
    assert.equal(next.hash, "#errors");
  });

  it("leaves historical URLs and unlabelled payloads unchanged when IR is off", () => {
    const view = page("?ir=0");
    const historical = [{ edition: "ES2015" }];
    assert.equal(
      view.state.dataUrl("./benchmarks/results/test262-report.json"),
      "./benchmarks/results/test262-report.json",
    );
    assert.equal(view.state.readData(historical, "editions"), historical);
    assert.equal(
      view.state.linkTo("./benchmarks/report.html", { mode: "standalone", edition: "overall" }),
      "./benchmarks/report.html?ir=0",
    );
  });

  it("routes reports, editions and history only to isolated IR artifacts", () => {
    const view = page("?ir=1");
    assert.equal(
      view.state.dataUrl("./benchmarks/results/test262-report.json"),
      "https://website.test/project/benchmarks/results/test262-ir-report.json",
    );
    assert.equal(
      view.state.dataUrl("./benchmarks/results/test262-standalone-report.json"),
      "https://website.test/project/benchmarks/results/test262-standalone-ir-report.json",
    );
    assert.equal(
      view.state.dataUrl("./benchmarks/results/test262-editions.json"),
      "https://website.test/project/benchmarks/results/ir/test262-editions.json",
    );
    assert.equal(
      view.state.dataUrl("./benchmarks/results/runs/index.json"),
      "https://website.test/project/benchmarks/results/ir/runs/index.json",
    );
    assert.throws(() => view.state.dataUrl("https://raw.githubusercontent.com/legacy/report.json"));
  });

  it("routes every per-edition and strict-mode source of the standalone view to an IR artifact", () => {
    const view = page("?ir=1");
    const results = "https://website.test/project/benchmarks/results";
    // Edition bars, per-edition headline, edition trend, the report's edition
    // filters, and the report that carries `strict_summary`.
    for (const [regular, ir] of [
      ["test262-standalone-editions.json", "ir/test262-standalone-editions.json"],
      ["runs/standalone-editions-index.json", "ir/runs/standalone-editions-index.json"],
      ["runs/standalone-index.json", "ir/runs/standalone-index.json"],
      ["test262-category-editions.json", "ir/test262-category-editions.json"],
      ["test262-file-editions.json", "ir/test262-file-editions.json"],
      ["test262-standalone-report.json", "test262-standalone-ir-report.json"],
    ])
      assert.equal(view.state.dataUrl(`./benchmarks/results/${regular}`), `${results}/${ir}`);
  });

  it("reads lane-neutral edition maps from the standalone measurement but keeps editions lane-bound", async () => {
    const view = page("?ir=1");
    const envelope = {
      compilerPath: "ir",
      requestedCompilerPath: "ir",
      measurementState: "measured",
      compilerPathVerified: false,
      executionCompilerPath: "unknown",
      mode: { target: "standalone" },
      attemptedCases: 1,
      completedCases: 1,
      skippedCases: 0,
      compileErrorCases: 1,
      compileTimeoutCases: 0,
      verifiedExecutionCases: 0,
      unverifiedExecutionCases: 1,
      editions: [{ edition: "ES5", pass: 0, total: 1 }],
      data: { editions: ["ES5"], files: {} },
    };
    view.window.fetch = async (href) => {
      view.requests.push(href);
      return { ok: true, json: async () => envelope };
    };
    const base = "./benchmarks/results";
    assert.equal(await view.state.fetchData(`${base}/test262-file-editions.json`, "data"), envelope.data);
    assert.equal(await view.state.fetchData(`${base}/test262-category-editions.json`, "data"), envelope.data);
    assert.equal(await view.state.fetchData(`${base}/test262-standalone-editions.json`, "editions"), envelope.editions);
    await assert.rejects(view.state.fetchData(`${base}/test262-editions.json`, "editions"));
    // An absent artifact is an error for the caller to show as unmeasured, never a regular-lane request.
    view.window.fetch = async (href) => {
      view.requests.push(href);
      return { ok: false, json: async () => ({}) };
    };
    await assert.rejects(view.state.fetchData(`${base}/test262-standalone-editions.json`, "editions"));
    assert.ok(view.requests.every((href) => href.includes("/results/ir/")));
  });

  it("refuses unlabelled, request-only, unknown-execution and incomplete IR envelopes", () => {
    const view = page("?ir=1");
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
    const view = page("?ir=1");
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
    assert.equal(view.state.readData(envelope, "editions", "standalone"), envelope.editions);
    assert.equal(view.state.readData(envelope, undefined, "standalone"), envelope);
    assert.match(view.state.irMeasurementLabel(envelope, "standalone"), /verified IR executions 0/);
    assert.throws(() => view.state.readData(envelope, "editions", "gc"));
    assert.throws(() => view.state.readData({ ...envelope, attemptedCases: 0 }, "editions", "standalone"));
    assert.throws(() => view.state.readData({ ...envelope, compilerPathVerified: true }, "editions", "standalone"));
  });

  it("accepts a synthetic measured verified envelope only with matching count and runtime identity", () => {
    const view = page("?ir=1");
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
    assert.equal(view.state.readData(envelope, "editions", "standalone"), envelope.editions);
    assert.equal(view.state.readData(envelope, undefined, "standalone"), envelope);
    assert.throws(() => view.state.readData(envelope, "editions", "gc"));
    assert.throws(() =>
      view.state.readData({ ...envelope, requestedCompilerPath: "legacy" }, "editions", "standalone"),
    );
    assert.throws(() =>
      view.state.readData({ ...envelope, verifiedExecutionCases: rows.length - 1 }, "editions", "standalone"),
    );
    assert.throws(() =>
      view.state.readData({ ...envelope, executionCompilerPath: "unknown" }, "editions", "standalone"),
    );
  });

  it("rejects request-only fetch data without reading historical report URLs", async () => {
    const view = page("?ir=1");
    await assert.rejects(view.state.fetchData("./benchmarks/results/test262-report.json"));
    assert.deepEqual(view.requests, ["https://website.test/project/benchmarks/results/test262-ir-report.json"]);
  });

  it("reads a separate unavailable status without creating measured data", async () => {
    const view = page("?ir=1");
    view.window.fetch = async (href) => {
      view.requests.push(href);
      return {
        ok: true,
        json: async () => ({
          schema: "test262-compiler-path-status-v1",
          compilerPath: "ir",
          compilerPathVerified: false,
          executionCompilerPath: "unknown",
          state: "unavailable",
          reason: "IR-only compiler API unavailable",
        }),
      };
    };
    assert.equal(await view.state.irStatus("./benchmarks/results", "standalone"), "IR-only compiler API unavailable");
    assert.deepEqual(view.requests, ["./benchmarks/results/test262-standalone-ir-status.json"]);
  });
});

it("keeps historical measurement detail out of IR without removing source links", () => {
  const html = readFileSync(resolve(import.meta.dirname, "../website/index.html"), "utf8");
  const start = html.indexOf("// Measurement details have no IR dataset contract yet.");
  const end = html.indexOf('if (!details.querySelector(".feat-test262-paths"))', start);
  assert.ok(start >= 0 && end > start, "actual landing measurement-link branch is present");
  const branch = html.slice(start, end);
  const node = (tag = "div") => ({
    tag,
    className: "",
    children: [],
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
    },
    querySelector(selector) {
      return (
        this.children.find((child) =>
          selector.startsWith(".") ? child.className === selector.slice(1) : child.tag === selector,
        ) ?? null
      );
    },
    remove() {
      this.parent.children = this.parent.children.filter((child) => child !== this);
    },
  });
  const details = node();
  const sources = node();
  sources.className = "feat-test262-paths";
  details.appendChild(sources);
  const existing = node();
  existing.className = "feat-report-link";
  details.appendChild(existing);
  const context = {
    details,
    paths: ["language/functions"],
    pass: 2,
    total: 3,
    document: { createElement: node },
    IR_SELECTED: true,
  };
  vm.runInNewContext(branch, context);
  assert.equal(details.querySelector(".feat-report-link"), null);
  assert.equal(details.querySelector(".feat-test262-paths"), sources);
  vm.runInNewContext(branch, context);
  assert.equal(details.children.length, 1);
  context.IR_SELECTED = false;
  vm.runInNewContext(branch, context);
  const link = details.querySelector(".feat-report-link").querySelector("a");
  assert.equal(link.href, "./benchmarks/feature-report.html?feature=language%2Ffunctions");
  assert.equal(link.textContent, "View test results (2/3) →");
  assert.equal(details.querySelector(".feat-test262-paths"), sources);
});

it("words a missing IR edition or strict figure as unmeasured on the shared render path", () => {
  const html = readFileSync(resolve(import.meta.dirname, "../website/index.html"), "utf8");
  assert.match(html, /const UNAVAILABLE_LABEL = IR_SELECTED \? "Unmeasured" : "Unavailable";/);
  assert.match(html, /<div class="conformance-unavailable-value">\$\{UNAVAILABLE_LABEL\}<\/div>/);
  assert.match(html, /rateEl\.textContent = UNAVAILABLE_LABEL;/);
  assert.match(html, /IR test262 data is unmeasured for \$\{strictOnly \? "strict " : ""\}\$\{scope\} scope\./);
});

it("draws the IR overall history from report-shaped rows", () => {
  const trend = readFileSync(resolve(import.meta.dirname, "../website/components/t262-conformance-trend.js"), "utf8");
  assert.match(trend, /pass: run\?\.pass \?\? run\?\.summary\?\.pass,/);
  assert.match(trend, /total: run\?\.total \?\? run\?\.summary\?\.total,/);
});

describe("both compiler paths side by side (#7656)", () => {
  const RESULTS = "/project/benchmarks/results";
  const irMeasurement = {
    compilerPath: "ir",
    requestedCompilerPath: "ir",
    measurementState: "measured",
    compilerPathVerified: false,
    executionCompilerPath: "unknown",
    mode: { target: "standalone" },
    attemptedCases: 1000,
    completedCases: 1000,
    skippedCases: 0,
    compileErrorCases: 100,
    compileTimeoutCases: 0,
    verifiedExecutionCases: 0,
    unverifiedExecutionCases: 1000,
    baseline_sha: "1111111111111111111111111111111111111111",
  };
  const summary = (pass, total, ce = 0) => ({ pass, host_free_pass: pass, total, compile_error: ce, skip: 0 });
  const bucket = (edition, pass, total) => ({ edition, pass, fail: total - pass, ce: 0, skip: 0, total });
  // Every figure differs between the paths, so a figure under the wrong label is a different number.
  const published = () => ({
    [`${RESULTS}/test262-standalone-ir-report.json`]: {
      ...irMeasurement,
      timestamp: "2026-11-20T04:00:00.000Z",
      summary: summary(310, 1000, 100),
      strict_summary: summary(280, 900, 90),
      full_summary: summary(315, 1100, 120),
      scope_summaries: { standard: summary(300, 950, 95) },
    },
    [`${RESULTS}/ir/test262-standalone-editions.json`]: {
      ...irMeasurement,
      editions: [
        bucket("ES5", 120, 200),
        bucket("ES2015", 90, 300),
        bucket("ES2016", 5, 50),
        bucket("Proposals", 3, 40),
      ],
    },
    [`${RESULTS}/test262-standalone-report.json`]: {
      compilerPath: "legacy",
      baseline_sha: "2222222222222222222222222222222222222222",
      baseline_generated_at: "2026-11-27T03:00:00.000Z",
      summary: summary(880, 1000, 20),
      strict_summary: summary(790, 900, 18),
      full_summary: summary(900, 1100, 30),
      scope_summaries: { standard: summary(850, 950, 19) },
    },
    [`${RESULTS}/test262-standalone-editions.json`]: [
      bucket("ES5", 200, 200),
      bucket("ES2015", 270, 300),
      bucket("ES2016", 40, 50),
      bucket("Proposals", 20, 40),
    ],
  });
  const comparison = async (files, options, query = "") => {
    const { t262LoadPath, t262PathRows } = await import("../website/components/t262-path-comparison.js");
    const view = page(query);
    view.window.fetch = async (href) => {
      const data = files[new URL(href, view.href()).pathname];
      return data === undefined ? { ok: false } : { ok: true, json: async () => structuredClone(data) };
    };
    const paths = await Promise.all(
      [true, false].map((ir) => t262LoadPath(ir, "./benchmarks/results", view.state.fetchData)),
    );
    const rows = t262PathRows(paths, options);
    return { ir: rows.find((row) => row.ir), legacy: rows.find((row) => !row.ir), rows };
  };
  const IR_SOURCE = { sha: "1111111111111111111111111111111111111111", date: "2026-11-20T04:00:00.000Z" };
  const LEGACY_SOURCE = { sha: "2222222222222222222222222222222222222222", date: "2026-11-27T03:00:00.000Z" };
  const count = (summary) => summary && { pass: summary.pass, total: summary.total };
  const figures = async (files, options) => {
    const { ir, legacy } = await comparison(files, options);
    return [count(ir.summary), count(legacy.summary)];
  };
  const changed = (mutate) => {
    const files = published();
    mutate(files);
    return files;
  };

  it("uses the landed ES5 measurement and its own provenance only for its matching scope", async () => {
    const files = published();
    const envelope = files[`${RESULTS}/ir/test262-standalone-editions.json`];
    envelope.currentEdition = {
      edition: "ES5",
      pass: 155,
      total: 201,
      sourceSha: "3".repeat(40),
      measuredAt: "2026-12-03T16:31:55Z",
    };
    const { ir, legacy } = await comparison(files, { scope: "ES5" });
    assert.deepEqual(ir.summary, { pass: 155, total: 201, estimated: false });
    assert.deepEqual(ir.source, { sha: "3".repeat(40), date: "2026-12-03T16:31:55Z" });
    assert.deepEqual(legacy.source, LEGACY_SOURCE);
    for (const options of [{ scope: "ES5", strictOnly: true }, { scope: "ES2015" }, { scope: "overall" }]) {
      assert.deepEqual((await comparison(files, options)).ir, (await comparison(published(), options)).ir);
    }
    envelope.editions.unshift(bucket("ES3", 3, 5));
    assert.deepEqual(count((await comparison(files, { scope: "ES5" })).ir.summary), { pass: 123, total: 205 });
  });

  it("lists both paths' own figures in the default view and in the legacy view alike", async () => {
    for (const query of ["", "?ir=0", "?edition=ES2015"]) {
      const { ir, legacy, rows } = await comparison(published(), { scope: "overall" }, query);
      assert.equal(rows.length, 2, query);
      assert.notEqual(ir.label, legacy.label);
      assert.deepEqual(ir.summary, { pass: 310, total: 1000, estimated: false }, query);
      assert.deepEqual(legacy.summary, { pass: 880, total: 1000, estimated: false }, query);
    }
  });

  it("gives each figure the commit and date of the run that measured it", async () => {
    const { ir, legacy } = await comparison(published(), { scope: "overall" });
    assert.deepEqual(ir.source, IR_SOURCE);
    assert.deepEqual(legacy.source, LEGACY_SOURCE);
  });

  it("follows the scope in view: strict, proposals, Annex B and a cumulative edition", async () => {
    assert.deepEqual(await figures(published(), { scope: "overall", strictOnly: true }), [
      { pass: 280, total: 900 },
      { pass: 790, total: 900 },
    ]);
    assert.deepEqual(await figures(published(), { scope: "overall+proposal" }), [
      { pass: 315, total: 1100 },
      { pass: 900, total: 1100 },
    ]);
    assert.deepEqual(await figures(published(), { scope: "overall", excludeAnnexB: true }), [
      { pass: 300, total: 950 },
      { pass: 850, total: 950 },
    ]);
    // ES5 + ES2015, without the later edition and without proposals.
    assert.deepEqual(await figures(published(), { scope: "ES2015" }), [
      { pass: 210, total: 500 },
      { pass: 470, total: 500 },
    ]);
    assert.deepEqual(await figures(published(), { scope: "ES5" }), [
      { pass: 120, total: 200 },
      { pass: 200, total: 200 },
    ]);
  });

  it("scales a strict edition scope by that path's own strict share", async () => {
    assert.deepEqual(await figures(published(), { scope: "ES2015", strictOnly: true }), [
      // IR: pass 210 × 280/310, fail 290 × 530/590.
      { pass: 190, total: 190 + 261 },
      // Legacy: pass 470 × 790/880, fail 30 × 92/100.
      { pass: 422, total: 422 + 28 },
    ]);
  });

  it("marks only the scaled strict edition figure as an estimate", async () => {
    const estimated = async (options) => {
      const { rows } = await comparison(published(), options);
      return rows.map((row) => row.summary.estimated);
    };
    assert.deepEqual(await estimated({ scope: "ES2015", strictOnly: true }), [true, true]);
    for (const options of [
      { scope: "ES2015" },
      { scope: "overall", strictOnly: true },
      { scope: "overall+proposal" },
      { scope: "overall", excludeAnnexB: true },
    ])
      assert.deepEqual(await estimated(options), [false, false], JSON.stringify(options));
  });

  it("plots each published ledger on the existing ES5 standalone IR series only", async () => {
    const { es5IrCheckpoints } = await import("../website/components/t262-es5-checkpoints.js");
    const { t262StandaloneHistory } = await import("../website/components/t262-conformance-trend.js");
    const future = { timestampRaw: "2027-01-01T00:00:00Z", pass: 8100, total: 9029 };
    const series = (scope, ir) => t262StandaloneHistory([future], (row) => row, scope, ir);
    const irPoints = series("ES5", true);
    for (const { timestamp, ledger } of es5IrCheckpoints) {
      const file = new URL(`../website/public/benchmarks/checkpoints/${ledger}`, import.meta.url);
      const rows = gunzipSync(readFileSync(file)).toString().trimEnd().split("\n").slice(1);
      const passed = rows.filter((row) => row.split("\t")[1] === "pass").length;
      const atCheckpoint = (point) => point.timestamp === timestamp;
      const point = irPoints.find(atCheckpoint);
      assert.equal(point.pass, passed);
      assert.equal(point.total, rows.length);
      assert.equal(point.rate, (passed / rows.length) * 100);
      for (const [scope, ir] of [
        ["ES5", false],
        ["ES2015", true],
        ["overall", true],
        ["ES3 / Core", true],
      ]) {
        assert.equal(series(scope, ir).some(atCheckpoint), false);
      }
    }
    assert.equal(irPoints.find((point) => point.timestamp === future.timestampRaw).pass, future.pass);
  });

  it("keeps the trend on the path the document was loaded for across a lane switch", async () => {
    const { t262FetchRuns } = await import("../website/components/t262-conformance-trend.js");
    const runs = {
      [`${RESULTS}/runs/standalone-index.json`]: [{ pass: 880, total: 1000 }],
      [`${RESULTS}/ir/runs/standalone-index.json`]: { ...irMeasurement, runs: [{ pass: 310, total: 1000 }] },
    };
    const loaded = async (query, switchLane) => {
      const view = page(query);
      view.window.fetch = async (href) => ({
        ok: true,
        json: async () => runs[new URL(href, view.href()).pathname],
      });
      globalThis.t262ViewState = view.state;
      try {
        switchLane(view.state);
        // A fresh URL per document: the component caches a history per page load.
        return await t262FetchRuns(`./benchmarks/results/runs/standalone-index.json?${encodeURIComponent(query)}`);
      } finally {
        delete globalThis.t262ViewState;
      }
    };
    // The host lane is always the legacy view; switching to standalone rewrites the URL without a reload.
    const hostThenStandalone = (state) => {
      state.write({ mode: "standalone" });
      assert.equal(state.read().ir, true);
    };
    assert.deepEqual(await loaded("?mode=host", hostThenStandalone), [{ pass: 880, total: 1000 }]);
    assert.deepEqual(await loaded("?ir=0", () => {}), [{ pass: 880, total: 1000 }]);
    assert.deepEqual(await loaded("", () => {}), [{ pass: 310, total: 1000 }]);
  });

  it("says no measurement for a missing path and leaves the other intact", async () => {
    const withoutIr = changed((files) => {
      delete files[`${RESULTS}/test262-standalone-ir-report.json`];
      delete files[`${RESULTS}/ir/test262-standalone-editions.json`];
    });
    const withoutLegacy = changed((files) => {
      delete files[`${RESULTS}/test262-standalone-report.json`];
      delete files[`${RESULTS}/test262-standalone-editions.json`];
    });
    for (const scope of ["overall", "ES2015"]) {
      const missingIr = await comparison(withoutIr, { scope });
      assert.equal(missingIr.ir.summary, null, scope);
      assert.equal(missingIr.ir.source, null, scope);
      assert.ok(missingIr.legacy.summary.pass > 0, scope);
      assert.deepEqual(missingIr.legacy.source, LEGACY_SOURCE);
      const missingLegacy = await comparison(withoutLegacy, { scope }, "?ir=0");
      assert.equal(missingLegacy.legacy.summary, null, scope);
      assert.equal(missingLegacy.legacy.source, null, scope);
      assert.ok(missingLegacy.ir.summary.pass > 0, scope);
      assert.deepEqual(missingLegacy.ir.source, IR_SOURCE);
    }
  });

  it("never shows a figure whose file belongs to the other path, is unmeasured or is stale", async () => {
    const irReport = `${RESULTS}/test262-standalone-ir-report.json`;
    const legacyReport = `${RESULTS}/test262-standalone-report.json`;
    const irFigure = { pass: 310, total: 1000 };
    const legacyFigure = { pass: 880, total: 1000 };
    const overall = (mutate) => figures(changed(mutate), { scope: "overall" });
    // The legacy file published under the IR name, and the reverse.
    assert.deepEqual(await overall((files) => (files[irReport] = files[legacyReport])), [null, legacyFigure]);
    assert.deepEqual(await overall((files) => (files[legacyReport] = files[irReport])), [irFigure, null]);
    assert.deepEqual(await overall((files) => (files[irReport].measurementState = "unavailable")), [
      null,
      legacyFigure,
    ]);
    assert.deepEqual(await overall((files) => (files[legacyReport].summary.stale = 4)), [irFigure, null]);
    assert.deepEqual(await overall((files) => (files[irReport].summary.total = 0)), [null, legacyFigure]);
  });

  it("keeps edition buckets of another run or path out of an edition figure", async () => {
    const irEditions = `${RESULTS}/ir/test262-standalone-editions.json`;
    const legacyEditions = `${RESULTS}/test262-standalone-editions.json`;
    const legacyFigure = { pass: 470, total: 500 };
    const edition = (mutate) => figures(changed(mutate), { scope: "ES2015" });
    assert.deepEqual(await edition((files) => (files[irEditions].baseline_sha = "3".repeat(40))), [null, legacyFigure]);
    assert.deepEqual(await edition((files) => (files[legacyEditions] = files[irEditions])), [
      { pass: 210, total: 500 },
      null,
    ]);
    assert.deepEqual(await edition((files) => delete files[irEditions]), [null, legacyFigure]);
    // The overall figure does not depend on the buckets.
    assert.deepEqual(
      await figures(
        changed((files) => delete files[irEditions]),
        { scope: "overall" },
      ),
      [
        { pass: 310, total: 1000 },
        { pass: 880, total: 1000 },
      ],
    );
  });

  it("reads the path it is asked for, whatever the URL selects", () => {
    const href = "./benchmarks/results/runs/standalone-index.json";
    const legacyView = page("?ir=0");
    assert.equal(legacyView.state.dataUrl(href, true), `https://website.test${RESULTS}/ir/runs/standalone-index.json`);
    assert.equal(legacyView.state.dataUrl(href, false), href);
    const irView = page("");
    assert.equal(irView.state.dataUrl(href, false), href);
    const legacyRuns = [{ pass: 1, total: 2 }];
    assert.equal(irView.state.readData(legacyRuns, "runs", "standalone", false), legacyRuns);
    assert.throws(() => legacyView.state.readData(legacyRuns, "runs", "standalone", true));
  });
});
