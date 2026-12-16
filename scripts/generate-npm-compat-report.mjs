#!/usr/bin/env node
// Generates the committed npm-package-compatibility summary consumed by the
// website's "npm compatibility" page (website/public/npm-compat.html +
// website/components/npm-compat-chart.js) — mirrors the existing
// `scripts/generate-playground-benchmark-sidebar.mjs` convention: a
// build-time-generated, COMMITTED JSON artifact, fetched client-side at
// runtime, not templated into the HTML.
//
// Reuses the existing tests/dogfood/*-harness.mjs `runHarness()` exports for
// compile/validate/differential-correctness data (each already does this,
// no need to duplicate that logic) and adds head-to-head perf comparisons of
// the compiled Wasm export against the SAME pinned package running natively
// under Node. Both perf lanes compile the package and its driver on the
// Prepared whole-program path (#8054); Wasm owns the repeated-call loop, and
// the static and runtime-dynamic lanes differ in when the input is known.
//
// Scope: only packages with a real, committed, reproducible dogfood harness.
// mustache/diff/dayjs were probed
// ad-hoc (see their issue files, #3720/#3721/#3747) but have no committed
// harness yet — deliberately NOT included here rather than fabricating
// numbers from a one-off, non-reproducible probe.
//
// Invoke: `pnpm run generate:npm-compat` (writes benchmarks/results/npm-compat.json
// and copies it to website/public/benchmarks/results/).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { Session } from "node:inspector";

import { ModuleResolver, resolveAllImports } from "../src/index.ts";
import {
  compilePreparedBenchmark,
  PREPARED_COMPILER_PATH,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.ts";
import { optimizeBinaryAsync } from "../src/optimize.ts";

import { runHarness as runAcorn } from "../tests/dogfood/acorn-harness.mjs";
import { runHarness as runAcornOfficialSuite } from "../tests/dogfood/acorn-official-suite.mjs";
import { runHarness as runMarked } from "../tests/dogfood/marked-harness.mjs";
import { runHarness as runMarkedUpstreamSuite } from "../tests/dogfood/marked-upstream-suite.mjs";
import { runHarness as runClsx } from "../tests/dogfood/clsx-harness.mjs";
import { runHarness as runClsxUpstreamSuite } from "../tests/dogfood/clsx-upstream-suite.mjs";
import { runHarness as runCookie } from "../tests/dogfood/cookie-harness.mjs";
import { runHarness as runCookieUpstreamSuite } from "../tests/dogfood/cookie-upstream-suite.mjs";
import { correctnessRollup, correctnessVerdict } from "./lib/npm-compat-correctness.mjs"; // (#4127)
import { classifyPackageRow, esEditionRollup } from "./lib/npm-compat-es-edition.mjs";
import { runHarness as runEslint } from "../tests/dogfood/eslint-harness.mjs";
import { runHarness as runEslintWorkload } from "../tests/dogfood/eslint-workload-harness.mjs";
import { runHarness as runEslintUpstreamSuite } from "../tests/dogfood/eslint-upstream-suite.mjs";
import { runHarness as runReduxWorkload } from "../tests/dogfood/redux-workload-harness.mjs";
import { runHarness as runReduxUpstreamSuite } from "../tests/dogfood/redux-upstream-suite.mjs";
import { runHarness as runJsdomWorkload } from "../tests/dogfood/jsdom-harness.mjs";
import { runHarness as runJsdomUpstreamSuite } from "../tests/dogfood/jsdom-upstream-suite.mjs";
import { runHarness as runPrettier } from "../tests/dogfood/prettier-harness.mjs";
import { runHarness as runPrettierUpstreamSuite } from "../tests/dogfood/prettier-upstream-suite.mjs";
import { runHarness as runReact } from "../tests/dogfood/react-harness.mjs";
import { runHarness as runReactUpstreamSuite } from "../tests/dogfood/react-upstream-suite.mjs";
import { runHarness as runLitUpstreamSuite } from "../tests/dogfood/lit-upstream-suite.mjs";
import { runHarness as runReactDomUpstreamSuite } from "../tests/dogfood/react-dom-upstream-suite.mjs";
import { runHarness as runHonoUpstreamSuite } from "../tests/dogfood/hono-upstream-suite.mjs";
import { runHarness as runLodashUpstreamSuite } from "../tests/dogfood/lodash-upstream-suite.mjs";
import { runHarness as runUuidUpstreamSuite } from "../tests/dogfood/uuid-upstream-suite.mjs";
import { runHarness as runMomentUpstreamSuite } from "../tests/dogfood/moment-upstream-suite.mjs";
import { runHarness as runAxiosUpstreamSuite } from "../tests/dogfood/axios-upstream-suite.mjs";
import { runHarness as runStylelintUpstreamSuite } from "../tests/dogfood/stylelint-upstream-suite.mjs";
import { runHarness as runThreeUpstreamSuite } from "../tests/dogfood/three-upstream-suite.mjs";
import { runHarness as runStyledComponentsUpstreamSuite } from "../tests/dogfood/styled-components-upstream-suite.mjs";
import { runHarness as runWebpackUpstreamSuite } from "../tests/dogfood/webpack-upstream-suite.mjs";
import { runHarness as runJestUpstreamSuite } from "../tests/dogfood/jest-upstream-suite.mjs";
import { runHarness as runTailwindcssUpstreamSuite } from "../tests/dogfood/tailwindcss-upstream-suite.mjs";
import { runHarness as runTypescriptUpstreamSuite } from "../tests/dogfood/typescript-upstream-suite.mjs";
import { NPM_COMPAT_ALL_PACKAGE_NAMES, NPM_COMPAT_CATALOG } from "../tests/dogfood/npm-compat-catalog.mjs";
import { runNpmCompatCatalogHarness } from "../tests/dogfood/npm-compat-catalog-harness.mjs";
import { NPM_COMPAT_UPSTREAM_SOURCES } from "../tests/dogfood/npm-compat-upstream-sources.mjs";

import { setupAcorn } from "../tests/dogfood/setup-acorn.mjs";
import { setupClsx } from "../tests/dogfood/setup-clsx.mjs";
import { setupCookie } from "../tests/dogfood/setup-cookie.mjs";
import { setupEslint } from "../tests/dogfood/setup-eslint.mjs";
import { setupMarked } from "../tests/dogfood/setup-marked.mjs";
import { setupPrettier } from "../tests/dogfood/setup-prettier.mjs";
import { setupReact } from "../tests/dogfood/setup-react.mjs";
import { CLSX_OPS } from "../tests/dogfood/clsx-ops.mjs";
import { setupNpmCompatCatalogPackage } from "../tests/dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_LANE_ARITY,
} from "../tests/dogfood/npm-compat-perf-specs.mjs";
import { COOKIE_OPS } from "../tests/dogfood/cookie-ops.mjs";
import {
  failedPerfLane,
  measureStandalonePerf,
  mergeNpmPerfHistory,
  npmPerfHistoryPoint,
  npmPerfRows,
  packagePerfRecord,
  resolveStandalonePerfLanes,
  skippedPerfLane,
  STANDALONE_PERF_LANES,
  childLaneFailureDiagnostic,
} from "./lib/npm-compat-perf.mjs";
import {
  laneBudgetOverrun,
  optimizationReceiptHolds,
  optimizeStandaloneLaneBinary,
  takeLanePhase,
  writeLanePhase,
} from "./lib/npm-compat-opt-budget.mjs";
import { summarizePlaygroundFiles } from "./lib/npm-compat-playground.mjs";
import { abortSiteOf, renderHarnessThrownText } from "./lib/wasm-exn-render.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const PACKAGE_NAMES = [...NPM_COMPAT_ALL_PACKAGE_NAMES];
const UPSTREAM_SUITE_RUNNERS = new Map([
  ["acorn", runAcornOfficialSuite],
  ["axios", runAxiosUpstreamSuite],
  ["clsx", runClsxUpstreamSuite],
  ["cookie", runCookieUpstreamSuite],
  ["eslint", runEslintUpstreamSuite],
  ["hono", runHonoUpstreamSuite],
  ["jest", runJestUpstreamSuite],
  ["jsdom", runJsdomUpstreamSuite],
  ["lit", runLitUpstreamSuite],
  ["lodash", (options) => runLodashUpstreamSuite({ ...options, packageName: "lodash" })],
  ["lodash-es", (options) => runLodashUpstreamSuite({ ...options, packageName: "lodash-es" })],
  ["marked", runMarkedUpstreamSuite],
  ["moment", runMomentUpstreamSuite],
  ["prettier", runPrettierUpstreamSuite],
  ["react", runReactUpstreamSuite],
  ["react-dom", runReactDomUpstreamSuite],
  ["redux", runReduxUpstreamSuite],
  ["styled-components", runStyledComponentsUpstreamSuite],
  ["stylelint", runStylelintUpstreamSuite],
  ["tailwindcss", runTailwindcssUpstreamSuite],
  ["three", runThreeUpstreamSuite],
  ["typescript", runTypescriptUpstreamSuite],
  ["uuid", runUuidUpstreamSuite],
  ["webpack", runWebpackUpstreamSuite],
]);

const CONFIGURED_UPSTREAM_NAMES = NPM_COMPAT_UPSTREAM_SOURCES.filter((entry) => entry.suiteScript)
  .map((entry) => entry.name)
  .sort();
const WIRED_UPSTREAM_NAMES = [...UPSTREAM_SUITE_RUNNERS.keys()].sort();
if (JSON.stringify(CONFIGURED_UPSTREAM_NAMES) !== JSON.stringify(WIRED_UPSTREAM_NAMES)) {
  throw new Error(
    `npm-compat upstream runner registry mismatch\nconfigured: ${CONFIGURED_UPSTREAM_NAMES.join(", ")}\nwired: ${WIRED_UPSTREAM_NAMES.join(", ")}`,
  );
}

function runConfiguredUpstreamSuite(name, options) {
  const runner = UPSTREAM_SUITE_RUNNERS.get(name);
  if (!runner) throw new Error(`npm-compat has no upstream suite runner for ${name}`);
  return runner(options);
}
// Committed npm API snapshot keeps report generation deterministic and offline.
// Refresh these together from:
// https://api.npmjs.org/downloads/point/last-week/{package}
const NPM_DOWNLOADS_SNAPSHOT = {
  start: "2026-07-23",
  end: "2026-07-29",
  packages: {
    acorn: 240_886_853,
    cookie: 173_435_452,
    react: 162_687_688,
    eslint: 152_308_132,
    prettier: 117_242_232,
    tailwindcss: 117_155_768,
    axios: 112_353_408,
    clsx: 104_930_549,
    jsdom: 89_317_829,
    marked: 60_496_071,
    webpack: 55_617_769,
    hono: 53_123_258,
    jest: 46_631_732,
    redux: 40_344_956,
    moment: 34_294_671,
    three: 12_487_515,
    "styled-components": 11_029_759,
    stylelint: 10_427_988,
    lit: 6_829_692,
    uuid: 275_892_096,
    typescript: 250_686_863,
    lodash: 164_859_858,
    "lodash-es": 42_294_984,
    "react-dom": 139_740_993,
  },
};
const cliArgs = process.argv.slice(2);

function optionValue(name) {
  const exact = cliArgs.indexOf(name);
  if (exact >= 0) return cliArgs[exact + 1];
  const prefix = `${name}=`;
  return cliArgs.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

const onlyArg = optionValue("--only");
const selectedPackages = new Set(
  onlyArg
    ? onlyArg
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean)
    : PACKAGE_NAMES,
);
const unknownPackages = [...selectedPackages].filter((name) => !PACKAGE_NAMES.includes(name));
if (unknownPackages.length > 0 || selectedPackages.size === 0) {
  throw new Error(
    `--only expects one or more of ${PACKAGE_NAMES.join(", ")}; received ${unknownPackages.join(", ") || "(empty)"}`,
  );
}
const focusedRun = selectedPackages.size !== PACKAGE_NAMES.length;
const partialOutputPath = optionValue("--partial-output");
if (partialOutputPath && !focusedRun) {
  throw new Error("--partial-output requires a focused run via --only");
}
const writeArtifacts = !cliArgs.includes("--no-write") && !focusedRun;
const inspectRuntimeErrors = cliArgs.includes("--inspect-runtime-errors");
const inspectBinaryPath = optionValue("--inspect-binary");
// (#6742) Wall-clock budget of a bounded lane child (`standaloneLaneInChild`).
// The standalone wasm-opt step gets whatever the budget leaves after codegen,
// minus a reserve for instantiation, the checksum and the timed rounds.
const laneBudgetMs = Number(optionValue("--lane-budget-ms") ?? NaN);
const LANE_MEASUREMENT_RESERVE_FRACTION = 0.25;
function standaloneOptimizationDeadline() {
  if (!Number.isFinite(laneBudgetMs)) return undefined;
  return laneBudgetMs * (1 - LANE_MEASUREMENT_RESERVE_FRACTION);
}
/** (#6742) Record the running phase for the parent of a bounded lane child. */
function markLanePhase(phase) {
  if (!Number.isFinite(laneBudgetMs) || !partialOutputPath) return;
  writeLanePhase(resolve(ROOT, partialOutputPath), phase, performance.now());
}

