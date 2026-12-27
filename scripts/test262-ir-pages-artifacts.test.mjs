import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import vm from "node:vm";
import test from "node:test";
import { IR_ARTIFACTS, publishIrMeasurements } from "./test262-ir-site-measurements.mjs";

// Execute the actual deployment boundary with real temporary input/output files.
// These synthetic metadata fixtures do not represent compiler execution or scores.
const source = fs.readFileSync(resolve(import.meta.dirname, "build-pages.js"), "utf8");
const helper = source.slice(
  source.indexOf("function resolvePreferredFileOrNull("),
  source.indexOf("function writeJson("),
);
const start = source.indexOf("// IR measurements have their own namespace.");
assert.ok(start >= 0);
const hook = source.slice(start, source.indexOf("const equivTests =", start));

function check(input, expectedError = false, expectedFiles) {
  const directory = fs.mkdtempSync(join(tmpdir(), "js2-ir-pages-artifacts-"));
  try {
    const benchmarks = join(directory, "benchmarks");
    fs.mkdirSync(benchmarks, { recursive: true });
    for (const [file, data] of Object.entries(input)) {
      fs.mkdirSync(dirname(join(benchmarks, file)), { recursive: true });
      fs.writeFileSync(join(benchmarks, file), JSON.stringify(data));
    }
    const copies = [];
    const context = {
      join,
      existsSync: fs.existsSync,
      readFileSync: fs.readFileSync,
      rmSync: fs.rmSync,
      BENCHMARKS_RESULTS_DIR: benchmarks,
      PUBLIC_BENCH: join(directory, "public"),
      PAGES_DIST: join(directory, "pages"),
      PLAYGROUND_BENCHMARKS_RESULTS_DIR: join(directory, "playground"),
      copyFile: (src, dst) => {
        fs.mkdirSync(dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        assert.deepEqual(fs.readFileSync(dst), fs.readFileSync(src));
        copies.push(dst);
      },
    };
    const execute = () => vm.runInNewContext(helper + "\n" + hook, context);
    if (expectedError) assert.throws(execute);
    else {
      execute();
      assert.equal(
        copies.length,
        (expectedFiles || Object.keys(input).filter((file) => file !== "test262-report.json")).length * 2,
      );
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const measured = {
  compilerPath: "ir",
  requestedCompilerPath: "ir",
  measurementState: "measured",
  compilerPathVerified: true,
  executionCompilerPath: "ir",
  mode: { target: "gc" },
  attemptedCases: 1,
  completedCases: 1,
  skippedCases: 0,
  compileErrorCases: 0,
  compileTimeoutCases: 0,
  verifiedExecutionCases: 1,
  unverifiedExecutionCases: 0,
};
const standalone = { ...measured, mode: { target: "standalone" } };
const allCompileErrors = {
  ...standalone,
  compilerPathVerified: false,
  executionCompilerPath: "unknown",
  attemptedCases: 3,
  completedCases: 3,
  compileErrorCases: 3,
  verifiedExecutionCases: 0,
  unverifiedExecutionCases: 3,
};
const unavailable = {
  compilerPath: "ir",
  compilerPathVerified: false,
  executionCompilerPath: "unknown",
  state: "unavailable",
  reason: "Not measured",
};

test("missing IR artifacts remain absent", () => check({}));
test("legacy reports are never copied as IR fallback", () =>
  check({ "test262-report.json": { summary: { pass: 100, total: 100 } } }));
test("unavailable IR status is copied without a score", () => check({ "test262-ir-status.json": unavailable }));
test("IR host and standalone reports have separate destinations", () =>
  check({ "test262-ir-report.json": measured, "test262-standalone-ir-report.json": standalone }));
test("IR editions and history retain their isolated envelopes", () =>
  check({
    "ir/test262-editions.json": { ...measured, editions: [] },
    "ir/runs/index.json": { ...measured, runs: [] },
  }));
test("IR feature envelopes deploy for both lanes", () =>
  check({
    "ir/feature-examples.json": { ...measured, features: [] },
    "ir/feature-examples-standalone.json": { ...standalone, features: [] },
  }));
test("legacy identity is rejected at an IR destination", () =>
  check({ "test262-ir-report.json": { ...measured, compilerPath: "legacy" } }, true));
test("contradictory aggregate verification is rejected", () =>
  check({ "test262-ir-report.json": { ...measured, compilerPathVerified: false } }, true));
test("unknown execution cannot supply IR numbers", () =>
  check({ "test262-ir-report.json": { ...measured, executionCompilerPath: "unknown" } }, true));
test("unlabelled arrays are rejected", () => check({ "ir/test262-editions.json": [] }, true));
test("IR standalone editions, their history and the edition maps deploy under the standalone identity", () =>
  check({
    "ir/test262-standalone-editions.json": { ...standalone, editions: [{ edition: "ES5", pass: 1, total: 1 }] },
    "ir/runs/standalone-editions-index.json": { ...standalone, runs: [] },
    // Frontmatter maps are lane-neutral: the standalone measurement's copy is the IR copy.
    "ir/test262-category-editions.json": { ...standalone, data: {} },
    "ir/test262-file-editions.json": { ...standalone, data: { editions: [], files: {} } },
  }));
test("raw generator output cannot occupy an IR edition destination", () => {
  check({ "ir/test262-standalone-editions.json": [{ edition: "ES5", pass: 1, total: 1 }] }, true);
  check({ "ir/runs/standalone-editions-index.json": [{ timestamp: "t", editions: [] }] }, true);
  check({ "ir/test262-file-editions.json": { editions: [], files: {} } }, true);
});
test("a host edition envelope cannot occupy the IR standalone destination", () =>
  check({ "ir/test262-standalone-editions.json": { ...measured, editions: [] } }, true));
test("an unavailable status must explain its reason", () =>
  check({ "test262-ir-status.json": { ...unavailable, reason: "" } }, true));

test("a completed requested IR attempt publishes genuine compilation errors with zero verified execution", () =>
  check({ "test262-standalone-ir-report.json": allCompileErrors }));
test("skip and retry denominators stay distinct from completed verdicts", () =>
  check({
    "test262-ir-report.json": {
      ...measured,
      compilerPathVerified: false,
      executionCompilerPath: "mixed",
      attemptedCases: 4,
      completedCases: 3,
      skippedCases: 1,
      compileErrorCases: 1,
      unverifiedExecutionCases: 1,
    },
  }));
test("a standalone report cannot occupy the IR host destination", () =>
  check({ "test262-ir-report.json": standalone }, true));
test("a host report cannot occupy the IR standalone destination", () =>
  check({ "test262-standalone-ir-report.json": measured }, true));
test("a request flag alone is not a measured attempt", () =>
  check({ "test262-ir-report.json": { ...measured, measurementState: undefined } }, true));
test("malformed measurement counts are rejected", () =>
  check({ "test262-standalone-ir-report.json": { ...allCompileErrors, attemptedCases: "3" } }, true));
test("zero actual compiler attempts cannot produce a measured score", () =>
  check({ "test262-standalone-ir-report.json": { ...allCompileErrors, attemptedCases: 0 } }, true));
test("unverified verdict counts cannot disappear", () =>
  check({ "test262-standalone-ir-report.json": { ...allCompileErrors, unverifiedExecutionCases: 0 } }, true));

test("compiler errors cannot be counted as verified runtime executions", () =>
  check({ "test262-ir-report.json": { ...measured, compileErrorCases: 1 } }, true));

const viewSource = fs.readFileSync(resolve(import.meta.dirname, "../website/components/t262-view-state.js"), "utf8");
function view(search = "", payload) {
  const window = {
    location: {
      href: `https://example.test/${search}`,
      origin: "https://example.test",
      search,
      pathname: "/",
      hash: "",
    },
    fetch: async () => ({ ok: true, json: async () => payload }),
  };
  vm.runInNewContext(viewSource, { window, URL, URLSearchParams });
  return window.t262ViewState;
}
test("IR view displays an all-compile-error measurement without claiming execution", async () => {
  const state = view("", allCompileErrors);
  assert.equal(await state.fetchData("./benchmarks/results/test262-standalone-report.json"), allCompileErrors);
  assert.match(state.measurementLabel(allCompileErrors), /verified IR executions 0.*unverified cases 3/);
});
test("a backend's view rejects the other backend's measurement", async () => {
  const report = "./benchmarks/results/test262-standalone-report.json";
  await assert.rejects(view("?backend=linear", allCompileErrors).fetchData(report));
  const linear = { ...allCompileErrors, mode: { target: "linear" } };
  await assert.rejects(view("", linear).fetchData(report));
  assert.equal(await view("?backend=linear", linear).fetchData(report), linear);
});
test("IR view reads standalone editions and the lane-neutral edition maps from the standalone measurement", async () => {
  const editions = [{ edition: "ES5", pass: 1, total: 3 }];
  assert.equal(
    await view("", { ...allCompileErrors, editions }).fetchData(
      "./benchmarks/results/test262-standalone-editions.json",
      "editions",
    ),
    editions,
  );
  const data = { editions: ["ES5"], files: {} };
  for (const map of ["test262-category-editions.json", "test262-file-editions.json"])
    assert.equal(await view("", { ...allCompileErrors, data }).fetchData(`./benchmarks/results/${map}`, "data"), data);
  // A bare regular-lane array at the IR URL is refused, not rendered.
  await assert.rejects(
    view("", editions).fetchData("./benchmarks/results/test262-standalone-editions.json", "editions"),
  );
});
test("IR view never fetches remote legacy fallbacks", () => {
  assert.throws(() =>
    view().dataUrl("https://raw.githubusercontent.com/loopdive/js2wasm-baselines/main/test262-current.json"),
  );
});
test("IR provenance separates request, measurement, proof, source and date", () => {
  const label = view().measurementLabel({
    ...allCompileErrors,
    attemptedCases: 6,
    completedCases: 3,
    timestamp: "2026-10-19T00:00:00Z",
    baseline_sha: "source-revision",
  });
  assert.match(label, /WasmGC.*measured 3 cases.*6 compiler attempts.*unverified cases 3/);
  assert.match(label, /source-revision.*2026-10-19/);
});

test("IR provenance adds a newer current-edition measurement with its own commit and date, and nothing else", async () => {
  const provenance = async (envelope) => {
    const node = { textContent: "" };
    view("", envelope).showProvenance(node, "full run", "./benchmarks/results/test262-standalone-editions.json");
    await new Promise((resolve) => setTimeout(resolve, 0));
    return node.textContent;
  };
  const currentEdition = {
    edition: "ES5",
    pass: 2017,
    total: 9029,
    pct: 22,
    sourceSha: "f00dcafe",
    measuredAt: "2026-11-27T12:00:00Z",
  };
  const label = await provenance({ ...allCompileErrors, editions: rawEditions, currentEdition });
  assert.ok(label.startsWith("full run"));
  for (const value of ["ES5", "2017", "9029", "22%", "f00dcafe", "2026-11-27T12:00:00Z"])
    assert.ok(label.includes(value), value);
  assert.equal(await provenance({ ...allCompileErrors, editions: rawEditions }), "full run");
  // An editions file that is not a measured IR envelope adds nothing.
  assert.equal(await provenance({ editions: rawEditions, currentEdition }), "full run");
});

// Execute the actual workflow metadata programs without a compiler, shell, Git or network.
// An override lets the reviewed, unapplied workflow proposal be checked before approval.
const workflowRoot = process.env.TEST262_WORKFLOW_ROOT || resolve(import.meta.dirname, "..");
const workflow = fs.readFileSync(join(workflowRoot, ".github/workflows/test262-sharded.yml"), "utf8");
const pagesWorkflow = fs.readFileSync(join(workflowRoot, ".github/workflows/deploy-pages.yml"), "utf8");
function program(text, marker) {
  const start = text.indexOf(`// ${marker}_START`);
  const end = text.indexOf(`// ${marker}_END`, start);
  assert.ok(start >= 0 && end > start, `missing actual workflow program ${marker}`);
  return text
    .slice(start, end)
    .split("\n")
    .map((line) => line.replace(/^          /, ""))
    .join("\n");
}
const currentEdition = fs.readFileSync(join(workflowRoot, "scripts/test262-current-edition.json"), "utf8");
async function selectMeasurement(event, day, inputs = {}) {
  return (await planMeasurement(event, day, inputs)).selected;
}
async function planMeasurement(event, day, inputs = {}) {
  let output = "";
  let selected;
  const snippet = program(workflow, "IR_MEASUREMENT_PLAN").replace(
    "const { appendFileSync } = await import('node:fs');",
    "const { appendFileSync } = fs;",
  );
  const context = {
    process: { env: { EVENT_NAME: event, CURRENT_EDITION: currentEdition, ...inputs } },
    fs: {
      appendFileSync: (_, value) => {
        output += value;
      },
    },
    Date: class {
      getUTCDay() {
        return day;
      }
    },
    console: {
      log: (value) => {
        selected = JSON.parse(value);
      },
    },
  };
  await vm.runInNewContext(`(async () => {${snippet}\n})()`, context);
  const outputs = Object.fromEntries(
    output
      .trim()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  assert.equal(outputs.run, String(selected.run));
  return { selected, outputs };
}
const artifacts = (outputs) => JSON.parse(outputs.lanes).map(({ artifact }) => artifact);
test("every scheduled (daily) run has exactly the full IR standalone cell and never Host", async () => {
  const full = {
    run: true,
    cells: [{ compilerPath: "ir", target: "standalone", scope: "full", edition: "", chunks: 240 }],
    promotion: false,
  };
  for (let day = 0; day < 7; day++) assert.deepEqual(await selectMeasurement("schedule", day), full);
  const { outputs } = await planMeasurement("schedule", 1);
  assert.deepEqual(artifacts(outputs), ["test262-ir-standalone-measurement"]);
  assert.deepEqual(
    JSON.parse(outputs.matrix),
    Array.from({ length: 240 }, (_, i) => i + 1),
  );
  // A short burst (#9061) that leaves runners to the short jobs of the merge queue.
  assert.equal(outputs.max_parallel, "100");
});
test("a full measurement dispatch is as wide as the daily run (#9061)", async () => {
  const dispatch = { MEASUREMENT: "true", COMPILER_PATH: "ir" };
  const { outputs } = await planMeasurement("workflow_dispatch", 1, dispatch);
  assert.equal(outputs.max_parallel, "100");
  assert.deepEqual(artifacts(outputs), ["test262-ir-standalone-measurement"]);
});
test("a full run takes the gated editions from the queue's measurement of the same commit (#9061)", async () => {
  const dispatch = { MEASUREMENT: "true", COMPILER_PATH: "ir" };
  const plan = async (event, inputs) => (await planMeasurement(event, 1, { ...dispatch, ...inputs })).outputs;
  for (const event of ["schedule", "workflow_dispatch"]) {
    const reused = await plan(event, { QUEUE_RUN: "42", QUEUE_INPUTS: "true" });
    assert.deepEqual([reused.scope, reused.editions, reused.reuse_run], ["full", "rest", "42"]);
    assert.ok(Number(reused.chunks) < 240);
    // No measurement of this commit, or one of other inputs: measure the whole corpus.
    for (const inputs of [
      { QUEUE_RUN: "", QUEUE_INPUTS: "true" },
      { QUEUE_RUN: "42", QUEUE_INPUTS: "false" },
    ]) {
      const whole = await plan(event, inputs);
      assert.deepEqual([whole.editions, whole.reuse_run, whole.chunks], ["", "", "240"]);
    }
  }
  assert.equal((await plan("merge_group", { RUN_SHARDS: "true" })).editions, "gated");
});
test("every merge to main measures only the configured current edition, under its own artifact name", async () => {
  const { edition, chunks } = JSON.parse(currentEdition);
  const { selected, outputs } = await planMeasurement("push", 3, { ACTOR: "a-developer" });
  assert.deepEqual(selected.cells, [{ compilerPath: "ir", target: "standalone", scope: "edition", edition, chunks }]);
  assert.equal(outputs.scope, "edition");
  assert.equal(outputs.edition, edition);
  assert.equal(outputs.chunks, String(chunks));
  assert.deepEqual(
    JSON.parse(outputs.matrix),
    Array.from({ length: chunks }, (_, i) => i + 1),
  );
  // The site reads an edition run only under the edition name, never as the full corpus.
  assert.deepEqual(artifacts(outputs), [IR_ARTIFACTS.edition]);
  assert.notEqual(IR_ARTIFACTS.edition, IR_ARTIFACTS.full);
  // The edition run is on the merge queue's critical path: never throttled below its chunk count.
  assert.ok(Number(outputs.max_parallel) >= chunks, `max_parallel ${outputs.max_parallel} < ${chunks} chunks`);
});
test("a merge with an unusable current-edition config fails the plan instead of measuring the wrong scope", async () => {
  for (const config of [{ edition: "ES5" }, { edition: "ES5", chunks: 0 }, { chunks: 8 }])
    await assert.rejects(planMeasurement("push", 3, { ACTOR: "a-developer", CURRENT_EDITION: JSON.stringify(config) }));
});
test("a bot push, a pull request and a test262-irrelevant queue group select no IR measurement", async () => {
  const none = { run: false, cells: [], promotion: false };
  assert.deepEqual(await selectMeasurement("push", 1, { ACTOR: "github-actions[bot]" }), none);
  assert.deepEqual(await selectMeasurement("pull_request", 1), none);
  assert.deepEqual(await selectMeasurement("merge_group", 1, { RUN_SHARDS: "false" }), none);
});
test("the merge queue measures the current edition; the push after it reuses that measurement", async () => {
  const { edition, chunks } = JSON.parse(currentEdition);
  const edition_cell = [{ compilerPath: "ir", target: "standalone", scope: "edition", edition, chunks }];
  // run_shards true, or unknown because `changes` failed: measure (fail-safe).
  for (const RUN_SHARDS of ["true", ""]) {
    const { selected, outputs } = await planMeasurement("merge_group", 1, { RUN_SHARDS });
    assert.deepEqual(selected.cells, edition_cell);
    assert.deepEqual(artifacts(outputs), ["test262-ir-standalone-edition-measurement"]);
  }
  // The queue already measured this exact commit: the push runs nothing.
  assert.equal((await selectMeasurement("push", 1, { ACTOR: "github-merge-queue[bot]", QUEUE_RUN: "42" })).run, false);
  // A direct push, or a probe miss, measures.
  assert.deepEqual((await selectMeasurement("push", 1, { ACTOR: "a-developer", QUEUE_RUN: "" })).cells, edition_cell);
  // The probe looks for exactly the artifact name the plan assigns to edition runs.
  const plan = workflow.slice(
    workflow.indexOf("  compiler-path-measurement-plan:"),
    workflow.indexOf("  test262-ir-measurement-shard:"),
  );
  assert.match(plan, /ART_NAME: test262-ir-standalone-edition-measurement\n/);
  assert.match(plan, /QUEUE_RUN: \$\{\{ steps\.probe\.outputs\.run \}\}/);
});
test("one full_run dispatch runs what the daily schedule runs (#7551)", async () => {
  const dispatch = { COMPILER_PATH: "ir" };
  // The IR half: the same full cell the schedule selects.
  assert.deepEqual(
    await selectMeasurement("workflow_dispatch", 1, { ...dispatch, FULL_RUN: "true", MEASUREMENT: "false" }),
    await selectMeasurement("schedule", 1),
  );
  // The legacy half: test262-shard and promotion run on any dispatch without
  // compiler_path_measurement, which full_run must not be combined with.
  const legacy = workflow.slice(workflow.indexOf("\n  test262-shard:\n"), workflow.indexOf("\n  merge-report:\n"));
  assert.match(legacy, /github\.event_name == 'workflow_dispatch' && !inputs\.compiler_path_measurement/);
  await assert.rejects(
    selectMeasurement("workflow_dispatch", 1, { ...dispatch, FULL_RUN: "true", MEASUREMENT: "true" }),
    /full_run already includes/,
  );
  assert.match(workflow, /\n {6}full_run:\n {8}description:/);
});
test("one dispatch measures the whole corpus on WasmGC, in linear memory and natively, each as its own measurement (#9668, #9904)", async () => {
  const dispatch = { COMPILER_PATH: "ir", LINEAR_MEMORY: "true", QUEUE_RUN: "42", QUEUE_INPUTS: "true" };
  const { selected, outputs } = await planMeasurement("workflow_dispatch", 1, { ...dispatch, MEASUREMENT: "true" });
  const cell = { compilerPath: "ir", scope: "full", edition: "", chunks: 256 };
  assert.deepEqual(selected.cells, [
    { ...cell, target: "standalone" },
    { ...cell, target: "linear" },
    { ...cell, target: "native" },
  ]);
  // The queue measures WasmGC only, so none of its rows are reused.
  assert.deepEqual([outputs.linear, outputs.reuse_run, outputs.max_parallel], ["1", "", "100"]);
  assert.deepEqual(artifacts(outputs), [IR_ARTIFACTS.full, IR_ARTIFACTS.linear, IR_ARTIFACTS.native]);
  // The site looks for the one job with the bare name.
  const suffixes = JSON.parse(outputs.lanes).map(({ suffix }) => suffix);
  assert.equal(suffixes[0], "");
  assert.equal(new Set(suffixes).size, 3);
  await assert.rejects(selectMeasurement("workflow_dispatch", 1, { ...dispatch, FULL_RUN: "true" }), /daily run/);
  // No other run measures it.
  for (const event of ["schedule", "merge_group", "push"])
    assert.equal((await planMeasurement(event, 1, { LINEAR_MEMORY: "true" })).outputs.linear, "");
});
test("a shard uploads the rows of all lanes, and each merge job reads its own (#9668)", async () => {
  const { outputs } = await planMeasurement("workflow_dispatch", 1, {
    MEASUREMENT: "true",
    COMPILER_PATH: "ir",
    LINEAR_MEMORY: "true",
  });
  const [wasmgc, ...others] = JSON.parse(outputs.lanes);
  assert.match(workflow, new RegExp(`result_prefix: ${wasmgc.results}\n`));
  for (const { target, results } of others) {
    // tests/test262-shared.ts names these lanes' files.
    assert.equal(results, `${wasmgc.results}-${target}`);
    const switched = `TEST262_BESIDE_${target.toUpperCase()}: \${{ needs.compiler-path-measurement-plan.outputs.linear }}`;
    assert.ok(workflow.includes(switched), switched);
    // The first prefix with `-results-` behind it does not match their files.
    assert.ok(!`${results}-results-`.startsWith(`${wasmgc.results}-results-`));
  }
  const uploads = workflow.split("${{ matrix.target.result_prefix }}*-results-${{ env.RUN_TIMESTAMP }}").length - 1;
  assert.equal(uploads, 4);
});
test("a queue check measures what the queue does, and nothing else asks for it (#9498)", async () => {
  const check = {
    MEASUREMENT: "true",
    QUEUE_CHECK: "true",
    COMPILER_PATH: "ir",
    QUEUE_RUN: "",
  };
  const { outputs } = await planMeasurement("workflow_dispatch", 1, check);
  const { outputs: queued } = await planMeasurement("merge_group", 1, { RUN_SHARDS: "true" });
  assert.deepEqual(outputs, queued);
  // Without the measurement switch a dispatch runs, and promotes, the legacy matrix.
  for (const wrong of [{ MEASUREMENT: "false" }, { MEASUREMENT: "false", FULL_RUN: "true" }, { LINEAR_MEMORY: "true" }])
    await assert.rejects(selectMeasurement("workflow_dispatch", 1, { ...check, ...wrong }), /queue_check needs/);
});
test("manual measurement is immediate, explicit and never JS Host", async () => {
  assert.equal(
    (
      await selectMeasurement("workflow_dispatch", 3, {
        MEASUREMENT: "true",
        COMPILER_PATH: "ir",
      })
    ).run,
    true,
  );
  assert.equal((await selectMeasurement("workflow_dispatch", 1, { MEASUREMENT: "false" })).run, false);
  await assert.rejects(
    selectMeasurement("workflow_dispatch", 1, {
      MEASUREMENT: "true",
      COMPILER_PATH: "legacy",
    }),
  );
});
function memoryFiles(initial = {}) {
  const files = new Map(
    Object.entries(initial).map(([path, value]) => [path, typeof value === "string" ? value : JSON.stringify(value)]),
  );
  return {
    files,
    fs: {
      readFileSync: (path) => {
        if (!files.has(path)) throw new Error(`Missing fixture ${path}`);
        return files.get(path);
      },
      writeFileSync: (path, value) => files.set(path, value),
      mkdirSync: () => {},
      rmSync: (path) => files.delete(path),
    },
  };
}
test("actual artifact program retains all-fail measurements and isolated history", () => {
  const fixture = memoryFiles({
    "ir-measurement/test262-standalone-ir-report.json": {
      ...allCompileErrors,
      baseline_sha: "source",
      timestamp: "date",
      categories: [{ name: "language", compile_error: 3 }],
    },
  });
  const snippet = program(workflow, "IR_MEASUREMENT_ARTIFACTS").replace(
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const { readFileSync, writeFileSync } = fs;",
  );
  vm.runInNewContext(snippet, {
    fs: fixture.fs,
    process: { env: { RUN_ID: "12", RUN_ATTEMPT: "1", SOURCE_SHA: "source", TARGET: "standalone" } },
  });
  const history = JSON.parse(fixture.files.get("ir-measurement/ir/runs/standalone-index.json"));
  assert.equal(history.runs[0].verifiedExecutionCases, 0);
  assert.equal(history.runs[0].compileErrorCases, 3);
  assert.equal(history.mode.target, "standalone");
  assert.ok(!fixture.files.has("test262-current.json"));
  const categories = JSON.parse(fixture.files.get("ir-measurement/ir/test262-standalone-categories.json"));
  assert.equal(categories.categories[0].compile_error, 3);
});
const rawEditions = [
  { edition: "ES5", pass: 0, fail: 0, ce: 2, skip: 0, total: 2, pct: 0 },
  { edition: "ES2015", pass: 0, fail: 0, ce: 1, skip: 0, total: 1, pct: 0 },
];
function runArtifactProgram(rawFiles) {
  const fixture = memoryFiles({
    "ir-measurement/test262-standalone-ir-report.json": {
      ...allCompileErrors,
      baseline_sha: "source",
      timestamp: "2026-11-09T00:00:00.000Z",
      strict_summary: { pass: 0, total: 2 },
      categories: [],
    },
    ...rawFiles,
  });
  const snippet = program(workflow, "IR_MEASUREMENT_ARTIFACTS").replace(
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const { readFileSync, writeFileSync } = fs;",
  );
  vm.runInNewContext(snippet, {
    fs: fixture.fs,
    process: { env: { RUN_ID: "12", RUN_ATTEMPT: "1", SOURCE_SHA: "source", TARGET: "standalone" } },
  });
  return (path) => (fixture.files.has(path) ? JSON.parse(fixture.files.get(path)) : undefined);
}
test("actual artifact program labels the regular generators' edition output as this IR measurement", () => {
  const artifact = runArtifactProgram({
    "ir-editions-raw/test262-editions.json": rawEditions,
    "ir-editions-raw/runs/standalone-editions-index.json": [
      {
        timestamp: "20261109-000500",
        gitHash: "source",
        editions: rawEditions.map(({ edition, pass, total }) => ({ edition, pass, total })),
      },
    ],
    "ir-editions-raw/test262-category-editions.json": { language: { ES5: { pass: 0, fail: 0, ce: 2, skip: 0 } } },
    "ir-editions-raw/test262-file-editions.json": { editions: ["ES5"], files: { "language/x.js": 0 } },
    "ir-editions-raw/feature-examples-standalone.json": { features: [{ name: "eval()", passCount: 1 }] },
  });
  const features = artifact("ir-measurement/ir/feature-examples-standalone.json");
  assert.equal(features.features[0].name, "eval()");
  assert.equal(features.mode.target, "standalone");
  const editions = artifact("ir-measurement/ir/test262-standalone-editions.json");
  assert.deepEqual(editions.editions, rawEditions);
  assert.equal(editions.compilerPath, "ir");
  assert.equal(editions.mode.target, "standalone");
  assert.equal(editions.baseline_sha, "source");
  const history = artifact("ir-measurement/ir/runs/standalone-editions-index.json");
  assert.equal(history.compilerPath, "ir");
  assert.deepEqual(history.runs, [
    {
      timestamp: "2026-11-09T00:00:00.000Z",
      gitHash: "source",
      editions: [
        { edition: "ES5", pass: 0, total: 2 },
        { edition: "ES2015", pass: 0, total: 1 },
      ],
    },
  ]);
  assert.deepEqual(artifact("ir-measurement/ir/test262-category-editions.json").data.language.ES5.ce, 2);
  assert.deepEqual(artifact("ir-measurement/ir/test262-file-editions.json").data.files, { "language/x.js": 0 });
  // The strict figure needs no file of its own: it travels in the report.
  assert.deepEqual(artifact("ir-measurement/test262-standalone-ir-report.json").strict_summary, { pass: 0, total: 2 });
});
test("actual artifact program leaves editions unmeasured when the generator produced none", () => {
  for (const rawFiles of [{}, { "ir-editions-raw/test262-editions.json": [] }]) {
    const artifact = runArtifactProgram(rawFiles);
    assert.ok(artifact("ir-measurement/ir/runs/standalone-index.json"));
    for (const file of [
      "test262-standalone-editions.json",
      "runs/standalone-editions-index.json",
      "test262-category-editions.json",
      "test262-file-editions.json",
      "feature-examples-standalone.json",
    ])
      assert.equal(artifact(`ir-measurement/ir/${file}`), undefined);
  }
});
test("IR merge classifies editions with the regular lane's generators, outside the artifact", () => {
  const merge = workflow.slice(workflow.indexOf("  merge-ir-measurement:"), workflow.indexOf("\n  test262-shard:"));
  const step = merge.slice(
    merge.indexOf("      - name: Classify the IR results by ES edition"),
    merge.indexOf("      - name: Build requested IR report including compiler failures"),
  );
  // (#9509) The report counts its failures by the editions of this run, so the map is written first.
  assert.match(
    merge.slice(merge.indexOf(step) + step.length),
    /--file-editions ir-editions-raw\/test262-file-editions\.json/,
  );
  assert.match(step, /scripts\/generate-editions\.ts[\s\\]+--results ir-measurement\/results\.jsonl/);
  // The `test262-editions.json` basename is what makes the generator write the two maps beside it.
  assert.match(step, /--output ir-editions-raw\/test262-editions\.json[\s\\]+--host-free --feature-examples-out/);
  assert.match(step, /scripts\/append-run-history\.mjs --runs-dir ir-editions-raw\/runs/);
  assert.match(step, /--standalone-editions ir-editions-raw\/test262-editions\.json/);
  assert.match(step, /if: env\.SCOPE == 'full'/);
  assert.match(merge, /name: \$\{\{ matrix\.lane\.artifact \}\}\n\s+path: ir-measurement\n/);
});
test("IR merge keeps the site-facing reports to the full scope and gates the edition scope per test", () => {
  const merge = workflow.slice(workflow.indexOf("  merge-ir-measurement:"), workflow.indexOf("\n  test262-shard:"));
  const step = (name) => {
    const start = merge.indexOf(`      - name: ${name}`);
    assert.ok(start >= 0, `missing step ${name}`);
    const next = merge.indexOf("\n      - ", start + 1);
    return merge.slice(start, next < 0 ? undefined : next);
  };
  for (const name of ["Classify the IR results by ES edition", "Record separate status and run history"])
    assert.match(step(name), /if: env\.SCOPE == 'full'/);
  // (#9625) An edition run builds the report too, so that the queue sees rows it refuses, but never publishes it.
  const build = step("Build requested IR report including compiler failures");
  assert.doesNotMatch(build, /^ {8}if:/m);
  assert.match(build, /output=\$RUNNER_TEMP\s[^]*if \[ "\$SCOPE" = full \]; then\s+output=ir-measurement\s/);
  assert.match(build, /--output "\$output\/test262-standalone-ir-report\.json"/);
  const fetch = step("Download the nearest earlier IR measurement (#7551)");
  assert.match(fetch, /fetch-baseline \\\s+--from "\$FROM" --meta ir-measurement\/scope\.json --dest ir-baseline/);
  // The queue diffs against the commit its group was built on; a push against its parent.
  assert.match(
    fetch,
    /FROM: \$\{\{ github\.event_name == 'merge_group' && github\.event\.merge_group\.base_sha \|\| 'HEAD\^' \}\}/,
  );
  // (#7537) Report, re-check what it would act on, report again: one script.
  const report = step("Report the edition against that baseline, re-checking what it would act on (#7551, #7537)");
  assert.match(
    report,
    /scripts\/test262-edition-verdict\.sh ir-measurement\/results\.jsonl ir-measurement\/scope\.json gated \\\s+ir-baseline ir-measurement\/prs\.json ir-measurement/,
  );
  assert.match(report, /GITHUB_STEP_SUMMARY/);
  // (#8967) In the queue, a regression names its entry before the job fails.
  assert.match(
    report,
    /"\$verdict" = regression \] && \[ "\$GITHUB_EVENT_NAME" = merge_group \]; then\s+timeout 20m node scripts\/test262-blame-queue-entry\.mjs/,
  );
  // (#7537) The job that runs the measured code holds no write scope; the
  // separate post-merge-alarm job labels PRs.
  assert.doesNotMatch(merge, /pull-requests: write|issues: write/);
  assert.match(merge, /persist-credentials: false/);
  // The failure comes after the upload, so a regressed commit still becomes the next baseline.
  const upload = merge.indexOf("      - uses: actions/upload-artifact@v6");
  const fail = merge.indexOf("      - name: Fail on an edition regression (#7551)");
  assert.ok(upload > 0 && fail > upload);
  // Only exit 3 WITH a written report is a regression; any other non-zero exit
  // is a crash, failed under an "[infra]" step so auto-park does not park it.
  assert.match(
    step("Fail on an edition regression (#7551)"),
    /steps\.edition_report\.outputs\.verdict == 'regression'/,
  );
  assert.match(
    report,
    /if \[ "\$code" = 3 \] && \[ -s ir-measurement\/edition-report\.json \]; then verdict=regression/,
  );
  assert.match(
    step("Edition report did not complete (#7551) [infra]"),
    /steps\.edition_report\.outputs\.verdict == 'crashed'/,
  );
  // A narrowed discovery cannot shrink an edition run unnoticed.
  assert.match(
    step("Validate every planned shard before reporting any verdict"),
    /--expected-paths-file "\$RUNNER_TEMP\/edition-paths\.txt"/,
  );
});
test("IR shards take their partition from the plan and filter to the editions it names", () => {
  const shard = workflow.slice(
    workflow.indexOf("  test262-ir-measurement-shard:"),
    workflow.indexOf("  merge-ir-measurement:"),
  );
  assert.match(shard, /chunk: \$\{\{ fromJSON\(needs\.compiler-path-measurement-plan\.outputs\.matrix\) \}\}/);
  assert.match(shard, /TEST262_CHUNK_TOTAL: \$\{\{ needs\.compiler-path-measurement-plan\.outputs\.chunks \}\}/);
  assert.match(
    shard,
    /max-parallel: \$\{\{ fromJSON\(needs\.compiler-path-measurement-plan\.outputs\.max_parallel\) \}\}/,
  );
  const select = shard.slice(shard.indexOf("      - name: Select the planned editions' tests"));
  assert.match(select, /if: needs\.compiler-path-measurement-plan\.outputs\.editions != ''/);
  assert.match(select, /TEST262_PATH_FILTER_FILE=/);
  assert.ok(shard.indexOf("Select the planned editions' tests") < shard.indexOf("      - name: Run shard"));
});
// main's first-parent line, newest first: "head" landed after the full run's "source", "older" before it.
const MAIN_LINE = ["head", "source", "older"];
const producerJob = { name: "merge complete IR standalone measurement", status: "completed", conclusion: "success" };
// A run id encodes its commit: run 42 measured "source"; an edition run `${sha}-run` measured `sha`.
const runSha = (runId) => (runId === "42" ? "source" : runId.replace(/-run$/, ""));
const editionArtifact = (id, sha, created_at = "2026-11-27T12:00:00Z") => ({
  id,
  expired: false,
  created_at,
  workflow_run: { id: `${sha}-run`, head_branch: `gh-readonly-queue/main/pr-1-${sha}`, head_sha: sha },
});
// What merge-ir-measurement writes for an edition run: rows of the edition, scope.json, the report.
// `editionPaths`: the edition's own files, when the run measured later editions too (#8864).
function editionRunFiles(sha, { scope = {}, report = {}, rows, editionPaths } = {}) {
  const results = rows ?? [
    { file: "test/a.js", status: "pass" },
    { file: "test/b.js", status: "pass" },
    { file: "test/c.js", status: "compile_timeout" },
    { file: "test/d.js", status: "fail" },
  ];
  return {
    "scope.json": {
      compilerPath: "ir",
      target: "standalone",
      scope: "edition",
      edition: "ES5",
      sourceSha: sha,
      ...scope,
    },
    "edition-report.json": { edition: "ES5", sourceSha: sha, counts: { pass: 2, total: results.length }, ...report },
    "results.jsonl": results.map((row) => JSON.stringify(row)).join("\n") + "\n",
    ...(editionPaths ? { "edition-paths.txt": editionPaths.join("\n") + "\n" } : {}),
  };
}
const mainArtifact = (id) => ({
  id,
  expired: false,
  workflow_run: { id: "42", head_branch: "main", head_sha: "source" },
});
function retrieveMeasurements(artifacts, report = allCompileErrors, options = {}) {
  const fixture = memoryFiles(options.known ? { ".ir-measurements-known.json": options.known } : {});
  const commands = [];
  const warnings = [];
  const gitCommands = [];
  const gh = (args) => {
    commands.push(["gh", ...args]);
    if (args[0] === "api") {
      const [path, query] = args[1].split("?");
      if (path.endsWith("/actions/artifacts"))
        return JSON.stringify({
          artifacts:
            {
              [IR_ARTIFACTS.full]: artifacts,
              [IR_ARTIFACTS.edition]: options.editionArtifacts,
              [IR_ARTIFACTS.linear]: options.linearArtifacts,
              [IR_ARTIFACTS.native]: options.nativeArtifacts,
            }[new URLSearchParams(query).get("name")] ?? [],
        });
      if (path.endsWith("/jobs")) {
        const runId = path.split("/").at(-2);
        return JSON.stringify({ jobs: options.jobsOf?.(runId) ?? options.jobs ?? [producerJob] });
      }
      const runId = path.split("/").at(-1);
      if (options.editionRunLookupFails && runId.endsWith("-run")) throw new Error("HTTP 404: Not Found");
      return JSON.stringify({
        id: runId,
        // The API's `name` is the run's title, which a run could set itself.
        name: options.linearArtifacts ? "Another title" : "Test262 Sharded",
        path: options.workflowPath ?? ".github/workflows/test262-sharded.yml",
        status: "completed",
        conclusion: options.conclusion || "success",
        head_sha: runSha(runId),
        head_repository: { full_name: "owner/repo" },
      });
    }
    assert.deepEqual(Array.from(args.slice(0, 2)), ["run", "download"]);
    const dir = args.at(-1);
    if (args[args.indexOf("--name") + 1] === IR_ARTIFACTS.edition) {
      const sha = runSha(args[2]);
      if (options.editionDownloadFails) throw new Error("HTTP 410: artifact has expired");
      for (const [file, payload] of Object.entries(options.editionRun?.(sha) ?? editionRunFiles(sha)))
        if (payload !== undefined)
          fixture.files.set(`${dir}/${file}`, typeof payload === "string" ? payload : JSON.stringify(payload));
      return "";
    }
    fixture.files.set(
      `${dir}/test262-standalone-ir-status.json`,
      JSON.stringify(
        options.status || {
          ...report,
          baseline_sha: "source",
          schema: "test262-compiler-path-status-v1",
          state: report.measurementState,
          ...(report.measurementState === "unavailable" ? { reason: "Actual strict compiler API is unavailable" } : {}),
        },
      ),
    );
    fixture.files.set(
      `${dir}/test262-standalone-ir-report.json`,
      JSON.stringify({ ...report, baseline_sha: "source" }),
    );
    fixture.files.set(
      `${dir}/ir/test262-standalone-categories.json`,
      JSON.stringify({ ...report, baseline_sha: "source", categories: [] }),
    );
    for (const [file, payload] of Object.entries(options.editionFiles?.(dir) ?? {}))
      fixture.files.set(`${dir}/ir/${file}`, JSON.stringify({ ...report, baseline_sha: "source", ...payload }));
    return "";
  };
  const git = (args) => {
    gitCommands.push(args);
    if (args[0] === "rev-list") return MAIN_LINE.join("\n") + "\n";
    // A commit before #7616 lacks the publisher script (and the scope.json that names compilerPath).
    if (args[0] === "cat-file") {
      assert.match(args[2], /:scripts\/test262-ir-site-measurements\.mjs$/);
      if ((options.predating ?? []).includes(args[2].split(":")[0])) throw new Error("fatal: path does not exist");
      return "";
    }
    assert.equal(args[0], "show");
    return JSON.stringify({ edition: options.configuredEdition ?? "ES5", chunks: 102 });
  };
  publishIrMeasurements({
    repository: "owner/repo",
    gh,
    git,
    fs: fixture.fs,
    warn: (message) => warnings.push(message),
  });
  return { ...fixture, commands, warnings, gitCommands };
}
test("Pages actual artifact bridge serves V0 all-fail IR and never mutates Git or dispatches", () => {
  const result = retrieveMeasurements([mainArtifact(100)]);
  assert.equal(
    JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-report.json")).compileErrorCases,
    3,
  );
  assert.equal(JSON.parse(result.files.get("benchmarks/results/ir/runs/standalone-index.json")).runs.length, 1);
  assert.ok(
    result.commands.every((command) => command[1] === "api" || (command[1] === "run" && command[2] === "download")),
  );
  assert.ok(!result.files.has("benchmarks/results/test262-report.json"));
});
const publishedEditionFiles = [
  "test262-standalone-editions.json",
  "test262-category-editions.json",
  "test262-file-editions.json",
  "feature-examples-standalone.json",
  "runs/standalone-editions-index.json",
];
test("Pages publishes the latest IR editions and rebuilds their history across retained runs", () => {
  const result = retrieveMeasurements([mainArtifact(100), mainArtifact(200)], allCompileErrors, {
    editionFiles: (dir) => ({
      "test262-standalone-editions.json": { editions: rawEditions },
      "test262-category-editions.json": { data: {} },
      "test262-file-editions.json": { data: { editions: [], files: {} } },
      "feature-examples-standalone.json": { features: [{ name: "eval()" }] },
      "runs/standalone-editions-index.json": { runs: [{ timestamp: dir, editions: [] }] },
    }),
  });
  const published = (file) => JSON.parse(result.files.get(`benchmarks/results/ir/${file}`));
  assert.deepEqual(published("test262-standalone-editions.json").editions, rawEditions);
  assert.equal(published("test262-standalone-editions.json").mode.target, "standalone");
  assert.ok(published("test262-category-editions.json").data);
  assert.ok(published("test262-file-editions.json").data.files);
  assert.equal(published("feature-examples-standalone.json").features[0].name, "eval()");
  const history = published("runs/standalone-editions-index.json");
  assert.equal(history.compilerPath, "ir");
  assert.deepEqual(
    history.runs.map((run) => run.timestamp),
    [".ir-measurement-download/200", ".ir-measurement-download/100"],
  );
  assert.ok(history.runs.every((run) => run.runId === "42" && run.sourceSha === "source"));
});
for (const target of ["linear", "native"])
  test(`Pages publishes the ${target} measurement under its own directory, apart from WasmGC (#9211, #9904)`, () => {
    const lane = `benchmarks/results/ir/${target}`;
    const measured = { ...allCompileErrors, mode: { target } };
    const options = {
      [`${target}Artifacts`]: [mainArtifact(500)],
      editionFiles: () => ({ "test262-standalone-editions.json": { editions: rawEditions } }),
    };
    const { files } = retrieveMeasurements([], measured, options);
    const published = (file) => JSON.parse(files.get(`${lane}/${file}`));
    assert.equal(published("test262-standalone-ir-status.json").state, "measured");
    assert.equal(published("test262-standalone-ir-report.json").mode.target, target);
    assert.deepEqual(published("test262-standalone-editions.json").editions, rawEditions);
    assert.equal(published("runs/standalone-index.json").runs.length, 1);
    assert.ok(!files.has("benchmarks/results/test262-standalone-ir-report.json"));
    // A WasmGC report under the other name is no figure of that target, and does not fail the deploy.
    const swapped = retrieveMeasurements([], allCompileErrors, options);
    assert.match(swapped.warnings[0], /does not match its actual source run/);
    assert.equal(JSON.parse(swapped.files.get(`${lane}/test262-standalone-ir-status.json`)).state, "unavailable");
    assert.ok(!swapped.files.has(`${lane}/test262-standalone-ir-report.json`));
  });
test("artifacts of which none is published leave a warning, not only an unmeasured page (#9507)", () => {
  const { files, warnings } = retrieveMeasurements([], allCompileErrors, {
    linearArtifacts: [mainArtifact(500), mainArtifact(501)],
    workflowPath: ".github/workflows/ci.yml",
  });
  assert.deepEqual(warnings, [`None of the 2 ${IR_ARTIFACTS.linear} artifacts on main was published`]);
  assert.equal(
    JSON.parse(files.get("benchmarks/results/ir/linear/test262-standalone-ir-status.json")).state,
    "unavailable",
  );
});
test("linear and native files deploy only under their own identity (#9211, #9904)", () => {
  for (const target of ["linear", "native"]) {
    const own = { ...standalone, mode: { target } };
    check({
      [`ir/${target}/test262-standalone-ir-report.json`]: own,
      [`ir/${target}/test262-file-editions.json`]: own,
    });
    check({ [`ir/${target}/test262-standalone-ir-report.json`]: standalone }, true);
    check({ "test262-standalone-ir-report.json": own }, true);
  }
  const native = { ...standalone, mode: { target: "native" } };
  check({ "ir/linear/test262-standalone-ir-report.json": native }, true);
});
test("Pages keeps one IR measurement per day, the newest", () => {
  const dated = (id, created_at) => ({ ...mainArtifact(id), created_at });
  const result = retrieveMeasurements([
    dated(100, "2026-11-15T09:00:00Z"),
    dated(200, "2026-11-16T09:00:00Z"),
    dated(300, "2026-11-16T12:00:00Z"),
  ]);
  const downloads = result.commands.filter((command) => command[1] === "run").map((command) => command.at(-1));
  assert.deepEqual(downloads, [".ir-measurement-download/300", ".ir-measurement-download/100"]);
  assert.equal(JSON.parse(result.files.get("benchmarks/results/ir/runs/standalone-index.json")).runs.length, 2);
});
test("a second deploy downloads only the newest full measurement and publishes the same files (#9060)", () => {
  const artifacts = [
    { ...mainArtifact(100), created_at: "2026-11-15T09:00:00Z" },
    { ...mainArtifact(200), created_at: "2026-11-16T09:00:00Z" },
  ];
  const options = {
    editionArtifacts: [editionArtifact(300, "head"), editionArtifact(301, "older", "2026-11-14T12:00:00Z")],
  };
  const downloads = (result) =>
    result.commands.filter((command) => command[1] === "run").map((command) => command.at(-1).split("/").at(-1));
  const published = (result) => [...result.files].filter(([file]) => file.startsWith("benchmarks/"));
  const first = retrieveMeasurements(artifacts, allCompileErrors, options);
  assert.deepEqual(downloads(first), ["200", "100", "300", "301"]);
  const known = first.files.get(".ir-measurements-known.json");
  const second = retrieveMeasurements(artifacts, allCompileErrors, { ...options, known });
  assert.deepEqual(downloads(second), ["200"]);
  assert.deepEqual(published(second), published(first));
  assert.equal(second.files.get(".ir-measurements-known.json"), known);
  // An expired artifact leaves both the history and the memory.
  const later = retrieveMeasurements([artifacts[1]], allCompileErrors, { ...options, known });
  assert.deepEqual(Object.keys(JSON.parse(later.files.get(".ir-measurements-known.json"))), ["200", "300", "301"]);
});
test("Pages leaves IR editions absent when the retained measurement predates them", () => {
  const result = retrieveMeasurements([mainArtifact(100)]);
  assert.ok(result.files.has("benchmarks/results/ir/runs/standalone-index.json"));
  for (const file of publishedEditionFiles) assert.ok(!result.files.has(`benchmarks/results/ir/${file}`));
});
test("Pages refuses IR editions that belong to another source or runtime", () => {
  for (const payload of [
    { editions: rawEditions, baseline_sha: "other" },
    { editions: rawEditions, mode: { target: "gc" } },
    { baseline_sha: "source" },
  ])
    assert.throws(() =>
      retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
        editionFiles: () => ({ "test262-standalone-editions.json": payload }),
      }),
    );
  assert.throws(() =>
    retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
      editionFiles: () => ({ "runs/standalone-editions-index.json": { runs: [], baseline_sha: "other" } }),
    }),
  );
});
test("Pages publishes no IR editions for an unavailable measurement", () => {
  const result = retrieveMeasurements(
    [mainArtifact(100)],
    { ...allCompileErrors, measurementState: "unavailable", attemptedCases: 0 },
    { editionFiles: () => ({ "test262-standalone-editions.json": { editions: rawEditions } }) },
  );
  for (const file of publishedEditionFiles) assert.ok(!result.files.has(`benchmarks/results/ir/${file}`));
});
test("Pages missing/expired/fork measurement stays unavailable without legacy fallback", () => {
  const result = retrieveMeasurements([
    { id: 1, expired: true },
    { id: 2, expired: false, workflow_run: { id: 3, head_branch: "feature" } },
  ]);
  const status = JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-status.json"));
  assert.equal(status.state, "unavailable");
  assert.ok(!result.files.has("benchmarks/results/test262-standalone-ir-report.json"));
  assert.ok(!result.commands.some((command) => command[1] === "run"));
});
test("Pages bridge rejects a Host report in the standalone artifact", () => {
  assert.throws(() => retrieveMeasurements([mainArtifact(100)], measured));
});

