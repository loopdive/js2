import { performance } from "node:perf_hooks";

export const PERF_WARMUP_ROUNDS = 2;
export const PERF_MEASURED_ROUNDS = 9;

function timeIt(fn, iterations) {
  const started = performance.now();
  for (let index = 0; index < iterations; index++) fn();
  return performance.now() - started;
}

function calibrate(fn, calibrationMs, targetMs) {
  let iterations = 0;
  const started = performance.now();
  let elapsed = 0;
  do {
    fn();
    iterations++;
    elapsed = performance.now() - started;
  } while (elapsed < calibrationMs);
  return Math.max(1, Math.ceil((iterations / Math.max(elapsed, 0.001)) * targetMs));
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function stddev(values) {
  if (values.length <= 1) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Run one Wasm/Node timing pair.  Reversing the order on every round keeps
 * scheduler, CPU-frequency, and thermal drift from always favouring the lane
 * measured second.
 */
function measurePair(round, measureWasm, measureNode) {
  if (round % 2 === 0) {
    return { wasm: measureWasm(), node: measureNode() };
  }
  const node = measureNode();
  const wasm = measureWasm();
  return { wasm, node };
}

export function summarizePairedRatios(wasmSamplesUs, nodeSamplesUs) {
  const nodeFallbackUs = median(nodeSamplesUs);
  const ratioSamples = wasmSamplesUs.map(
    (wasmSample, index) => Number(nodeSamplesUs[index] ?? nodeFallbackUs) / Math.max(Number(wasmSample), 0.000001),
  );
  return {
    ratio: median(ratioSamples),
    ratioStd: stddev(ratioSamples),
    ratioSamples,
  };
}

function timingConfig(options) {
  return {
    calibrationMs: options.calibrationMs ?? 100,
    targetMs: options.targetMs ?? 300,
    prewarmIterations: options.prewarmIterations ?? 20,
    warmupRounds: options.warmupRounds ?? PERF_WARMUP_ROUNDS,
    measuredRounds: options.measuredRounds ?? PERF_MEASURED_ROUNDS,
  };
}

function inputModeForPlacement(placement) {
  return placement === "standalone" ? "compile-time-static" : "runtime-dynamic";
}

function measuredResult(sampleOp, placement, inputMode, iterations, wasmSamplesUs, nodeSamplesUs, config) {
  const wasmUs = median(wasmSamplesUs);
  const nodeUs = median(nodeSamplesUs);
  const ratioSummary = summarizePairedRatios(wasmSamplesUs, nodeSamplesUs);
  return {
    status: "measured",
    placement,
    inputMode,
    sampleOp,
    wasmUs,
    nodeUs,
    wasmStdUs: stddev(wasmSamplesUs),
    nodeStdUs: stddev(nodeSamplesUs),
    ...ratioSummary,
    measurementOrder: "alternating-paired",
    ratioEstimator: "median-of-paired-ratios",
    iters: iterations,
    warmupRounds: config.warmupRounds,
    measuredRounds: config.measuredRounds,
    wasmSamplesUs,
    nodeSamplesUs,
  };
}

/**
 * Wasm and Node each own the same repeated-call loop through their respective
 * batch functions. Both samples are divided by the same operation count. This
 * gives both optimizers the same loop scope; timing Node through `timeIt` would
 * hide its loop behind a callback while Wasm could optimize across its loop.
 */
export function measureStandalonePerf(sampleOp, wasmBatch, nodeBatch, options = {}) {
  const config = timingConfig(options);
  wasmBatch(1);
  nodeBatch(1);
  const iterations = Math.min(
    calibrate(() => wasmBatch(1), config.calibrationMs, config.targetMs),
    calibrate(() => nodeBatch(1), config.calibrationMs, config.targetMs),
  );
  for (let round = 0; round < config.warmupRounds; round++) {
    measurePair(
      round,
      () => wasmBatch(iterations),
      () => nodeBatch(iterations),
    );
  }
  const wasmSamplesUs = [];
  const nodeSamplesUs = [];
  for (let round = 0; round < config.measuredRounds; round++) {
    const sample = measurePair(
      round,
      () => {
        const started = performance.now();
        wasmBatch(iterations);
        return ((performance.now() - started) / iterations) * 1000;
      },
      () => {
        const started = performance.now();
        nodeBatch(iterations);
        return ((performance.now() - started) / iterations) * 1000;
      },
    );
    wasmSamplesUs.push(sample.wasm);
    nodeSamplesUs.push(sample.node);
  }
  return measuredResult(
    sampleOp,
    options.placement ?? "standalone",
    options.inputMode ?? inputModeForPlacement("standalone"),
    iterations,
    wasmSamplesUs,
    nodeSamplesUs,
    config,
  );
}

export function skippedPerfLane(placement, inputMode = inputModeForPlacement(placement)) {
  return {
    status: "skipped",
    placement,
    inputMode,
    reason: "lane not selected",
  };
}

export function failedPerfLane(placement, status, diagnostic, extra = {}) {
  return {
    status,
    placement,
    inputMode: inputModeForPlacement(placement),
    diagnostic: diagnostic || "unknown failure",
    ...extra,
  };
}

/** The two standalone perf lanes: CLI `--lane` name → `perf.lanes` key. */
export const STANDALONE_PERF_LANES = [
  { lane: "standalone-static", key: "standalone", inputMode: "compile-time-static" },
  { lane: "standalone-dynamic", key: "standaloneDynamic", inputMode: "runtime-dynamic" },
];

/**
 * (#6660) Resolve the standalone lanes of one package's perf record. The
 * standalone lanes compile their own host-free graph, so no package-entry
 * result is an input here: a selected lane is always measured, through
 * `inChild(lane)` (a bounded child compile, see the generator) when `bounded`,
 * or in process (the child itself, and the bespoke lanes).
 *
 * @param {{ bounded: boolean, selected: Record<string, boolean>,
 *   inProcess: (lane: string) => Promise<object> | object,
 *   inChild?: (lane: string) => Promise<object> | object }} options
 * @returns {Promise<{ standalone: object, standaloneDynamic: object }>}
 */
export async function resolveStandalonePerfLanes({ bounded, selected, inProcess, inChild }) {
  const lanes = {};
  for (const { lane, key, inputMode } of STANDALONE_PERF_LANES) {
    if (!selected[lane]) lanes[key] = skippedPerfLane("standalone", inputMode);
    else lanes[key] = bounded ? await inChild(lane) : await inProcess(lane);
  }
  return lanes;
}

// V8's fatal-OOM banner. The child's last output lines after it are a native
// stack trace ("10: 0x1269c4e [node]"), so a "last line" tail names nothing.
const HEAP_EXHAUSTED_RE = /JavaScript heap out of memory|Reached heap limit|Allocation failed - /;

/**
 * (#6851) Diagnostic for a bounded lane child that exited (within its budget —
 * an overrun is `laneBudgetOverrun`'s) without writing a lane record: a heap
 * exhaustion is named as such, anything else quotes the child's last line.
 *
 * @param {string} lane CLI lane name (`standalone-static` or `standalone-dynamic`)
 * @param {{ status?: number | null, signal?: string | null, output?: string }} child
 */
export function childLaneFailureDiagnostic(lane, child) {
  const { status = null, signal = null, output = "" } = child;
  const text = String(output ?? "");
  if (HEAP_EXHAUSTED_RE.test(text)) {
    return `${lane} lane ran out of JS heap compiling the package graph (V8: JavaScript heap out of memory; child exit ${status ?? signal ?? "abnormal"})`;
  }
  const tail = text.trim().split("\n").filter(Boolean).at(-1);
  return `${lane} lane child exited ${status ?? signal ?? "abnormally"}: ${tail ?? "no output"}`;
}

/** Report unsupported constructs that omit only the O4 Flatten pass. */
export const O4_TRY_TABLE_FLATTEN_OMISSION =
  "wasm-opt -O4 omitted Binaryen's unsupported flatten pass for standardized try_table output; all remaining O4 passes completed.";
export const O4_BR_ON_FLATTEN_OMISSION =
  "wasm-opt -O4 omitted Binaryen's unsupported flatten pass for br_on_non_null output; all remaining O4 passes completed.";

/**
 * (#8054) One package's perf record: the two standalone lanes, keyed `standalone` and `standaloneDynamic`, and for
 * Acorn the linear-memory lane `linearDynamic`.
 */
export function packagePerfRecord(sampleOp, lanes) {
  return { sampleOp, lanes };
}

export function npmPerfRows(packages) {
  const rows = [];
  for (const pkg of packages) {
    if (!pkg.perf?.lanes) continue;
    for (const [key, label] of [
      ["standalone", "standalone · compile-time static"],
      ["standaloneDynamic", "standalone · runtime dynamic"],
      ["linearDynamic", "linear memory · runtime dynamic"],
    ]) {
      const lane = pkg.perf.lanes[key];
      if (lane?.status !== "measured") continue;
      const optimizationVerified = lane.optimizationVerified === true;
      rows.push({
        name: `${pkg.name} · ${label}`,
        path: `${pkg.entryFile}#${key}`,
        wasmUs: lane.wasmUs,
        jsUs: lane.nodeUs,
        wasmStdUs: lane.wasmStdUs,
        jsStdUs: lane.nodeStdUs,
        ratioStd: lane.ratioStd ?? 0,
        ...(lane.coldWasmUs ? { coldWasmUs: lane.coldWasmUs, coldJsUs: lane.coldNodeUs } : {}),
        wasmOptimized: optimizationVerified,
        wasmOptimizeLevel: optimizationVerified ? lane.optimizationLevel : null,
        wasmOmittedPasses: optimizationVerified ? (lane.optimizationOmittedPasses ?? []) : [],
        warmupRounds: lane.warmupRounds,
        measuredRounds: lane.measuredRounds,
        sampleOp: lane.sampleOp,
        harnessPlacement: lane.placement,
        inputMode: lane.inputMode,
        ...(lane.compilerPath ? { compilerPath: lane.compilerPath } : {}),
      });
    }
  }
  return rows;
}

function measuredRatio(lane) {
  if (!lane || (lane.status && lane.status !== "measured")) return null;
  const ratio = Number(lane.ratio ?? Number(lane.nodeUs) / Number(lane.wasmUs));
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

/** Where the history keeps each lane's ratio: `packages[name][target][input]`. */
const PERF_HISTORY_SERIES = [
  { lane: "jsHost", target: "jsHost", input: "dynamic" },
  { lane: "standalone", target: "standalone", input: "static" },
  { lane: "standaloneDynamic", target: "standalone", input: "dynamic" },
  { lane: "linearDynamic", target: "linear", input: "dynamic" },
];

/**
 * Reduce one full npm-compat report to the relative-speed values needed by
 * the per-package history charts. Older reports predate `perf.lanes`; their
 * top-level perf record was the JS-host/runtime-dynamic lane, which the
 * backfill still reads (the lane ended with #8054). `methodology` is the
 * report's `performanceMethodology`: its optimization levels and, since #8054,
 * the compile path of every lane label the point.
 */
export function npmPerfHistoryPoint(packages, generatedAt, sourceRevision = null, methodology = null) {
  const { optimizationLevels, compilerPath } = methodology ?? {};
  const snapshots = {};
  for (const pkg of packages) {
    // A carried-forward package was not measured at this snapshot's time.
    // This shared reducer also serves committed-report backfill.
    if (pkg?.refresh?.status === "stale") continue;
    const perf = pkg?.perf;
    if (!perf) continue;
    const lanes = perf.lanes ?? { jsHost: perf };
    const snapshot = { jsHost: {}, standalone: {} };
    let measured = false;
    for (const { lane, target, input } of PERF_HISTORY_SERIES) {
      const ratio = measuredRatio(lanes[lane]);
      if (ratio === null) continue;
      snapshot[target] = { ...snapshot[target], [input]: ratio };
      measured = true;
    }
    if (measured) snapshots[pkg.name] = snapshot;
  }

  return {
    generatedAt,
    ...(sourceRevision ? { sourceRevision } : {}),
    ...(optimizationLevels ? { optimizationLevels } : {}),
    ...(compilerPath ? { compilerPath } : {}),
    packages: snapshots,
  };
}

/**
 * Merge committed and freshly measured history without duplicating a source
 * revision or an unchanged report timestamp. Keeping the artifact keyed by
 * provenance makes repeated local generation idempotent while still
 * preserving every distinct committed measurement.
 *
 * A run's identity is its `generatedAt`. `sourceRevision` is the SECOND key,
 * and it is only ever the commit a run was MEASURED at — that is what makes
 * re-running the generator at an unchanged HEAD idempotent instead of
 * additive. The commit that later RECORDS a measurement into the committed
 * artifact is a different thing and belongs in `recordedIn`; conflating the
 * two silently deletes runs, because a re-read of the committed artifact then
 * re-keys an OLD measurement onto the CURRENT HEAD, where the fresh point
 * promptly matches it and overwrites it. That is not hypothetical: it froze
 * the committed history at 14 runs from 2026-08-08 to 2026-08-11, throwing
 * away every measurement in between (~84 points) while the file kept being
 * rewritten on every refresh, so the artifact looked alive and the charts
 * showed a two-week hole.
 */
export function mergeNpmPerfHistory(history, points, { preserveDistinctMeasurements = false } = {}) {
  // Matrix lanes can measure the same revision at different times. Their
  // timestamped points are distinct observations; unioning an older lane
  // must not replace a newer snapshot or discard the other lane's history.
  // Keep source-revision dedup as the default for existing direct callers.
  const existing = Array.isArray(history) ? history : (history?.runs ?? []);
  const merged = [];
  for (const point of [...existing, ...points]) {
    // (#9608) A lane that measured no speed, such as react-dom's, is no point of a speed chart.
    if (!point?.generatedAt || Object.keys(point.packages ?? {}).length === 0) continue;
    const duplicateIndex = merged.findIndex(
      (candidate) =>
        candidate.generatedAt === point.generatedAt ||
        (!preserveDistinctMeasurements &&
          candidate.sourceRevision &&
          point.sourceRevision &&
          candidate.sourceRevision === point.sourceRevision),
    );
    if (duplicateIndex < 0) {
      merged.push(point);
      continue;
    }
    // Later points win on measurement data, but provenance is fixed when the
    // run is measured: a point that carries no `sourceRevision` (a backfill
    // read out of git) must never erase the one already recorded, and must
    // never invent one of its own.
    const previous = merged[duplicateIndex];
    // Backfill derives a point from an aggregate report, not a new measured
    // observation. Preserve an existing point's data at that timestamp even
    // if the older point predates sourceRevision provenance.
    if (preserveDistinctMeasurements && point.recordedIn && !point.sourceRevision) {
      merged[duplicateIndex] = { ...point, ...previous };
      continue;
    }
    merged[duplicateIndex] = {
      ...previous,
      ...point,
      ...(previous.sourceRevision && !point.sourceRevision ? { sourceRevision: previous.sourceRevision } : {}),
    };
  }
  return {
    schemaVersion: 1,
    runs: merged.sort((left, right) => new Date(left.generatedAt).getTime() - new Date(right.generatedAt).getTime()),
  };
}