/**
 * Keep an optimization-error module inspectable: that status usually means the
 * raw module is invalid, and `wasm-opt` run by hand on it names the bad function.
 */
function writeUnoptimizedInspectBinary(binary) {
  if (!inspectBinaryPath) return;
  writeFileSync(inspectBinaryPath, binary);
  console.log(`[npm-compat] wrote unoptimized standalone binary to ${inspectBinaryPath}`);
}
const preserveDebugNames = cliArgs.includes("--preserve-debug-names");
const reuseStandaloneBinaryPath = optionValue("--reuse-standalone-binary");
const profileRuntime = optionValue("--profile-runtime");
const profileOutputPath = optionValue("--profile-output");
const profileIterations = Number(optionValue("--profile-iterations") ?? 40);
const perfOnly = cliArgs.includes("--perf-only");
const selectedLane = optionValue("--lane") ?? "both";
// (#8054) `both` is the two standalone lanes. The JS-host lane ended: CI measures the Prepared path only.
const NPM_COMPAT_LANES = ["both", "standalone", "standalone-static", "standalone-dynamic"];
if (!NPM_COMPAT_LANES.includes(selectedLane)) {
  throw new Error(`--lane expects one of ${NPM_COMPAT_LANES.join(", ")}`);
}
const runStandaloneLane =
  selectedLane === "both" || selectedLane === "standalone" || selectedLane === "standalone-static";
const runStandaloneDynamicLane = selectedLane === "both" || selectedLane === "standalone-dynamic";
if (perfOnly && selectedPackages.size !== 1) {
  throw new Error("--perf-only requires exactly one package via --only");
}
if (profileRuntime && !["wasm", "node"].includes(profileRuntime)) {
  throw new Error("--profile-runtime expects wasm or node");
}
if (profileRuntime && !profileOutputPath) {
  throw new Error("--profile-runtime requires --profile-output <file.cpuprofile>");
}
if (!Number.isSafeInteger(profileIterations) || profileIterations < 1) {
  throw new Error("--profile-iterations expects a positive integer");
}
if (reuseStandaloneBinaryPath && writeArtifacts) {
  throw new Error("--reuse-standalone-binary is diagnostic-only and cannot publish npm-compat artifacts");
}

const RESULTS_PATH = resolve(ROOT, "benchmarks", "results", "npm-compat.json");
const PUBLIC_PATH = resolve(ROOT, "website", "public", "benchmarks", "results", "npm-compat.json");
// Sibling artifact in the EXACT row shape `<perf-benchmark-chart mode="perf">`
// consumes (name / wasmUs / jsUs / ratioStd), so the npm-compat page reuses the
// landing page's own chart component instead of re-implementing a bar chart.
// `jsUs` is the native-Node time — the component's baseline tick.
const PERF_RESULTS_PATH = resolve(ROOT, "benchmarks", "results", "npm-compat-perf.json");
const PERF_PUBLIC_PATH = resolve(ROOT, "website", "public", "benchmarks", "results", "npm-compat-perf.json");
const HISTORY_RESULTS_PATH = resolve(ROOT, "benchmarks", "results", "npm-compat-history.json");
const HISTORY_PUBLIC_PATH = resolve(ROOT, "website", "public", "benchmarks", "results", "npm-compat-history.json");

function readHistoryArtifact() {
  if (!existsSync(HISTORY_RESULTS_PATH)) return { schemaVersion: 1, runs: [] };
  return JSON.parse(readFileSync(HISTORY_RESULTS_PATH, "utf-8"));
}