test("explicit unavailable status suppresses an older IR score instead of serving fallback", () =>
  check(
    { "test262-standalone-ir-status.json": unavailable, "test262-standalone-ir-report.json": allCompileErrors },
    false,
    ["test262-standalone-ir-status.json"],
  ));
test("the Temporal library is compiled for a full standalone run, and no shard depends on it (#9413)", () => {
  const start = workflow.indexOf("  compile-realm-library:");
  const library = workflow.slice(start, workflow.indexOf("  test262-ir-measurement-shard:"));
  const shard = workflow.slice(start + library.length, workflow.indexOf("  merge-ir-measurement:"));
  // Without `needs:` and without the queue's events it is skipped before a shard of the queue could wait.
  assert.doesNotMatch(library, /needs:|merge_group|'push'/);
  assert.match(library, /\n {4}continue-on-error: true\n/);
  assert.match(library, /timeout-minutes: 10\n/);
  const fetch = shard.slice(shard.indexOf("- name: Fetch the Temporal library"), shard.indexOf("- name: Take the"));
  assert.match(fetch, /continue-on-error: true/);
  const take = shard.slice(shard.indexOf("- name: Take the Temporal library"), shard.indexOf("- name: Run shard"));
  assert.match(take, /if node scripts\/check-test262-realm-library\.mjs; then\s+echo "TEST262_REALM_LIBRARY=compiled"/);
  assert.equal(workflow.split("TEST262_REALM_LIBRARY").length, 2);
});