function committedHistoryPoints() {
  try {
    const revisions = execFileSync(
      "git",
      ["log", "--format=%H", "--reverse", "--", "benchmarks/results/npm-compat.json"],
      {
        cwd: ROOT,
        encoding: "utf-8",
      },
    )
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    return revisions
      .map((revision) => {
        const report = JSON.parse(
          execFileSync("git", ["show", `${revision}:benchmarks/results/npm-compat.json`], {
            cwd: ROOT,
            encoding: "utf-8",
            maxBuffer: 16 * 1024 * 1024,
          }),
        );
        // `recordedIn`, NOT `sourceRevision`: this is the commit that committed
        // the measurement, which is never the commit it was measured at — the
        // generator runs at one revision and its output lands at a later one.
        // Recording it as `sourceRevision` was the bug that ate the history. The
        // refresh workflow checks out `fetch-depth: 1`, so this log yields
        // exactly one revision, HEAD, whose committed artifact holds the
        // PREVIOUS run — labelling that point `sourceRevision: HEAD` made it
        // collide with the live point (also HEAD) and the previous run was
        // dropped on every single refresh. See mergeNpmPerfHistory.
        return {
          ...npmPerfHistoryPoint(report.packages ?? [], report.generatedAt, null, report.performanceMethodology),
          recordedIn: revision,
        };
      })
      .filter((point) => Object.keys(point.packages).length > 0);
  } catch (error) {
    console.warn(
      `[npm-compat] could not backfill committed performance history: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return [];
  }
}

function currentRevision() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf-8" }).trim();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Performance lanes (#8054): every lane compiles its package and driver on the
// Prepared whole-program path (`compilePreparedBenchmark`), standalone, host-free.
// A refusal is the lane's failed record (#3904), never a fallback compile.
// ---------------------------------------------------------------------------
const STANDALONE_STATIC_OPERATION_EXPORT = "__npmCompatStaticOperation";
const CLSX_PERF_OP_NAME = "op_two_strings";
const NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL = 4;
const GENERIC_PERF_RUNTIME_SEED = 4381;
const SELECTED_PERF_LANES = { "standalone-static": runStandaloneLane, "standalone-dynamic": runStandaloneDynamicLane };

function requestedOptimizationMetadata(extra = {}) {
  return {
    optimizationRequested: true,
    optimizationVerified: false,
    ...extra,
    // (#6742) A lane records the level that actually produced its artifact, which the size/time budget may lower.
    optimizationLevel: extra.optimizationLevel ?? NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL,
  };
}

function failedLane(inputMode, status, diagnostic, extra = {}) {
  return failedPerfLane(
    "standalone",
    status,
    diagnostic,
    requestedOptimizationMetadata({ compilerPath: PREPARED_COMPILER_PATH, inputMode, ...extra }),
  );
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function chunkedStringArray(value, chunkSize = 1024) {
  const chunks = [];
  for (let offset = 0; offset < value.length; offset += chunkSize) {
    chunks.push(JSON.stringify(value.slice(offset, offset + chunkSize)));
  }
  return `[${chunks.join(",\n")}]`;
}

function inspectorPost(session, method) {
  return new Promise((resolvePost, rejectPost) => {
    session.post(method, (error, value) => (error ? rejectPost(error) : resolvePost(value)));
  });
}

async function captureRuntimeProfile(operation) {
  const session = new Session();
  session.connect();
  try {
    await inspectorPost(session, "Profiler.enable");
    await inspectorPost(session, "Profiler.start");
    for (let iteration = 0; iteration < profileIterations; iteration++) operation();
    const { profile } = await inspectorPost(session, "Profiler.stop");
    writeFileSync(profileOutputPath, JSON.stringify(profile));
    console.log(
      `[npm-compat] wrote ${profileRuntime} runtime profile (${profileIterations} operation(s)) to ${profileOutputPath}`,
    );
  } finally {
    session.disconnect();
  }
}

/**
 * (#6661, #6666) Render a module-init throw. Every standalone module that can
 * throw publishes an `__exn_render_*` pair, so an opaque label that survives
 * means either a binary without the pair, or a payload that is neither an Error
 * nor a string reaching the lite renderer; name which.
 */
function renderModuleInitThrow(error, instance) {
  const text = renderHarnessThrownText(error, instance);
  if (!instance || !text.includes("non-stringifiable payload")) return text;
  if (typeof instance.exports?.__exn_render_prepare === "function") {
    return `${text}: the payload is not an Error or string the module's renderer can read (see #6666)`;
  }
  return `${text}: the module publishes no __exn_render_* exports (see #6666)`;
}

/** A trap at a run-time abort site names the dynamic operation the Prepared path could not perform (#7486). */
function laneRuntimeError(error, instance, abortSites) {
  const site = abortSiteOf(instance, abortSites);
  return renderHarnessThrownText(error, instance) + (site ? ` (abort site in ${site.name}: ${site.detail})` : "");
}

function refusalRecord(build) {
  return {
    status: build.stage === "host-import" ? "host-import-error" : "compile-error",
    diagnostic: `${build.stage}: ${build.error}`,
  };
}

/** A bespoke driver next to its package file, behind the typed TS entry the Prepared path calls. */
function packageDriverProgram(packageFileName, packageSource, driver, exports) {
  const typed = typedEntryProgram(driver, exports);
  return { ...typed, files: { [packageFileName]: packageSource, ...typed.files } };
}

/**
 * The package graph a generated driver imports, resolved from disk exactly as `compileProject` resolves it
 * (standalone: ESM `exports` maps, the CJS rewrite, the `process.env` fold), handed to the Prepared entry with the
 * driver behind the typed TS entry.
 */
function resolvedDriverProgram(setup, lane, driver) {
  const driverPath = join(setup.root, `.js2-npm-compat-perf-${lane}.mjs`);
  writeFileSync(driverPath, driver);
  try {
    const resolver = new ModuleResolver(setup.root, { allowJs: true, target: "standalone" });
    const entry = resolver.canonicalize(driverPath);
    const graph = resolveAllImports(entry, resolver);
    const [unresolved] = resolver.getDiagnostics();
    if (unresolved) throw new Error(`${unresolved.file}:${unresolved.line}: ${unresolved.message}`);
    const root = dirname(entry);
    const files = {};
    for (const [file, text] of graph) {
      if (file === entry) continue;
      const key = relative(root, file);
      files[key.startsWith(".") ? key : `./${key}`] = text;
    }
    const typed = typedEntryProgram(graph.get(entry), [
      { name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: NPM_COMPAT_PERF_LANE_ARITY[lane] },
    ]);
    return { ...typed, files: { ...files, ...typed.files } };
  } finally {
    rmSync(driverPath, { force: true });
  }
}

/**
 * Acorn's compile-time-static lane: run the static operation once in Wasm, then measure the residual module
 * `iterations * value`, so the lane shows what compile-time evaluation leaves of the workload.
 */
async function foldStaticOperation(lane, fail, elapsed) {
  const stage = await compilePreparedBenchmark(lane.program, { target: "standalone" });
  if (!stage.ok) {
    const { status, diagnostic } = refusalRecord(stage);
    return { failure: fail(status, diagnostic, { phase: "static-evaluation", compileDurationMs: elapsed() }) };
  }
  let instance;
  let value;
  let stageDurationMs;
  try {
    ({ instance } = await WebAssembly.instantiate(stage.binary, {}));
    instance.exports.__module_init?.();
    const started = performance.now();
    value = instance.exports[lane.staticOperationExport]();
    stageDurationMs = performance.now() - started;
  } catch (error) {
    return {
      failure: fail("runtime-error", laneRuntimeError(error, instance, stage.abortSites), {
        phase: "static-evaluation",
        compileDurationMs: elapsed(),
        binaryBytes: stage.binary.length,
      }),
    };
  }
  if (!Number.isFinite(value)) {
    return {
      failure: fail("runtime-error", `static operation must return a finite number, received ${String(value)}`, {
        phase: "static-evaluation",
        compileDurationMs: elapsed(),
        binaryBytes: stage.binary.length,
      }),
    };
  }
  const residual = Object.is(value, -0) ? "-0" : String(value);
  return {
    program: {
      files: {
        "residual.ts": `export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations: number): number {\n  return iterations * ${residual};\n}\n`,
      },
      entry: "residual.ts",
    },
    staticEvaluation: {
      operationEvaluatedInWasm: true,
      operationResultType: "number",
      stageDurationMs,
      stageBinaryBytes: stage.binary.length,
      stageModuleImportCount: 0,
    },
  };
}

/** Prepared compile (after the static fold, if any), then wasm-opt under the lane's size/time budget (#6742). */
async function buildPreparedLaneBinary(lane, fail) {
  if (reuseStandaloneBinaryPath) {
    return {
      binary: readFileSync(reuseStandaloneBinaryPath),
      compileDurationMs: 0,
      optimizationMetadata: requestedOptimizationMetadata({ binaryProvenance: "reused-unverified" }),
      abortSites: [],
    };
  }
  markLanePhase("codegen");
  const started = performance.now();
  const elapsed = () => performance.now() - started;
  let { program } = lane;
  let staticEvaluation;
  if (lane.staticOperationExport) {
    const folded = await foldStaticOperation(lane, fail, elapsed);
    if (folded.failure) return folded;
    ({ program, staticEvaluation } = folded);
  }
  const build = await compilePreparedBenchmark(program, { target: "standalone" });
  if (!build.ok) {
    const { status, diagnostic } = refusalRecord(build);
    return {
      failure: fail(status, diagnostic, {
        ...(staticEvaluation ? { phase: "static-residual" } : {}),
        compileDurationMs: elapsed(),
      }),
    };
  }
  writeUnoptimizedInspectBinary(build.binary);
  const optimized = await optimizeStandaloneLaneBinary(build.binary, {
    optimize: optimizeBinaryAsync,
    requestedLevel: NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL,
    deadline: standaloneOptimizationDeadline(),
    preserveNames: preserveDebugNames,
    onAttempt: ({ level, timeoutMs }) => markLanePhase(`wasm-opt -O${level} (limit ${timeoutMs} ms)`),
  });
  markLanePhase(`instantiate and measure (optimized at -O${optimized.metadata.optimizationLevel})`);
  return {
    binary: optimized.binary,
    compileDurationMs: elapsed(),
    preparedCompileDurationMs: build.compileMs,
    optimizationMetadata: optimized.metadata,
    abortSites: build.abortSites,
    ...(staticEvaluation ? { staticEvaluation } : {}),
  };
}

/**
 * Compile, instantiate host-free, check the checksum against native Node, and time one lane.
 *
 * @param {{ inputMode: string, sampleOp: string, program: object, staticOperationExport?: string,
 *   runtimeArgument?: number, nodeOperation: (runtimeArgument: number | undefined, index: number) => number,
 *   oracleFailure?: string }} lane
 */
async function measurePreparedLane(lane) {
  const { inputMode, runtimeArgument } = lane;
  const fail = (status, diagnostic, extra = {}) => failedLane(inputMode, status, diagnostic, extra);
  const built = await buildPreparedLaneBinary(lane, fail);
  if (built.failure) return built.failure;
  const { binary, abortSites } = built;
  const receipt = {
    compileDurationMs: built.compileDurationMs,
    ...(built.preparedCompileDurationMs === undefined
      ? {}
      : { preparedCompileDurationMs: built.preparedCompileDurationMs }),
    binaryBytes: binary.length,
    ...built.optimizationMetadata,
  };
  if (inspectBinaryPath) {
    writeFileSync(inspectBinaryPath, binary);
    console.log(`[npm-compat] wrote standalone binary to ${inspectBinaryPath}`);
  }

  let module;
  const moduleCompileStarted = performance.now();
  try {
    module = await WebAssembly.compile(binary);
  } catch (error) {
    return fail("validation-error", errorText(error), receipt);
  }
  const moduleCompileDurationMs = performance.now() - moduleCompileStarted;

  let instance;
  let instantiateDurationMs;
  let moduleInitDurationMs;
  try {
    const instantiateStarted = performance.now();
    instance = await WebAssembly.instantiate(module, {});
    instantiateDurationMs = performance.now() - instantiateStarted;
    const moduleInit = instance.exports.__module_init;
    if (typeof moduleInit === "function") {
      const moduleInitStarted = performance.now();
      moduleInit();
      moduleInitDurationMs = performance.now() - moduleInitStarted;
    }
  } catch (error) {
    return fail("runtime-error", renderModuleInitThrow(error, instance), {
      phase: instance ? "module-init" : "instantiate",
      ...receipt,
    });
  }
  const timings = { ...receipt, moduleCompileDurationMs, instantiateDurationMs, moduleInitDurationMs };
  const wasmBatch = instance.exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
  if (typeof wasmBatch !== "function") {
    return fail("runtime-error", `missing ${NPM_COMPAT_PERF_BENCHMARK_EXPORT} export`, {
      phase: "resolve-export",
      ...timings,
    });
  }
  if (lane.oracleFailure) {
    return fail(
      "oracle-unavailable",
      `standalone lane compiled (${binary.length} bytes) but cannot be checked: ${lane.oracleFailure}`,
      { phase: "checksum", ...timings },
    );
  }

  const invokeWasmBatch = (iterations) =>
    runtimeArgument === undefined ? wasmBatch(iterations) : wasmBatch(iterations, runtimeArgument);
  const nodeBatch = (iterations) => {
    let checksum = 0;
    for (let index = 0; index < iterations; index++) checksum += lane.nodeOperation(runtimeArgument, index);
    return checksum;
  };

  let expectedChecksum;
  let actualChecksum;
  let firstBatchDurationMs;
  try {
    expectedChecksum = nodeBatch(1);
    const firstBatchStarted = performance.now();
    actualChecksum = invokeWasmBatch(1);
    firstBatchDurationMs = performance.now() - firstBatchStarted;
  } catch (error) {
    if (inspectRuntimeErrors) console.error("[npm-compat] standalone checksum error", error);
    return fail("runtime-error", laneRuntimeError(error, instance, abortSites), {
      phase: "checksum",
      ...timings,
      firstBatchDurationMs,
    });
  }
  const checked = { ...timings, firstBatchDurationMs, expectedChecksum, actualChecksum };
  if (!Object.is(actualChecksum, expectedChecksum)) {
    return fail(
      "result-mismatch",
      `checksum mismatch: Wasm ${String(actualChecksum)}, Node ${String(expectedChecksum)}`,
      { phase: "checksum", ...checked },
    );
  }

  try {
    if (profileRuntime === "wasm") await captureRuntimeProfile(() => invokeWasmBatch(1));
    if (profileRuntime === "node") await captureRuntimeProfile(() => nodeBatch(1));
    return {
      ...measureStandalonePerf(lane.sampleOp, invokeWasmBatch, nodeBatch, { inputMode }),
      compilerPath: PREPARED_COMPILER_PATH,
      ...checked,
      ...(runtimeArgument === undefined ? {} : { runtimeArgumentSuppliedAfterCompile: true }),
      ...(built.staticEvaluation ? { staticEvaluation: built.staticEvaluation } : {}),
    };
  } catch (error) {
    return fail("runtime-error", laneRuntimeError(error, instance, abortSites), { phase: "measure", ...checked });
  }
}

/** The selected standalone lanes of one package, measured in process. */
async function selectedPerfRecord(sampleOp, measureLane) {
  const lanes = await resolveStandalonePerfLanes({
    hostBlocked: false,
    selected: SELECTED_PERF_LANES,
    inProcess: measureLane,
  });
  return packagePerfRecord(sampleOp, lanes);
}

// ---------------------------------------------------------------------------
// Bespoke package lanes: Acorn parses its own bundle, clsx and cookie keep
// their pinned operations. The driver's state lives inside the exported
// function and the accumulated value is a `Number(...)` (see the generic
// driver in tests/dogfood/npm-compat-perf-specs.mjs for why).
// ---------------------------------------------------------------------------
async function perfAcorn() {
  const { entryModulePath } = setupAcorn();
  const source = readFileSync(entryModulePath, "utf-8");
  const oracleMod = await import(pathToFileURL(entryModulePath).href);
  const parseOptions = { ecmaVersion: 2022, sourceType: "module" };
  const kilobytes = Math.round(source.length / 1024);
  const sampleOp = `parse(own ${kilobytes}KB dist bundle).body.length`;
  const input = `import { parse } from "./acorn.mjs";

function __npmCompatInput() {
  var chunks = ${chunkedStringArray(source)};
  var input = "";
  for (var index = 0; index < chunks.length; index++) input += chunks[index];
  return input;
}
`;
  const lanes = {
    "standalone-static": () =>
      measurePreparedLane({
        inputMode: "compile-time-static",
        sampleOp,
        program: packageDriverProgram(
          "acorn.mjs",
          source,
          `${input}
export function ${STANDALONE_STATIC_OPERATION_EXPORT}() {
  return parse(__npmCompatInput(), { ecmaVersion: 2022, sourceType: "module" }).body.length;
}`,
          [{ name: STANDALONE_STATIC_OPERATION_EXPORT, arity: 0 }],
        ),
        staticOperationExport: STANDALONE_STATIC_OPERATION_EXPORT,
        nodeOperation: () => oracleMod.parse(source, parseOptions).body.length,
      }),
    // The numeric seed enters only when the compiled export is invoked: the parsed string depends on a post-compile
    // value while the whole loop and the result observation stay inside Wasm.
    "standalone-dynamic": () =>
      measurePreparedLane({
        inputMode: "runtime-dynamic",
        sampleOp: `parse(runtime-suffixed own ${kilobytes}KB dist bundle).body.length`,
        program: packageDriverProgram(
          "acorn.mjs",
          source,
          `${input}
export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations, runtimeSeed) {
  var source = __npmCompatInput();
  var options = { ecmaVersion: 2022, sourceType: "module" };
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    var runtimeInput = source + "\\n/* npm-compat-runtime:" + runtimeSeed + ":" + index + " */";
    checksum += Number(parse(runtimeInput, options).body.length);
  }
  return checksum;
}`,
          [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 2 }],
        ),
        runtimeArgument: 3780,
        nodeOperation: (runtimeSeed, index) =>
          oracleMod.parse(`${source}\n/* npm-compat-runtime:${runtimeSeed}:${index} */`, parseOptions).body.length,
      }),
  };
  return selectedPerfRecord(sampleOp, (lane) => lanes[lane]());
}

async function perfClsx() {
  const { entryModulePath } = setupClsx();
  const source = readFileSync(entryModulePath, "utf-8");
  const op = CLSX_OPS.find((candidate) => candidate.name === CLSX_PERF_OP_NAME);
  const expression = op.code.replace(/^return\s+/, "").replace(/;\s*$/, "");
  const cjsEntryPath = entryModulePath.replace(/\/clsx\.mjs$/, "/clsx.js");
  const { createRequire } = await import("node:module");
  const nativeClsx = createRequire(import.meta.url)(cjsEntryPath).clsx;
  const nodeFn = new Function("clsx", op.code);
  const sampleOp = `${op.name}.length (driver compiled to Wasm)`;
  const lanes = {
    "standalone-static": () =>
      measurePreparedLane({
        inputMode: "compile-time-static",
        sampleOp,
        program: packageDriverProgram(
          "clsx.mjs",
          source,
          `import { clsx } from "./clsx.mjs";

export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations) {
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    checksum += Number((${expression}).length);
  }
  return checksum;
}`,
          [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 1 }],
        ),
        nodeOperation: () => nodeFn(nativeClsx).length,
      }),
    "standalone-dynamic": () =>
      measurePreparedLane({
        inputMode: "runtime-dynamic",
        sampleOp: `${CLSX_PERF_OP_NAME}.length (runtime-generated arguments; driver compiled to Wasm)`,
        program: packageDriverProgram(
          "clsx.mjs",
          source,
          `import { clsx } from "./clsx.mjs";

export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations, runtimeSeed) {
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    var first = "foo-" + runtimeSeed + "-" + index;
    checksum += Number(clsx(first, "bar").length);
  }
  return checksum;
}`,
          [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 2 }],
        ),
        runtimeArgument: 3748,
        nodeOperation: (runtimeSeed, index) => nativeClsx(`foo-${runtimeSeed}-${index}`, "bar").length,
      }),
  };
  return selectedPerfRecord(sampleOp, (lane) => lanes[lane]());
}