test("IR shards keep the actual dynamic full-corpus harness and completion boundary", () => {
  const measurement = workflow.slice(
    workflow.indexOf("  test262-ir-measurement-shard:"),
    workflow.indexOf("  merge-ir-measurement:"),
  );
  const legacy = fs.readFileSync(join(workflowRoot, ".github/workflows/test262-legacy-shards.yml"), "utf8");
  const body = (block) =>
    block.slice(block.indexOf("      - name: Run shard"), block.indexOf("      - name: Upload shard artifacts")).trim();
  assert.equal(body(measurement), body(legacy));
  // (#8796) The gate is a required check itself, so the shards do not wait for it.
  assert.match(measurement, /needs: \[compiler-path-measurement-plan, compile-realm-library\]\n/);
  assert.doesNotMatch(measurement, /needs\.gate/);
  assert.match(measurement, /TEST262_ORACLE_MODE: honest/);
  assert.match(measurement, /TEST262_PATH_FILTER: ""/);
  assert.doesNotMatch(measurement, /Download compiled|Download selected|prewarm|--require-cache/);
  // (#7537) The bundles come from the shared runner setup, without providers.
  assert.match(measurement, /test262-runner-setup\n\s+with:\n\s+providers: "false"/);
  const setup = fs.readFileSync(join(workflowRoot, ".github/actions/test262-runner-setup/action.yml"), "utf8");
  assert.match(setup, /run: bash scripts\/build-test262-bundles\.sh/);
  const bundles = fs.readFileSync(join(workflowRoot, "scripts/build-test262-bundles.sh"), "utf8");
  assert.match(bundles, /--external:typescript7 --external:typescript7\/\*/);
  // (#8057) The retired JS-host canary and differential workflows are deleted.
  for (const name of ["test262-canary.yml", "test262-differential.yml"])
    assert.ok(!fs.existsSync(join(workflowRoot, ".github/workflows", name)), name);
});