async function perfCookie() {
  const { entryModulePath } = setupCookie();
  const source = readFileSync(entryModulePath, "utf-8");
  const nativeModule = await import(pathToFileURL(entryModulePath).href);
  const header = "a=1; b=2; c=3; d=4; e=5; f=6; g=7; h=8";
  const sampleOp = "parseCookie(8-pair header); verify a/h";
  const lanes = {
    "standalone-static": () =>
      measurePreparedLane({
        inputMode: "compile-time-static",
        sampleOp,
        program: packageDriverProgram(
          "cookie.js",
          source,
          `import { parseCookie } from "./cookie.js";

export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations) {
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    var parsed = parseCookie(${JSON.stringify(header)});
    checksum += parsed.a === "1" && parsed.h === "8" ? 1 : 0;
  }
  return checksum;
}`,
          [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 1 }],
        ),
        nodeOperation: () => {
          const parsed = nativeModule.parseCookie(header);
          return parsed.a === "1" && parsed.h === "8" ? 1 : 0;
        },
      }),
    "standalone-dynamic": () =>
      measurePreparedLane({
        inputMode: "runtime-dynamic",
        sampleOp: "parseCookie(8-pair runtime-generated header); verify a/h",
        program: packageDriverProgram(
          "cookie.js",
          source,
          `import { parseCookie } from "./cookie.js";

export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations, runtimeSeed) {
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    var first = "" + (runtimeSeed + index);
    var header = "a=" + first + "; b=2; c=3; d=4; e=5; f=6; g=7; h=8";
    var parsed = parseCookie(header);
    checksum += parsed.a === first && parsed.h === "8" ? 1 : 0;
  }
  return checksum;
}`,
          [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 2 }],
        ),
        runtimeArgument: 3751,
        nodeOperation: (runtimeSeed, index) => {
          const first = String(runtimeSeed + index);
          const parsed = nativeModule.parseCookie(`a=${first}; b=2; c=3; d=4; e=5; f=6; g=7; h=8`);
          return parsed.a === first && parsed.h === "8" ? 1 : 0;
        },
      }),
  };
  return selectedPerfRecord(sampleOp, (lane) => lanes[lane]());
}

// ---------------------------------------------------------------------------
// Generic npm-package lanes: the generated driver is placed next to the
// extracted package so its real dependency graph is resolved, and each lane
// gets its own driver so a static lane cannot be contaminated by the dynamic
// export.
// ---------------------------------------------------------------------------
function packagePerfFailure(spec, diagnostic) {
  const lanes = {};
  for (const { lane, key, inputMode } of STANDALONE_PERF_LANES) {
    lanes[key] = SELECTED_PERF_LANES[lane]
      ? failedLane(inputMode, "compile-error", diagnostic)
      : skippedPerfLane("standalone", inputMode);
  }
  return packagePerfRecord(spec.sampleOp, lanes);
}

function packageSpecifierFor(setup) {
  const entry = relative(setup.root, setup.entryModulePath).split("\\").join("/");
  return `./${entry.replace(/^\.\//, "")}`;
}

const NPM_COMPAT_REPORT_SCRIPT = join(ROOT, "scripts", "generate-npm-compat-report.mjs");

/**
 * (#6661, #6660, #6851) Measure one package's lane (`standalone-static` or
 * `standalone-dynamic`) in a child process with a wall-clock budget. Used when
 * the package-entry gate failed: the in-process lane has no budget and shares
 * the generator's heap, and a graph that exhausted the harness (TypeScript,
 * webpack, jsdom, ...) would otherwise stall — or, out of memory, kill — the
 * whole refresh. Returns the child's lane record verbatim, or a failed lane
 * naming the budget overrun / heap exhaustion / child failure.
 */
function perfLaneInChild(name, lane, budgetMs) {
  const { key, inputMode } = STANDALONE_PERF_LANES.find((entry) => entry.lane === lane);
  const partial = join(ROOT, ".tmp", "npm-compat-lane", `${name}-${lane}-${process.pid}.json`);
  const args = ["--import", "tsx", NPM_COMPAT_REPORT_SCRIPT, "--only", name, "--no-write", "--perf-only"];
  args.push("--lane", lane, "--partial-output", partial, "--lane-budget-ms", String(budgetMs));
  if (preserveDebugNames) args.push("--preserve-debug-names");
  const started = performance.now();
  const child = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: budgetMs,
    killSignal: "SIGKILL",
  });
  const extra = { compileDurationMs: performance.now() - started };
  const marker = takeLanePhase(partial);
  if (child.error?.code === "ETIMEDOUT") {
    rmSync(partial, { force: true });
    const overrun = laneBudgetOverrun(lane, budgetMs, marker);
    return failedLane(inputMode, "compile-error", overrun.diagnostic, { ...extra, phase: overrun.phase });
  }
  try {
    const record = JSON.parse(readFileSync(partial, "utf-8")).packages?.find((entry) => entry.name === name)?.perf
      ?.lanes?.[key];
    if (record) return record;
  } catch {
    // Fall through to the child's own failure text.
  } finally {
    rmSync(partial, { force: true });
  }
  const diagnostic = childLaneFailureDiagnostic(lane, {
    status: child.status,
    signal: child.signal,
    output: `${child.stderr ?? ""}${child.stdout ?? ""}`,
  });
  return failedLane(inputMode, "compile-error", diagnostic, extra);
}

async function perfNpmCompatPackage(name, { setupFactory, report } = {}) {
  const spec = getNpmCompatPerfSpec(name);

  let setup;
  try {
    setup = setupFactory();
  } catch (error) {
    return packagePerfFailure(spec, errorText(error));
  }
  // (#6660) Without the native module there is no checksum oracle. Each lane still runs its own compile so the
  // record shows ITS compile status, and only the unmeasurable checksum is attributed to the missing oracle.
  let nativeModule;
  let oracleFailure;
  try {
    nativeModule = await import(pathToFileURL(setup.entryModulePath).href);
  } catch (error) {
    oracleFailure = `native package import failed: ${errorText(error)}`;
  }

  const measureLane = async (lane) => {
    const { inputMode } = STANDALONE_PERF_LANES.find((entry) => entry.lane === lane);
    const dynamic = inputMode === "runtime-dynamic";
    let program;
    try {
      program = resolvedDriverProgram(setup, lane, buildNpmCompatPerfDriver(spec, packageSpecifierFor(setup), lane));
    } catch (error) {
      return failedLane(inputMode, "compile-error", errorText(error), { phase: "resolve" });
    }
    return measurePreparedLane({
      inputMode,
      sampleOp: spec.sampleOp,
      program,
      ...(dynamic ? { runtimeArgument: GENERIC_PERF_RUNTIME_SEED } : {}),
      ...(oracleFailure ? { oracleFailure } : {}),
      nodeOperation: dynamic
        ? (seed, index) => spec.nativeOperation(nativeModule, spec.dynamicInput(spec.staticInput, seed, index))
        : () => spec.nativeOperation(nativeModule, spec.staticInput),
    });
  };

  // (#6661, #6660) When the package-entry gate blocked, each selected lane is measured in a bounded child process
  // (the same `--perf-only --lane <lane>` run a developer would use), so its own error — or its own budget overrun —
  // is what the report shows.
  const hostBlocked = Boolean(report && (report.compile?.success === false || report.validation?.validates === false));
  const lanes = await resolveStandalonePerfLanes({
    hostBlocked,
    selected: SELECTED_PERF_LANES,
    inProcess: measureLane,
    inChild: (lane) => perfLaneInChild(name, lane, report.compile?.timeoutMs ?? 120_000),
  });
  return packagePerfRecord(spec.sampleOp, lanes);
}

// ---------------------------------------------------------------------------
// Assemble
// ---------------------------------------------------------------------------
function knownBugsFor(name) {
  const map = {
    acorn: [
      {
        issue: 3780,
        summary:
          "runtime-dynamic Acorn remains slower than native Node; only the separately reported compile-time-static lane folds to IR",
      },
      {
        issue: 3782,
        summary: "linked Acorn initialization is lowered, but the cross-module parser driver is not yet runnable",
      },
    ],
    marked: [{ issue: 3715, summary: "TS 'evolving array type' inference unimplemented — blocks compile entirely" }],
    clsx: [{ issue: 3749, summary: "for...in over an array of heterogeneously-shaped object literals derefs null" }],
    cookie: [
      {
        issue: 3750,
        summary: "a property assigned dynamically inside a loop/switch onto an object is silently dropped",
      },
    ],
    eslint: [
      {
        issue: 3672,
        summary:
          "the real multi-file Linter graph is still beyond the bounded mainline compile/runtime integration frontier",
      },
    ],
  };
  return map[name] ?? [];
}

// Upstream adapters deliberately keep tests that require browser, DOM, Jest,
// or other host facilities out of the compiler score. Preserve the original
// `harnessIncompatible` field for compatibility, but expose the user-facing
// meaning explicitly so the card can distinguish unavailable infrastructure
// from compiler-quarantined or invalid-module tests. A native-oracle failure is
// not automatically unavailable infrastructure: those tests did run, but
// their expected renderer/oracle behavior could not be reproduced.
function countUnavailableInfrastructure(report) {
  const explicit = report?.extraction?.unavailableInfra;
  if (Number.isFinite(explicit)) return Math.max(0, explicit);
  const counts = report?.extraction?.rejectionCounts;
  if (!counts || typeof counts !== "object") return 0;
  return Object.entries(counts).reduce(
    (total, [reason, count]) => (reason.startsWith("needs-") ? total + (Number.isFinite(count) ? count : 0) : total),
    0,
  );
}

function annotateUnavailableInfra(tests) {
  if (!tests || typeof tests !== "object") return tests;
  const unavailableInfra = Number.isFinite(tests.unavailableInfra) ? tests.unavailableInfra : 0;
  return { ...tests, unavailableInfra };
}