test("the edition merge checks out every module its scripts load (#8818)", () => {
  const merge = workflow.slice(workflow.indexOf("  merge-ir-measurement:"));
  const sparse = merge.slice(merge.indexOf("sparse-checkout: |"), merge.indexOf("sparse-checkout-cone-mode"));
  assert.match(
    sparse,
    /\/\*\n.*'!\/\*\/'.*\n\s+\/\.github\/actions\/\n\s+\/scripts\/\n\s+\/test262\/\n\s+\/tests\/test262-\*\.ts\n/,
  );
  const loaded = new Set();
  const load = (file) => {
    if (loaded.has(file)) return;
    loaded.add(file);
    const source = fs.readFileSync(join(workflowRoot, file), "utf8");
    for (const [, specifier] of source.matchAll(/^(?:import|export)[^;]*?from\s+"(\.[^"]+)"/gm))
      load(join(dirname(file), specifier));
  };
  for (const script of [
    "test262-edition-scope.ts",
    "test262-post-merge-alarm.mjs",
    "validate-test262-completeness.mjs",
  ])
    load(`scripts/${script}`);
  assert.deepEqual(
    [...loaded].filter((file) => !/^scripts\/|^tests\/test262-[^/]*\.ts$/.test(file)),
    [],
  );
});

test("IR merge validates each shard manifest as its own --manifest", () => {
  // 2026-10-26: the merge wrote all 102 manifests into one JSON array and passed
  // that file once; the validator read it as a single malformed manifest
  // ("Expected 102 shard manifests but found 1") and the scheduled measurement
  // never published. Pass the per-shard files, as the other lanes do.
  const merge = workflow.slice(workflow.indexOf("  merge-ir-measurement:"));
  const validate = merge.slice(0, merge.indexOf("      - name: Build requested IR report"));
  assert.match(
    validate,
    /for manifest in ir-shards\/"\$RESULTS"-results-\*\.complete\.json; do\s+manifests\+=\(--manifest "\$manifest"\)/,
  );
  assert.match(validate, /"\$\{manifests\[@\]\}" --expected-shards "\$EXPECTED_SHARDS"/);
  assert.match(validate, /EXPECTED_SHARDS: \$\{\{ needs\.compiler-path-measurement-plan\.outputs\.chunks \}\}/);
  assert.doesNotMatch(validate, /completion\.json'?, JSON\.stringify\(files\.map/);
});

test("complete IR producer publishes even when an unrelated workflow job failed", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, { conclusion: "failure" });
  assert.equal(
    JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-report.json")).compileErrorCases,
    3,
  );
});
test("a failed or missing IR producer cannot publish an artifact as a complete measurement", () => {
  for (const jobs of [
    [],
    [{ name: "merge complete IR standalone measurement", status: "completed", conclusion: "failure" }],
  ]) {
    const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, { jobs });
    assert.equal(
      JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-status.json")).state,
      "unavailable",
    );
    assert.ok(!result.commands.some((command) => command[1] === "run"));
  }
});