function githubRawSource(source, filePath) {
  if (!source?.repo || !source?.ref || !filePath) return null;
  const match = source.repo.match(/github\.com\/([^/]+)\/([^/#]+?)(?:\.git)?$/);
  if (!match) return null;
  const normalizedFilePath = filePath.replace(/\\/g, "/");
  const path = [source.root && !normalizedFilePath.startsWith(`${source.root}/`) ? source.root : "", normalizedFilePath]
    .filter(Boolean)
    .join("/")
    .split("/")
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join("/");
  return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${encodeURIComponent(source.ref)}/${path}`;
}

function suiteSourceFromReport(report, options = {}) {
  const suite = report?.upstreamSuite ?? report?.testSuite ?? null;
  if (!suite?.repo || !suite?.tag) return null;
  return {
    repo: suite.repo,
    ref: suite.commit ?? suite.tag,
    root: options.sourceRoot ?? suite.testDirectory ?? "",
  };
}

function suiteFilePaths(report, options = {}) {
  const suite = report?.upstreamSuite ?? report?.testSuite ?? null;
  const candidates = [
    suite?.testFilePaths,
    suite?.testFiles,
    suite?.selectedFiles,
    report?.compile?.details?.map((entry) => entry.file),
    report?.compile?.files?.map((entry) => entry.file),
    [...new Set((report?.results?.tests ?? []).map((entry) => entry.file))],
  ];
  const paths = candidates.find((value) => Array.isArray(value) && value.length > 0) ?? [];
  const root = options.sourceRoot ?? suite?.testDirectory ?? "";
  return [...new Set(paths.filter((value) => typeof value === "string").map((value) => value.replace(/\\/g, "/")))]
    .map((value) => (root && !value.startsWith(`${root}/`) ? `${root}/${value}` : value))
    .sort();
}

function fileMatches(resultFile, sourceFile) {
  const resultPath = String(resultFile ?? "").replace(/\\/g, "/");
  const sourcePath = String(sourceFile ?? "").replace(/\\/g, "/");
  return resultPath === sourcePath || resultPath.endsWith(`/${sourcePath}`) || sourcePath.endsWith(`/${resultPath}`);
}

function firstResultError(results, compile) {
  for (const result of results.filter((entry) => entry.status !== "harness-incompatible")) {
    const error =
      result.wasmError ??
      result.compiledError ??
      result.compiledMessage ??
      result.runtimeError ??
      result.nativeError ??
      result.nativeMessage ??
      result.skippedReason ??
      result.error;
    if (error) return String(error);
  }
  const compileError =
    compile?.errors?.[0]?.message ??
    compile?.validationError ??
    compile?.runtimeError ??
    compile?.nativeError ??
    compile?.error ??
    compile?.threw;
  return compileError ? String(compileError) : null;
}

function buildSuiteFile(report, sourceFile, source, { singleFile = false } = {}) {
  const tests = (report?.results?.tests ?? []).filter((entry) => fileMatches(entry.file, sourceFile));
  const compile = [...(report?.compile?.details ?? []), ...(report?.compile?.files ?? [])].find((entry) =>
    fileMatches(entry.file, sourceFile),
  );
  const scored = tests.filter((entry) => entry.status !== "harness-incompatible").length;
  const passed = tests.filter((entry) => entry.status === "passed" || entry.status === "pass").length;
  const failed = tests.filter((entry) =>
    [
      "failed",
      "fail",
      "runtime-failed",
      "runtime-shape-failed",
      "trapped",
      "compiled-threw",
      "compiled-parse-threw",
      "compile-failed",
      "divergent",
    ].includes(entry.status),
  ).length;
  const compileFailed = tests.some((entry) => entry.status === "compile-failed");
  const aggregatePassed = Number(report?.results?.passed ?? 0);
  const aggregateTotal = Number(report?.results?.scored ?? report?.results?.total ?? 0);
  const aggregateFailed = Math.max(0, aggregateTotal - aggregatePassed);
  const hasAggregate = singleFile && tests.length === 0 && (aggregateTotal > 0 || aggregateFailed > 0);
  const filePassed = hasAggregate ? aggregatePassed : passed;
  const fileTotal = hasAggregate ? aggregateTotal : scored;
  const fileFailed = hasAggregate ? aggregateFailed : failed;
  const status =
    compile?.success === false || compileFailed
      ? "compile_error"
      : fileFailed > 0
        ? "fail"
        : filePassed > 0
          ? "pass"
          : "skip";
  const error = firstResultError(tests, compile) ?? (hasAggregate ? report?.results?.runtimeError : null);
  const sourceUrl = githubRawSource(source, sourceFile);
  return {
    path: sourceFile,
    status,
    ...(tests.length > 0 || hasAggregate || compile?.success === false
      ? { passed: filePassed, total: fileTotal || (compile?.success === false ? 1 : 0) }
      : {}),
    ...(error ? { error } : {}),
    ...(tests.length > 0 ? { tests: tests.map((entry) => ({ name: entry.name, status: entry.status })) } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
  };
}

function buildNpmSuitePlayground(report, options = {}) {
  const source = suiteSourceFromReport(report, options);
  const sourceFiles = suiteFilePaths(report, options);
  if (!source || sourceFiles.length === 0) return null;
  const files = sourceFiles.map((sourceFile) =>
    buildSuiteFile(report, sourceFile, source, { singleFile: sourceFiles.length === 1 }),
  );
  const hasPerTestResults = files.some((file) => file.tests?.length || file.total != null);
  const summary = hasPerTestResults
    ? summarizePlaygroundFiles(files)
    : {
        pass: Number(report?.results?.passed ?? 0),
        fail: Math.max(
          0,
          Number(report?.results?.scored ?? report?.results?.total ?? 0) - Number(report?.results?.passed ?? 0),
        ),
        compile_error: report?.compile?.success === false ? files.length : 0,
        skip: 0,
        total: Number(report?.results?.scored ?? report?.results?.total ?? 0),
      };
  return {
    kind: options.kind ?? "upstream-suite",
    label: options.label ?? "original upstream unit tests",
    source: { repo: source.repo, ref: source.ref },
    files,
    summary,
    ...(options.note ? { note: options.note } : {}),
  };
}

function buildDifferentialPlayground(report, options = {}) {
  const recordedEntries = Array.isArray(report?.diff?.fixtures)
    ? report.diff.fixtures
    : Array.isArray(report?.diff?.ops)
      ? report.diff.ops
      : [];
  const entries = recordedEntries.length > 0 ? recordedEntries : (options.fallbackEntries ?? []);
  const compileBlocked = report?.compile?.success === false || report?.validation?.validates === false;
  const files = entries.map((entry) => {
    const rawStatus = entry.status ?? "skipped";
    const status = ["equal", "pass", "passed"].includes(rawStatus)
      ? "pass"
      : ["skipped", "skip"].includes(rawStatus)
        ? compileBlocked
          ? "compile_error"
          : "skip"
        : "fail";
    const error =
      entry.compiledError ??
      entry.wasmError ??
      entry.skippedReason ??
      entry.nativeError ??
      (status === "skip" ? report?.diff?.skippedReason : null) ??
      null;
    const path = entry.fixture ?? entry.op ?? entry.name ?? options.sourcePath ?? "test.js";
    const sourcePath =
      entry.fixture && options.sourcePath ? `${options.sourcePath}/${entry.fixture}` : options.sourcePath;
    return {
      path,
      status,
      passed: status === "pass" ? 1 : 0,
      total: 1,
      ...(error ? { error: String(error) } : {}),
      ...(sourcePath ? { sourceUrl: `https://raw.githubusercontent.com/loopdive/js2/main/${sourcePath}` } : {}),
    };
  });
  const summary = summarizePlaygroundFiles(files);
  return {
    kind: "differential",
    label: options.label ?? "differential tests",
    files,
    summary,
    ...(options.note ? { note: options.note } : {}),
  };
}

async function buildPackageEntry({
  name,
  version,
  issue,
  entryFile,
  shape,
  report,
  tests,
  perf,
  entryIsBarrel,
  playground,
}) {
  return {
    name,
    version,
    issue,
    entryFile,
    shape,
    compile: report.compile,
    validation: report.validation,
    capabilities: report.capabilities ?? null,
    // True when the published entry module is a re-export barrel with no
    // implementation of its own, so `compile`/`validation` above describe the
    // barrel rather than the package's code. Consumers must not present that
    // as evidence the package compiles (#3977).
    ...(entryIsBarrel ? { entryIsBarrel: true } : {}),
    tests: annotateUnavailableInfra(tests),
    playground: playground ?? {
      kind: "unavailable",
      label: "package tests",
      files: [],
      summary: { pass: 0, fail: 0, compile_error: 0, skip: 0, total: 0 },
      note: tests?.reason ?? "No committed unit-test adapter is available for this package.",
    },
    // (#4127) The correctness axis, kept separate from compile/validation so a
    // package that compiles to a valid module but computes the WRONG ANSWER
    // cannot read as green. `unverified` means nothing is known — it is never
    // a synonym for "fine".
    // (#4420) "compiles" must mean the ENGINE accepted the module, not that
    // `compile()` returned `success: true` — codegen can finish and still emit
    // bytes `WebAssembly.compile` rejects, which would let a package read as
    // compiling when nothing it produced can run. Every harness feeding this
    // report already records `validation.validates` from the engine; consult it.
    // `!== false` on both axes keeps "unknown" out of the failure bucket.
    correctness: correctnessVerdict(tests, {
      compiles: report?.compile?.success !== false && report?.validation?.validates !== false,
    }),
    perf,
    knownBugs: knownBugsFor(name),
  };
}

// Every row records WHEN ITS OWN measurement finished, not when the run
// ended. Packages are measured in independent CI rows now (one per package,
// see npm-compat-refresh.yml), so a single run-level timestamp would describe
// a moment that applies to no package in particular — and on the dashboard it
// read as "everything here was measured at 15:27" while react-dom's numbers
// were three days old. `measuredAt` is the per-package truth the page renders;
// the summary's `generatedAt` stays what it always was (when this artifact was
// assembled) and is still what the promotion freshness compare comes down to.
class MeasuredPackageList extends Array {
  push(...rows) {
    const measuredAt = new Date().toISOString();
    return super.push(...rows.map((row) => (row?.measuredAt ? row : { ...row, measuredAt })));
  }
}

const packages = new MeasuredPackageList();