test("actual unavailable artifact keeps the original transport reason without a score or history", () => {
  const report = { ...allCompileErrors, measurementState: "unavailable", attemptedCases: 0 };
  const originalError = "PREPARED_TRANSPORT_INVALID: native kernel constructor unavailable";
  const fixture = memoryFiles({
    "ir-measurement/test262-standalone-ir-report.json": report,
    "ir-measurement/results.jsonl":
      JSON.stringify({ compilerPathFailureKind: "transport", error: originalError }) + "\n",
  });
  const snippet = program(workflow, "IR_MEASUREMENT_ARTIFACTS").replace(
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const { readFileSync, writeFileSync } = fs;",
  );
  vm.runInNewContext(snippet, {
    fs: fixture.fs,
    process: { env: { RUN_ID: "12", RUN_ATTEMPT: "1", SOURCE_SHA: "source", TARGET: "standalone" } },
  });
  const status = JSON.parse(fixture.files.get("ir-measurement/test262-standalone-ir-status.json"));
  assert.equal(status.state, "unavailable");
  assert.equal(status.reason, originalError);
  assert.equal(status.verifiedExecutionCases, 0);
  assert.ok(!fixture.files.has("ir-measurement/ir/runs/standalone-index.json"));
  assert.ok(!fixture.files.has("ir-measurement/ir/test262-standalone-categories.json"));
  assert.deepEqual(JSON.parse(fixture.files.get("ir-measurement/test262-standalone-ir-report.json")), report);
});
test("Pages publishes an explicit unavailable status, not an unavailable score or history", () => {
  const result = retrieveMeasurements([mainArtifact(100)], {
    ...allCompileErrors,
    measurementState: "unavailable",
    attemptedCases: 0,
  });
  assert.equal(
    JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-status.json")).reason,
    "Actual strict compiler API is unavailable",
  );
  assert.ok(!result.files.has("benchmarks/results/test262-standalone-ir-report.json"));
  assert.ok(!result.files.has("benchmarks/results/ir/runs/standalone-index.json"));
});
test("Pages refuses an unavailable status whose actual result was measured", () => {
  assert.throws(() =>
    retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
      status: { ...allCompileErrors, baseline_sha: "source", state: "unavailable", reason: "contradiction" },
    }),
  );
});
// #7616: the merge queue's current-edition measurement on the site.
const fullWithEditions = (dir) => ({
  "test262-standalone-editions.json": { editions: rawEditions },
  "runs/standalone-editions-index.json": {
    runs: [{ timestamp: dir, editions: [] }],
  },
});
const publishedEditions = (result) =>
  JSON.parse(result.files.get("benchmarks/results/ir/test262-standalone-editions.json"));