if (perfOnly) {
  const name = [...selectedPackages][0];
  const catalogEntry = NPM_COMPAT_CATALOG.find((entry) => entry.name === name);
  let setupFactory;
  let perf;
  let setup;
  let entryFile;
  let version;
  let shape;
  let issue = catalogEntry?.issue ?? null;

  if (name === "acorn") {
    setupFactory = setupAcorn;
    setup = setupFactory();
    perf = await perfAcorn();
    issue = 1710;
    shape = "esm-direct";
  } else if (name === "clsx") {
    setupFactory = setupClsx;
    setup = setupFactory();
    perf = await perfClsx();
    issue = 3748;
    shape = "esm-driver-epilogue";
  } else if (name === "cookie") {
    setupFactory = setupCookie;
    setup = setupFactory();
    perf = await perfCookie();
    issue = 3751;
    shape = "esm-direct";
  } else if (name === "lit") {
    const litEntry = catalogEntry;
    perf = await perfNpmCompatPackage("lit", { setupFactory: () => setupNpmCompatCatalogPackage("lit") });
    version = litEntry.version;
    entryFile = litEntry.entryModule.replace(/^package\//, "");
    shape = litEntry.shape;
    issue = 3977;
  } else {
    if (name === "marked") setupFactory = setupMarked;
    else if (name === "eslint") setupFactory = setupEslint;
    else if (name === "prettier") setupFactory = setupPrettier;
    else if (name === "react") setupFactory = setupReact;
    else setupFactory = () => setupNpmCompatCatalogPackage(name);
    perf = await perfNpmCompatPackage(name, {
      setupFactory,
    });
    setup = setupFactory();
    version = setup.version;
    entryFile = relative(setup.root, setup.entryModulePath).replace(/\\/g, "/");
    shape = catalogEntry?.shape ?? "esm-project";
  }

  if (setup) {
    version ??= setup.version;
    entryFile ??= relative(setup.root, setup.entryModulePath).replace(/\\/g, "/");
  }
  version ??= catalogEntry?.version ?? "unknown";
  entryFile ??= catalogEntry?.entryModule?.replace(/^package\//, "") ?? "unknown";
  packages.push({ name, version, issue, entryFile, shape, perf, knownBugs: knownBugsFor(name) });
}

if (!perfOnly && selectedPackages.has("acorn")) {
  if (perfOnly) {
    console.log("[npm-compat] acorn — perf only (correctness and official suite skipped)...");
    const { version, pin } = setupAcorn();
    packages.push({
      name: "acorn",
      version,
      issue: 1710,
      entryFile: pin.entryModule.replace(/^package\//, ""),
      shape: "esm-direct",
      perf: await perfAcorn(),
      knownBugs: knownBugsFor("acorn"),
    });
  } else {
    console.log("[npm-compat] acorn — compile/validate/diff + official test suite (this takes ~1 min)...");
    const acornReport = await runAcorn({ quiet: true });
    const acornSuite = await runConfiguredUpstreamSuite("acorn", { quiet: true });
    const acornPerf = await perfAcorn();
    packages.push(
      await buildPackageEntry({
        name: "acorn",
        version: acornReport.acorn.version,
        issue: 1710,
        entryFile: acornReport.acorn.entryModule.replace(/^package\//, ""),
        shape: "esm-direct",
        report: acornReport,
        tests: {
          kind: "official-suite",
          passed: acornSuite.results?.passed ?? null,
          total: acornSuite.results?.total ?? null,
          passRatePct: acornSuite.summary?.passRatePct ?? null,
          sourceIssue: 3729,
        },
        playground: buildNpmSuitePlayground(acornSuite, {
          sourceRoot: "test",
          label: "Acorn official unit tests",
        }),
        perf: acornPerf,
      }),
    );
  }
}

if (!perfOnly && selectedPackages.has("marked")) {
  console.log("[npm-compat] marked — package entry + selected original upstream unit tests...");
  const markedReport = await runMarked({ quiet: true });
  const markedSuite = await runConfiguredUpstreamSuite("marked", { quiet: true });
  packages.push(
    await buildPackageEntry({
      name: "marked",
      version: markedReport.marked.version,
      issue: 3716,
      entryFile: markedReport.marked.entryModule.replace(/^package\//, ""),
      shape: "esm-direct",
      report: markedReport,
      tests: {
        kind: "upstream-suite",
        status: markedSuite.compile?.validated === markedSuite.compile?.modules ? "measured" : "blocked",
        reason:
          markedSuite.compile?.validated === markedSuite.compile?.modules
            ? null
            : "Marked's implementation emitted invalid Wasm; no admitted upstream callback executed in Wasm",
        passed: markedSuite.results?.passed ?? null,
        total: markedSuite.results?.scored ?? null,
        passRatePct:
          markedSuite.results?.scored > 0
            ? Number(((markedSuite.results.passed / markedSuite.results.scored) * 100).toFixed(1))
            : null,
        admitted: markedSuite.extraction?.testsRegistered ?? null,
        executed: markedSuite.results?.scored ?? null,
        upstreamTestsSeen: markedSuite.upstreamSuite?.registrationSites ?? null,
        harnessIncompatible: markedSuite.extraction?.nativeFailed ?? null,
        implementationInvalidTests:
          markedSuite.compile?.validated === markedSuite.compile?.modules ? 0 : (markedSuite.results?.scored ?? null),
        implementationError: markedSuite.compile?.details?.find((detail) => !detail.validates)?.validationError ?? null,
        sourceIssue: 3995,
        upstreamPin: {
          repo: markedSuite.upstreamSuite?.repo ?? null,
          tag: markedSuite.upstreamSuite?.tag ?? null,
          commit: markedSuite.upstreamSuite?.commit ?? null,
        },
      },
      playground: buildDifferentialPlayground(markedReport, {
        sourcePath: "tests/dogfood/fixtures/marked-inputs",
        label: "marked fixture tests",
        fallbackEntries: readdirSync(join(ROOT, "tests/dogfood/fixtures/marked-inputs"))
          .filter((file) => file.endsWith(".md"))
          .sort()
          .map((fixture) => ({ fixture })),
      }),
      perf: await perfNpmCompatPackage("marked", {
        setupFactory: setupMarked,
        report: markedReport,
      }),
    }),
  );
}

if (!perfOnly && selectedPackages.has("clsx")) {
  if (perfOnly) {
    console.log("[npm-compat] clsx — perf only (correctness harness skipped)...");
    const { version, pin } = setupClsx();
    packages.push({
      name: "clsx",
      version,
      issue: 3748,
      entryFile: pin.entryModule.replace(/^package\//, ""),
      shape: "esm-driver-epilogue",
      perf: await perfClsx(),
      knownBugs: knownBugsFor("clsx"),
    });
  } else {
    console.log("[npm-compat] clsx — compile/validate/diff + complete original upstream unit suite + perf...");
    const clsxReport = await runClsx({ quiet: true });
    const clsxSuite = await runConfiguredUpstreamSuite("clsx", { quiet: true });
    const clsxPerf = await perfClsx();
    packages.push(
      await buildPackageEntry({
        name: "clsx",
        version: clsxReport.clsx.version,
        issue: 3748,
        entryFile: clsxReport.clsx.entryModule.replace(/^package\//, ""),
        shape: "esm-driver-epilogue",
        report: clsxReport,
        tests: {
          kind: "upstream-suite",
          passed: clsxSuite.results?.passed ?? null,
          total: clsxSuite.results?.scored ?? null,
          passRatePct:
            clsxSuite.results?.scored > 0
              ? Number(((clsxSuite.results.passed / clsxSuite.results.scored) * 100).toFixed(1))
              : null,
          admitted: clsxSuite.extraction?.testsRegistered ?? null,
          executed: clsxSuite.results?.scored ?? null,
          upstreamTestsSeen: clsxSuite.upstreamSuite?.registrationSites ?? null,
          harnessIncompatible: clsxSuite.extraction?.nativeFailed ?? null,
          sourceIssue: 3995,
          upstreamPin: {
            repo: clsxSuite.upstreamSuite?.repo ?? null,
            tag: clsxSuite.upstreamSuite?.tag ?? null,
            commit: clsxSuite.upstreamSuite?.commit ?? null,
          },
          packageApiWorkload: {
            kind: "differential-ops",
            passed: clsxReport.summary.opDiff?.equal ?? null,
            total: clsxReport.summary.opDiff?.total ?? null,
          },
        },
        playground: buildDifferentialPlayground(clsxReport, {
          sourcePath: "tests/dogfood/clsx-ops.mjs",
          label: "clsx differential operations",
          fallbackEntries: CLSX_OPS.map((op) => ({ op: op.name })),
        }),
        perf: clsxPerf,
      }),
    );
  }
}

if (!perfOnly && selectedPackages.has("cookie")) {
  if (perfOnly) {
    console.log("[npm-compat] cookie — perf only (correctness harness skipped)...");
    const { version, pin } = setupCookie();
    packages.push({
      name: "cookie",
      version,
      issue: 3751,
      entryFile: pin.entryModule.replace(/^package\//, ""),
      shape: "esm-direct",
      perf: await perfCookie(),
      knownBugs: knownBugsFor("cookie"),
    });
  } else {
    console.log("[npm-compat] cookie — compile/validate/diff + complete original upstream unit suite + perf...");
    const cookieReport = await runCookie({ quiet: true });
    const cookieSuite = await runConfiguredUpstreamSuite("cookie", { quiet: true });
    const cookiePerf = await perfCookie();
    packages.push(
      await buildPackageEntry({
        name: "cookie",
        version: cookieReport.cookie.version,
        issue: 3751,
        entryFile: cookieReport.cookie.entryModule.replace(/^package\//, ""),
        shape: "esm-direct",
        report: cookieReport,
        tests: {
          kind: "upstream-suite",
          passed: cookieSuite.results?.passed ?? null,
          total: cookieSuite.results?.scored ?? null,
          passRatePct:
            cookieSuite.results?.scored > 0
              ? Number(((cookieSuite.results.passed / cookieSuite.results.scored) * 100).toFixed(1))
              : null,
          admitted: cookieSuite.extraction?.testsRegistered ?? null,
          executed: cookieSuite.results?.scored ?? null,
          upstreamTestsSeen: cookieSuite.extraction?.testsRegistered ?? null,
          harnessIncompatible: cookieSuite.extraction?.nativeFailed ?? null,
          sourceIssue: 3995,
          upstreamPin: {
            repo: cookieSuite.upstreamSuite?.repo ?? null,
            tag: cookieSuite.upstreamSuite?.tag ?? null,
            commit: cookieSuite.upstreamSuite?.commit ?? null,
          },
          packageApiWorkload: {
            kind: "differential-ops",
            passed: cookieReport.summary.opDiff?.equal ?? null,
            total: cookieReport.summary.opDiff?.total ?? null,
          },
        },
        playground: buildDifferentialPlayground(cookieReport, {
          sourcePath: "tests/dogfood/cookie-ops.mjs",
          label: "cookie differential operations",
          fallbackEntries: COOKIE_OPS.map((op) => ({ op: op.name })),
        }),
        perf: cookiePerf,
      }),
    );
  }
}

if (!perfOnly && selectedPackages.has("eslint")) {
  console.log("[npm-compat] eslint — bounded package entry + selected original upstream unit...");
  const eslintReport = await runEslint({ quiet: true });
  const eslintSuite = await runConfiguredUpstreamSuite("eslint", { quiet: true });
  // Do not spend a second bounded compile on a package-entry failure. Once
  // lib/api.js is a valid module, the workload harness compiles a generated
  // driver that calls the real Linter.verify API and compares its primitive
  // diagnostic count with native Node. Until then, retain an explicit blocked
  // workload row so the correctness axis cannot read as an implicit pass.
  const eslintWorkload =
    eslintReport.compile.success && eslintReport.validation.validates ? await runEslintWorkload({ quiet: true }) : null;
  const eslintTests = {
    kind: "upstream-unit",
    passed: eslintSuite.results?.passed ?? null,
    total: eslintSuite.results?.scored ?? null,
    passRatePct:
      eslintSuite.results?.scored > 0
        ? Number(((eslintSuite.results.passed / eslintSuite.results.scored) * 100).toFixed(1))
        : null,
    admitted: eslintSuite.extraction?.admitted ?? null,
    upstreamTestsSeen: eslintSuite.extraction?.upstreamTestsSeen ?? null,
    harnessIncompatible: 0,
    scope: eslintSuite.upstreamSuite?.scope ?? null,
    sourceFiles: eslintSuite.upstreamSuite?.testFiles ?? [],
    sourceIssue: 4293,
    packageApiWorkload: eslintWorkload?.tests ?? {
      status: "blocked",
      reason: eslintReport.compile.success
        ? "package-entry validation did not produce a runnable Linter workload"
        : "package-entry compile blocked before the Linter workload could run",
    },
  };
  packages.push(
    await buildPackageEntry({
      name: "eslint",
      version: eslintReport.eslint.version,
      issue: 1400,
      entryFile: eslintReport.eslint.entryModule.replace(/^package\//, ""),
      shape: "cjs-project",
      report: eslintReport,
      tests: eslintTests,
      playground: buildNpmSuitePlayground(eslintSuite, {
        label: "ESLint upstream unit tests",
      }),
      perf: await perfNpmCompatPackage("eslint", {
        setupFactory: setupEslint,
        report: eslintReport,
      }),
    }),
  );
}

if (!perfOnly && selectedPackages.has("prettier")) {
  console.log("[npm-compat] prettier — package entry + selected original upstream unit tests...");
  const prettierReport = await runPrettier({ quiet: true });
  const prettierSuite = await runConfiguredUpstreamSuite("prettier", { quiet: true });
  packages.push(
    await buildPackageEntry({
      name: "prettier",
      version: prettierReport.prettier.version,
      issue: null,
      entryFile: prettierReport.prettier.entryModule.replace(/^package\//, ""),
      shape: "esm-project",
      report: prettierReport,
      tests: {
        kind: "upstream-suite",
        passed: prettierSuite.results?.passed ?? null,
        total: prettierSuite.results?.scored ?? null,
        passRatePct:
          prettierSuite.results?.scored > 0
            ? Number(((prettierSuite.results.passed / prettierSuite.results.scored) * 100).toFixed(1))
            : null,
        admitted: prettierSuite.extraction?.testsRegistered ?? null,
        executed: prettierSuite.results?.scored ?? null,
        upstreamTestsSeen: prettierSuite.upstreamSuite?.registrationSites ?? null,
        harnessIncompatible: prettierSuite.extraction?.nativeFailed ?? null,
        sourceIssue: 3995,
        upstreamPin: {
          repo: prettierSuite.upstreamSuite?.repo ?? null,
          tag: prettierSuite.upstreamSuite?.tag ?? null,
          commit: prettierSuite.upstreamSuite?.commit ?? null,
        },
      },
      perf: await perfNpmCompatPackage("prettier", {
        setupFactory: setupPrettier,
        report: prettierReport,
      }),
    }),
  );
}

if (!perfOnly && selectedPackages.has("react")) {
  console.log("[npm-compat] react — package entry + React's own upstream unit tests...");
  const reactReport = await runReact({ quiet: true });
  const reactSuite = await runConfiguredUpstreamSuite("react", { quiet: true });
  packages.push(
    await buildPackageEntry({
      name: "react",
      version: reactReport.react.version,
      issue: 3958,
      entryFile: reactReport.react.entryModule.replace(/^package\//, ""),
      shape: "cjs-project",
      report: reactReport,
      // (#3958) These are React's REAL upstream tests now, not the five
      // hand-transcribed vectors this card used to report. The denominator is
      // `scored`, NOT the admitted count: a test the harness cannot reproduce
      // natively says nothing about the compiler and is excluded from the
      // score. `admitted` / `upstreamTestsSeen` ride along so the card can say
      // out loud that this is a slice of React's suite — 20% of it — rather
      // than letting "39/53" read as the whole thing.
      tests: {
        kind: "upstream-suite",
        passed: reactSuite.results?.passed ?? null,
        total: reactSuite.results?.scored ?? null,
        passRatePct: reactSuite.summary?.passRatePct ?? null,
        admitted: reactSuite.extraction?.admitted ?? null,
        executed: reactSuite.results?.executed ?? null,
        upstreamTestsSeen: reactSuite.extraction?.upstreamTestsSeen ?? null,
        harnessIncompatible: reactSuite.results?.harnessIncompatible ?? null,
        unavailableInfra: countUnavailableInfrastructure(reactSuite),
        quarantined: reactSuite.compile?.quarantined?.length ?? null,
        sourceIssue: 3958,
      },
      playground: buildNpmSuitePlayground(reactSuite, {
        label: "React upstream unit tests",
      }),
      perf: await perfNpmCompatPackage("react", {
        setupFactory: setupReact,
        report: reactReport,
      }),
    }),
  );
}

if (!perfOnly && selectedPackages.has("lit")) {
  const litEntry = NPM_COMPAT_CATALOG.find((entry) => entry.name === "lit");
  if (perfOnly) {
    console.log("[npm-compat] lit — perf only (correctness and upstream suite skipped)...");
    packages.push({
      name: "lit",
      version: litEntry.version,
      issue: 3977,
      entryFile: litEntry.entryModule.replace(/^package\//, ""),
      shape: litEntry.shape,
      perf: await perfNpmCompatPackage("lit", { setupFactory: () => setupNpmCompatCatalogPackage("lit") }),
      knownBugs: knownBugsFor("lit"),
    });
  } else {
    console.log("[npm-compat] lit — package entry + lit's own upstream unit tests...");
    const litReport = await runNpmCompatCatalogHarness("lit", { quiet: true });
    const litSuite = await runConfiguredUpstreamSuite("lit", { quiet: true });
    packages.push(
      await buildPackageEntry({
        name: "lit",
        version: litEntry.version,
        issue: 3977,
        entryFile: litEntry.entryModule.replace(/^package\//, ""),
        shape: litEntry.shape,
        report: litReport,
        // (#3977) The compile/validate numbers on this card come from
        // `lit/index.js`, which is a FOUR-LINE BARREL — it re-exports
        // `lit-element` and `lit-html` and contains no implementation, so
        // "201 bytes, validates" was never a statement about lit. The test
        // numbers come from the three PUBLISHED packages that actually carry
        // lit's code, running lit's own upstream suite. `entryIsBarrel` exists
        // so the card can say that out loud rather than letting the two numbers
        // be read as being about the same thing.
        entryIsBarrel: true,
        tests: {
          kind: "upstream-suite",
          passed: litSuite.results?.passed ?? null,
          total: litSuite.results?.scored ?? null,
          passRatePct: litSuite.summary?.passRatePct ?? null,
          admitted: litSuite.extraction?.admitted ?? null,
          upstreamTestsSeen: litSuite.extraction?.upstreamTestsSeen ?? null,
          harnessIncompatible: litSuite.results?.harnessIncompatible ?? null,
          unavailableInfra: countUnavailableInfrastructure(litSuite),
          // The headline finding, and the reason the pass rate is low: most of
          // lit's corpus sits behind an implementation module the validator
          // rejects (#3978), so those tests never ran against Wasm at all.
          implementationInvalidTests: litSuite.summary?.implementationInvalidTests ?? null,
          sourceIssue: 3977,
        },
        playground: buildNpmSuitePlayground(litSuite, {
          label: "Lit upstream unit tests",
        }),
        perf: await perfNpmCompatPackage("lit", {
          setupFactory: () => setupNpmCompatCatalogPackage("lit"),
          report: litReport,
        }),
      }),
    );
  }
}

if (!perfOnly && selectedPackages.has("react-dom")) {
  console.log("[npm-compat] react-dom — package entry + react-dom's own upstream unit tests...");
  const reactDomEntry = NPM_COMPAT_CATALOG.find((entry) => entry.name === "react-dom");
  const reactDomReport = await runNpmCompatCatalogHarness("react-dom", { quiet: true });
  // (#4604) react-dom is the roster's largest suite by an order of magnitude
  // and has twice burned a whole CI run with `quiet: true` hiding all
  // progress — a 350-min timeout and a genuine hang produce the same
  // single-line log. NPM_COMPAT_SUITE_LOGS=1 (set by npm-compat-refresh.yml)
  // keeps its per-batch [dogfood] lines so the job log shows which lane and
  // batch the clock went to.
  const reactDomSuite = await runConfiguredUpstreamSuite("react-dom", {
    quiet: process.env.NPM_COMPAT_SUITE_LOGS !== "1",
  });
  const reactDomImplementationReport = {
    ...reactDomReport,
    // The package-entry probe only compiles the small environment selector.
    // The compatibility verdict must come from the real shared + client
    // production renderer that the upstream tests execute.
    compile: {
      ...reactDomReport.compile,
      success: reactDomSuite.compile?.success ?? false,
      durationMs: reactDomSuite.compile?.durationMs ?? reactDomReport.compile?.durationMs,
      binaryBytes: reactDomSuite.compile?.binaryBytes ?? 0,
      error: reactDomSuite.summary?.implementationError ?? null,
    },
    validation: reactDomSuite.validation,
  };
  packages.push(
    await buildPackageEntry({
      name: "react-dom",
      version: reactDomEntry.version,
      issue: 3982,
      // The card reports the real renderer result, so link the renderer rather
      // than the tiny environment-selecting package entry.
      entryFile: reactDomSuite.reactDom.modules[1].replace(/^package\//, ""),
      shape: reactDomEntry.shape,
      report: reactDomImplementationReport,
      // (#3982) The suite landed in PR #4079 but this card kept saying
      // "not-integrated" — the same failure mode as lit/#3977: a suite that
      // exists in tests/dogfood/ is invisible to the dashboard until THIS
      // generator runs it, because the refresh workflow regenerates from this
      // file alone. Denominator is `scored`, not the admitted count, matching
      // the react card: a test the harness cannot reproduce natively says
      // nothing about the compiler.
      tests: {
        kind: "upstream-suite",
        status: reactDomSuite.summary?.implementationInvalid ? "blocked" : "measured",
        reason: reactDomSuite.summary?.implementationInvalid
          ? "react-dom implementation did not produce a valid Wasm module; no upstream test executed in Wasm"
          : null,
        passed: reactDomSuite.results?.passed ?? null,
        total: reactDomSuite.results?.scored ?? null,
        passRatePct: reactDomSuite.summary?.passRatePct ?? null,
        admitted: reactDomSuite.extraction?.admitted ?? null,
        upstreamTestsSeen: reactDomSuite.extraction?.upstreamTestsSeen ?? null,
        harnessIncompatible: reactDomSuite.results?.harnessIncompatible ?? null,
        unavailableInfra: countUnavailableInfrastructure(reactDomSuite),
        // Why 0 can be scored while 1,942 are admitted: while #3982 is open the
        // implementation module itself may be rejected, and the suite's OWN
        // test file pins that this is REPORTED with the compiler's message,
        // never a silent zero. Carry that explanation onto the card (the lit
        // card does the same via implementationInvalidTests, #3977/#3978).
        implementationInvalidTests: reactDomSuite.summary?.implementationInvalidTests ?? null,
        implementationError: reactDomSuite.summary?.implementationError ?? null,
        // Server-renderer tests run in a separate published browser bundle.
        // Keep the lane visible in the committed artifact instead of folding
        // its failures into the client renderer's denominator.
        server: {
          passed: reactDomSuite.server?.results?.passed ?? null,
          total: reactDomSuite.server?.results?.scored ?? null,
          passRatePct: reactDomSuite.server?.summary?.passRatePct ?? null,
          admitted: reactDomSuite.server?.extraction?.admitted ?? null,
          selected: reactDomSuite.server?.extraction?.selected ?? null,
          upstreamTestsSeen: reactDomSuite.server?.extraction?.upstreamTestsSeen ?? null,
          harnessIncompatible: reactDomSuite.server?.results?.harnessIncompatible ?? null,
          implementationInvalidTests: reactDomSuite.server?.results?.implementationInvalidTests ?? null,
          compile: reactDomSuite.server?.compile
            ? {
                success: reactDomSuite.server.compile.success ?? false,
                durationMs: reactDomSuite.server.compile.durationMs ?? null,
                binaryBytes: reactDomSuite.server.compile.binaryBytes ?? null,
                invalidBatches: reactDomSuite.server.compile.invalidBatches ?? null,
              }
            : null,
          validation: reactDomSuite.server?.validation ?? null,
        },
        // Browser Fizz is a third, independently published renderer graph.
        // Keep its denominator separate from both the client and legacy SSR
        // lanes: a Fizz test never ran against the client module merely
        // because it came from the same upstream test directory.
        fizz: {
          passed: reactDomSuite.fizz?.results?.passed ?? null,
          total: reactDomSuite.fizz?.results?.scored ?? null,
          passRatePct: reactDomSuite.fizz?.summary?.passRatePct ?? null,
          admitted: reactDomSuite.fizz?.extraction?.admitted ?? null,
          selected: reactDomSuite.fizz?.extraction?.selected ?? null,
          upstreamTestsSeen: reactDomSuite.fizz?.extraction?.upstreamTestsSeen ?? null,
          harnessIncompatible: reactDomSuite.fizz?.results?.harnessIncompatible ?? null,
          implementationInvalidTests: reactDomSuite.fizz?.results?.implementationInvalidTests ?? null,
          compile: reactDomSuite.fizz?.compile
            ? {
                success: reactDomSuite.fizz.compile.success ?? false,
                durationMs: reactDomSuite.fizz.compile.durationMs ?? null,
                binaryBytes: reactDomSuite.fizz.compile.binaryBytes ?? null,
                invalidBatches: reactDomSuite.fizz.compile.invalidBatches ?? null,
              }
            : null,
          validation: reactDomSuite.fizz?.validation ?? null,
        },
        nodeFizz: {
          passed: reactDomSuite.nodeFizz?.results?.passed ?? null,
          total: reactDomSuite.nodeFizz?.results?.scored ?? null,
          passRatePct: reactDomSuite.nodeFizz?.summary?.passRatePct ?? null,
          admitted: reactDomSuite.nodeFizz?.extraction?.admitted ?? null,
          selected: reactDomSuite.nodeFizz?.extraction?.selected ?? null,
          upstreamTestsSeen: reactDomSuite.nodeFizz?.extraction?.upstreamTestsSeen ?? null,
          harnessIncompatible: reactDomSuite.nodeFizz?.results?.harnessIncompatible ?? null,
          implementationInvalidTests: reactDomSuite.nodeFizz?.results?.implementationInvalidTests ?? null,
          compile: reactDomSuite.nodeFizz?.compile
            ? {
                success: reactDomSuite.nodeFizz.compile.success ?? false,
                durationMs: reactDomSuite.nodeFizz.compile.durationMs ?? null,
                binaryBytes: reactDomSuite.nodeFizz.compile.binaryBytes ?? null,
                invalidBatches: reactDomSuite.nodeFizz.compile.invalidBatches ?? null,
              }
            : null,
          validation: reactDomSuite.nodeFizz?.validation ?? null,
        },
        edgeFizz: {
          passed: reactDomSuite.edgeFizz?.results?.passed ?? null,
          total: reactDomSuite.edgeFizz?.results?.scored ?? null,
          passRatePct: reactDomSuite.edgeFizz?.summary?.passRatePct ?? null,
          admitted: reactDomSuite.edgeFizz?.extraction?.admitted ?? null,
          selected: reactDomSuite.edgeFizz?.extraction?.selected ?? null,
          upstreamTestsSeen: reactDomSuite.edgeFizz?.extraction?.upstreamTestsSeen ?? null,
          harnessIncompatible: reactDomSuite.edgeFizz?.results?.harnessIncompatible ?? null,
          implementationInvalidTests: reactDomSuite.edgeFizz?.results?.implementationInvalidTests ?? null,
          compile: reactDomSuite.edgeFizz?.compile
            ? {
                success: reactDomSuite.edgeFizz.compile.success ?? false,
                durationMs: reactDomSuite.edgeFizz.compile.durationMs ?? null,
                binaryBytes: reactDomSuite.edgeFizz.compile.binaryBytes ?? null,
                invalidBatches: reactDomSuite.edgeFizz.compile.invalidBatches ?? null,
              }
            : null,
          validation: reactDomSuite.edgeFizz?.validation ?? null,
        },
        sourceIssue: 3982,
      },
      playground: buildNpmSuitePlayground(reactDomSuite, {
        label: "React DOM upstream unit tests",
      }),
      perf: await perfNpmCompatPackage("react-dom", {
        setupFactory: () => setupNpmCompatCatalogPackage("react-dom"),
        report: reactDomImplementationReport,
      }),
    }),
  );
}

for (const entry of NPM_COMPAT_CATALOG) {
  if (perfOnly) continue;
  if (!selectedPackages.has(entry.name)) continue;
  // Handled above with its own upstream suite rather than as a bare
  if (entry.name === "lit") continue;
  if (entry.name === "react") continue;
  if (entry.name === "react-dom") continue;
  console.log(`[npm-compat] ${entry.name} — bounded published package-entry compile/validate...`);
  const report = await runNpmCompatCatalogHarness(entry.name, { quiet: true });
  const workloadRunner = entry.name === "jsdom" ? runJsdomWorkload : entry.name === "redux" ? runReduxWorkload : null;
  const workload =
    workloadRunner && report.compile.success && report.validation.validates
      ? await workloadRunner({ quiet: true })
      : null;
  const hasApiWorkload = workloadRunner !== null;
  // (#6851) Name each phase, so a measure job that dies (OOM, runner kill)
  // leaves the phase it died in on the CI log instead of only the first line.
  console.log(`[npm-compat] ${entry.name} — upstream suite...`);
  const catalogUpstreamReport = await runConfiguredUpstreamSuite(entry.name, { quiet: true });
  console.log(`[npm-compat] ${entry.name} — perf lanes...`);
  const upstreamSuite = entry.upstreamSuite;
  const upstreamTests = upstreamSuite
    ? {
        kind: "upstream-suite",
        status: report.compile.success && report.validation.validates ? "not-integrated" : "compile-blocked",
        reason:
          report.compile.success && report.validation.validates
            ? `${upstreamSuite.totalTests} original upstream tests identified; runtime adapter pending`
            : `${upstreamSuite.totalTests} original upstream tests identified; none ran because the package entry emitted no valid binary`,
        admitted: 0,
        executed: 0,
        upstreamTestsSeen: upstreamSuite.totalTests,
        harnessIncompatible: 0,
        quarantined: 0,
        sourceIssue: entry.issue ?? null,
        upstreamPin: {
          repo: upstreamSuite.repo,
          tag: upstreamSuite.tag,
          commit: upstreamSuite.commit,
          testDirectory: upstreamSuite.testDirectory,
          testFiles: upstreamSuite.testFiles,
          upstreamSkipped: upstreamSuite.upstreamSkipped,
        },
      }
    : null;
  const tests =
    (catalogUpstreamReport
      ? {
          kind: "upstream-suite",
          passed: catalogUpstreamReport.results?.passed ?? null,
          total: catalogUpstreamReport.results?.scored ?? null,
          passRatePct:
            catalogUpstreamReport.results?.scored > 0
              ? Number(((catalogUpstreamReport.results.passed / catalogUpstreamReport.results.scored) * 100).toFixed(1))
              : null,
          admitted: catalogUpstreamReport.extraction?.testsRegistered ?? null,
          executed: catalogUpstreamReport.results?.scored ?? null,
          upstreamTestsSeen:
            catalogUpstreamReport.upstreamSuite?.registrationSites ??
            catalogUpstreamReport.extraction?.upstreamTestsSeen ??
            catalogUpstreamReport.results?.scored ??
            null,
          harnessIncompatible: catalogUpstreamReport.extraction?.nativeFailed ?? 0,
          quarantined: 0,
          sourceIssue: 3995,
          upstreamPin: {
            repo: catalogUpstreamReport.upstreamSuite?.repo ?? null,
            tag: catalogUpstreamReport.upstreamSuite?.tag ?? null,
            commit: catalogUpstreamReport.upstreamSuite?.commit ?? null,
          },
          packageApiWorkload: workload?.tests ?? undefined,
          unavailableInfra: countUnavailableInfrastructure(catalogUpstreamReport),
        }
      : null) ??
    workload?.tests ??
    upstreamTests ??
    (hasApiWorkload
      ? {
          kind: "api-workload",
          status: "blocked",
          reason: report.compile.success
            ? `package-entry validation did not produce a runnable ${entry.name} workload`
            : `package-entry compile blocked before the ${entry.name} workload could run`,
        }
      : {
          kind: "upstream-suite",
          status: "not-integrated",
          reason: "not shipped in npm tarball; adapter pending",
        });
  packages.push(
    await buildPackageEntry({
      name: entry.name,
      version: entry.version,
      issue: entry.issue ?? null,
      entryFile: entry.entryModule.replace(/^package\//, ""),
      shape: entry.shape,
      report,
      tests,
      playground: buildNpmSuitePlayground(catalogUpstreamReport, {
        label: `${entry.name} upstream unit tests`,
      }),
      perf: await perfNpmCompatPackage(entry.name, {
        setupFactory: () => setupNpmCompatCatalogPackage(entry.name),
        report,
      }),
    }),
  );
}

for (const pkg of packages) {
  pkg.esEdition = classifyPackageRow(pkg, ROOT);
  pkg.weeklyDownloads = NPM_DOWNLOADS_SNAPSHOT.packages[pkg.name] ?? null;
  pkg.playground ??= {
    kind: "unavailable",
    label: "package tests",
    files: [],
    summary: { pass: 0, fail: 0, compile_error: 0, skip: 0, total: 0 },
    note: pkg.tests?.reason ?? "No committed unit-test adapter is available for this package.",
  };
}
packages.sort(
  (left, right) =>
    (right.weeklyDownloads ?? Number.NEGATIVE_INFINITY) - (left.weeklyDownloads ?? Number.NEGATIVE_INFINITY) ||
    left.name.localeCompare(right.name),
);
const measuredAtStamps = packages.map((packageRow) => packageRow.measuredAt).filter(Boolean);
const summary = {
  generatedAt: new Date().toISOString(),
  // The spread of per-package measurement times (see MeasuredPackageList).
  // The dashboard headline is built from this rather than `generatedAt`, so a
  // corpus whose oldest and newest numbers are days apart says so.
  measuredRange:
    measuredAtStamps.length > 0
      ? {
          oldest: measuredAtStamps.reduce((left, right) => (left < right ? left : right)),
          newest: measuredAtStamps.reduce((left, right) => (left > right ? left : right)),
        }
      : null,
  // (#4127) How much of the corpus carries correctness evidence at all. The
  // `unverified` list is named, not just counted, so the size of the blind spot
  // is legible rather than implied.
  correctness: correctnessRollup(packages),
  // Which ECMAScript edition each package actually needs — the corpus
  // ordered as a timeline, so "what must the compiler support to run real npm
  // code" is answerable from the artifact rather than by reading bundles.
  esEditions: esEditionRollup(packages),
  note: "Only packages with a committed, reproducible tests/dogfood harness are listed. Original upstream tests are preferred; when npm omits them, the card says so instead of substituting harness-authored tests.",
  popularity: {
    metric: "weekly npm downloads",
    start: NPM_DOWNLOADS_SNAPSHOT.start,
    end: NPM_DOWNLOADS_SNAPSHOT.end,
    source: "https://api.npmjs.org/downloads/point/last-week/{package}",
  },
  performanceMethodology: {
    baseline: "same pinned package, inputs, and result observation in native Node",
    // (#8054) Every lane compiles on the Prepared whole-program path; earlier history points did not.
    compilerPath: PREPARED_COMPILER_PATH,
    optimizationLevels: { standalone: NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL },
    optimizationPassPolicy:
      "Binaryen O4 is requested. Standardized-EH modules may omit only the unsupported Flatten pass; the omission is recorded on each affected lane. " +
      "Standalone lanes lower the level when the raw module is too large or the lane budget too small for it, or when a level fails; " +
      "the level that produced the measured artifact is recorded as optimizationLevel, with optimizationLevelRequested, optimizationLevelReason and optimizationAttempts beside it (#6742).",
    inputModes: {
      "compile-time-static": "package, test driver, and fixed inputs are visible to the Wasm compiler",
      "runtime-dynamic":
        "an input or input-selecting value is supplied by the JavaScript host only after Wasm compilation",
    },
  },
  packages,
};

// Focused matrix workers do not write aggregate artifacts: a partial report
// must never replace the complete dashboard with one package group. They do
// write a self-contained fragment for the coordinator job, which combines all
// groups after the slow work has finished.
if (partialOutputPath) {
  mkdirSync(dirname(resolve(ROOT, partialOutputPath)), { recursive: true });
  writeFileSync(
    resolve(ROOT, partialOutputPath),
    JSON.stringify(
      {
        schemaVersion: 1,
        generatedAt: summary.generatedAt,
        sourceRevision: currentRevision(),
        summaryMeta: {
          note: summary.note,
          popularity: summary.popularity,
          performanceMethodology: summary.performanceMethodology,
        },
        packages,
      },
      null,
      2,
    ) + "\n",
  );
  // (#7088) Upstream suites run in this process and may replace console.log.
  // The partial is already safely on disk; report completion through the
  // generator-owned process stream so console pollution cannot turn a
  // successful measurement into a failed matrix row before artifact upload.
  process.stdout.write(`[npm-compat] wrote partial report ${resolve(ROOT, partialOutputPath)}\n`);
}

function assertMeasuredOptimizationReceipts(packageRows) {
  for (const packageRow of packageRows) {
    for (const [laneName, lane] of Object.entries(packageRow.perf?.lanes ?? {})) {
      if (lane?.status !== "measured") continue;
      const expectedLevel = NPM_COMPAT_STANDALONE_OPTIMIZE_LEVEL;
      if (!optimizationReceiptHolds(lane, expectedLevel)) {
        throw new Error(
          `${packageRow.name}.${laneName} lacks a verified O${expectedLevel} optimizer receipt ` +
            `(received ${String(lane.optimizationLevel)}/${String(lane.optimizationRequested)}/${String(lane.optimizationVerified)})`,
        );
      }
    }
  }
}

if (!reuseStandaloneBinaryPath) assertMeasuredOptimizationReceipts(packages);

// Successful placements become separate chart rows. Failed or deliberately
// skipped placements remain visible in the package JSON/cards and are never
// converted to misleading zero-duration bars.
const perfRows = npmPerfRows(packages);
const perfHistory = mergeNpmPerfHistory(
  readHistoryArtifact(),
  [
    ...committedHistoryPoints(),
    npmPerfHistoryPoint(packages, summary.generatedAt, currentRevision(), summary.performanceMethodology),
  ],
  { preserveDistinctMeasurements: true },
);

if (writeArtifacts) {
  mkdirSync(dirname(RESULTS_PATH), { recursive: true });
  writeFileSync(RESULTS_PATH, JSON.stringify(summary, null, 2) + "\n");
  mkdirSync(dirname(PUBLIC_PATH), { recursive: true });
  copyFileSync(RESULTS_PATH, PUBLIC_PATH);
  console.log(`[npm-compat] wrote ${RESULTS_PATH}`);
  console.log(`[npm-compat] wrote ${PUBLIC_PATH}`);
  writeFileSync(PERF_RESULTS_PATH, JSON.stringify(perfRows, null, 2) + "\n");
  copyFileSync(PERF_RESULTS_PATH, PERF_PUBLIC_PATH);
  console.log(`[npm-compat] wrote ${PERF_RESULTS_PATH}`);
  console.log(`[npm-compat] wrote ${PERF_PUBLIC_PATH}`);
  writeFileSync(HISTORY_RESULTS_PATH, JSON.stringify(perfHistory, null, 2) + "\n");
  copyFileSync(HISTORY_RESULTS_PATH, HISTORY_PUBLIC_PATH);
  console.log(`[npm-compat] wrote ${HISTORY_RESULTS_PATH}`);
  console.log(`[npm-compat] wrote ${HISTORY_PUBLIC_PATH}`);
} else if (partialOutputPath) {
  process.stdout.write(
    "[npm-compat] skipped aggregate artifact writes (partial report is ready for the coordinator)\n",
  );
} else {
  console.log("[npm-compat] skipped aggregate artifact writes");
  console.log(JSON.stringify({ ...summary, perfRows, perfHistory }, null, 2));
}

// (#4604) Every report is written at this point, but a timed-out upstream test
// can leave live host timer chains behind (React's scheduler shim reschedules
// `setTimeout(run, 0)` while render work remains), and those keep the event
// loop — and therefore the CI step — alive indefinitely after the run is
// complete. Unref'd so a clean drain still exits naturally and immediately;
// the forced exit only fires when leaked handles would otherwise hang a
// finished run. All artifact writes above are synchronous.
setTimeout(() => process.exit(process.exitCode ?? 0), 10_000).unref();