const publishedHistory = (result) =>
  JSON.parse(result.files.get("benchmarks/results/ir/runs/standalone-editions-index.json")).runs;
const editionPoints = (result) => publishedHistory(result).filter((run) => run.scope === "edition");
test("a landed merge newer than the full run is published beside the full run's rows, with its own commit and date", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "head")],
  });
  const published = publishedEditions(result);
  // Counted as generate-editions counts: compile_timeout is a compile error.
  assert.deepEqual(published.currentEdition, {
    edition: "ES5",
    pass: 2,
    fail: 1,
    ce: 1,
    skip: 0,
    total: 4,
    pct: 50,
    sourceSha: "head",
    measuredAt: "2026-11-27T12:00:00Z",
    runId: "head-run",
  });
  // Every row the pages draw, sum or scale stays the full run's, under the full run's identity.
  assert.deepEqual(published.editions, rawEditions);
  assert.equal(published.baseline_sha, "source");
  assert.equal(
    JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-report.json")).baseline_sha,
    "source",
  );
  const [point] = editionPoints(result);
  assert.deepEqual(point.editions, [{ edition: "ES5", pass: 2, total: 4 }]);
  assert.equal(point.sourceSha, "head");
});
test("a queue group that never landed on main is not shown, and not even downloaded", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "ejected")],
  });
  assert.equal(publishedEditions(result).currentEdition, undefined);
  assert.deepEqual(editionPoints(result), []);
  assert.ok(!result.commands.some((command) => command.includes("ejected-run")));
});
test("an edition measurement older than the full run is not current, but stays in the history", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "older", "2026-11-28T12:00:00Z")],
  });
  assert.equal(publishedEditions(result).currentEdition, undefined);
  assert.deepEqual(
    editionPoints(result).map((run) => run.sourceSha),
    ["older"],
  );
});
test("the newest landed commit wins, whatever the upload order", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    // The group of "head" uploaded first; a run of the earlier commit uploaded later the same day.
    editionArtifacts: [editionArtifact(600, "older"), editionArtifact(500, "head")],
  });
  assert.equal(publishedEditions(result).currentEdition.sourceSha, "head");
});
test("a wrong, unreadable or inconsistent edition artifact is refused with a warning, never failing the deploy", () => {
  const missing = (file) => () => ({
    ...editionRunFiles("head"),
    [file]: undefined,
  });
  for (const [label, options] of [
    ["edition configured at that commit", { configuredEdition: "ES2015" }],
    [
      "scope edition",
      {
        editionRun: () => editionRunFiles("head", { scope: { edition: "ES2015" } }),
      },
    ],
    [
      "scope commit",
      {
        editionRun: () => editionRunFiles("head", { scope: { sourceSha: "source" } }),
      },
    ],
    [
      "report commit",
      {
        editionRun: () => editionRunFiles("head", { report: { sourceSha: "older" } }),
      },
    ],
    [
      "report edition",
      {
        editionRun: () => editionRunFiles("head", { report: { edition: "ES2015" } }),
      },
    ],
    [
      "compiler path",
      {
        editionRun: () => editionRunFiles("head", { scope: { compilerPath: "legacy" } }),
      },
    ],
    [
      "target",
      {
        editionRun: () => editionRunFiles("head", { scope: { target: "gc" } }),
      },
    ],
    [
      "no compilerPath",
      {
        editionRun: () => editionRunFiles("head", { scope: { compilerPath: undefined } }),
      },
    ],
    [
      "full-scope measurement",
      {
        editionRun: () => editionRunFiles("head", { scope: { scope: "full" } }),
      },
    ],
    [
      "row count",
      {
        editionRun: () =>
          editionRunFiles("head", {
            report: { counts: { pass: 2, total: 9 } },
          }),
      },
    ],
    [
      "an edition file without a row",
      { editionRun: () => editionRunFiles("head", { editionPaths: ["test/a.js", "test/gone.js"] }) },
    ],
    ["no scope.json", { editionRun: missing("scope.json") }],
    ["no edition report", { editionRun: missing("edition-report.json") }],
    ["no results", { editionRun: missing("results.jsonl") }],
    [
      "unparsable results",
      {
        editionRun: () => ({
          ...editionRunFiles("head"),
          "results.jsonl": "{not json\n",
        }),
      },
    ],
    ["failed download", { editionDownloadFails: true }],
    ["failed run lookup", { editionRunLookupFails: true }],
  ]) {
    const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
      editionFiles: fullWithEditions,
      editionArtifacts: [editionArtifact(500, "head")],
      ...options,
    });
    assert.equal(publishedEditions(result).currentEdition, undefined, label);
    assert.deepEqual(editionPoints(result), [], label);
    assert.equal(result.warnings.length, 1, label);
  }
});
test("an artifact that is not an IR edition measurement is refused before its commit's edition config is read", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "head")],
    editionRun: () => editionRunFiles("head", { scope: { compilerPath: undefined } }),
  });
  assert.ok(!result.gitCommands.some((args) => args[0] === "show"));
});
test("an edition run of a commit before #7616 is not even downloaded", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "head")],
    predating: ["head"],
  });
  assert.ok(!result.commands.some((command) => command.includes("head-run")));
  assert.equal(publishedEditions(result).currentEdition, undefined);
  assert.deepEqual(result.warnings, []);
});
test("an edition run whose producer job failed (a regression) is not shown", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "head")],
    jobsOf: (runId) => (runId === "head-run" ? [{ ...producerJob, conclusion: "failure" }] : undefined),
  });
  assert.equal(publishedEditions(result).currentEdition, undefined);
});
test("an edition run is never published without a measured full run", () => {
  const result = retrieveMeasurements([], allCompileErrors, {
    editionArtifacts: [editionArtifact(500, "head")],
  });
  assert.equal(
    JSON.parse(result.files.get("benchmarks/results/test262-standalone-ir-status.json")).state,
    "unavailable",
  );
  assert.ok(!result.files.has("benchmarks/results/test262-standalone-ir-report.json"));
  assert.ok(!result.files.has("benchmarks/results/ir/test262-standalone-editions.json"));
});
test("the edition history keeps the newest edition measurement of each day", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [
      editionArtifact(500, "head", "2026-11-27T10:00:00Z"),
      editionArtifact(400, "older", "2026-11-27T09:00:00Z"),
    ],
  });
  assert.deepEqual(
    editionPoints(result).map((run) => run.sourceSha),
    ["head"],
  );
});
test("the deploy publishes through the measurement script", () => {
  assert.match(pagesWorkflow, /run: node scripts\/test262-ir-site-measurements\.mjs\n/);
});

test("a queue run that also measured later editions shows only the current edition's rows (#8864)", () => {
  const result = retrieveMeasurements([mainArtifact(100)], allCompileErrors, {
    editionFiles: fullWithEditions,
    editionArtifacts: [editionArtifact(500, "head")],
    editionRun: () => editionRunFiles("head", { editionPaths: ["test/a.js", "test/d.js"] }),
  });
  const { edition, pass, fail, total } = publishedEditions(result).currentEdition;
  assert.deepEqual({ edition, pass, fail, total }, { edition: "ES5", pass: 1, fail: 1, total: 2 });
});
