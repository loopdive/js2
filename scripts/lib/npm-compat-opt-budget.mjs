// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6742) Budget-aware wasm-opt level for the npm-compat standalone lanes.
 *
 * Start at the highest affordable level. On failure step down 4 → 2 → 1,
 * reserving time for cheaper attempts. O3 costs about as much as O4
 * without Flatten. Report the level that produced the measured bytes
 * separately from the request, including unoptimized O0 if none did.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { O4_BR_ON_FLATTEN_OMISSION, O4_TRY_TABLE_FLATTEN_OMISSION } from "./npm-compat-perf.mjs";

const O2_MAX_RAW_BYTES = 12_000_000;

/**
 * Highest level planned for a raw module of at most `maxRawBytes` bytes.
 * Ordered from the most to the least expensive level; the first ceiling the
 * module fits under wins. Measured 2026-09-29 (see #6742 for the table).
 */
export const STANDALONE_OPT_SIZE_CEILINGS = Object.freeze([
  Object.freeze({ level: 4, maxRawBytes: 7_000_000 }),
  Object.freeze({ level: 2, maxRawBytes: O2_MAX_RAW_BYTES }),
  Object.freeze({ level: 1, maxRawBytes: Number.POSITIVE_INFINITY }),
]);

// #6742 measured Binaryen 132's JavaScript build, including the O4 Flatten retry.
const MIN_MS_PER_MB = Object.freeze({ 4: 25_000, 3: 23_000, 2: 15_000, 1: 6_000 });
// #10423 measured 36.33 s for 76.55 MB at O1 with the native build on two cores.
// Allow more than four times that per MB for a slower or busy worker.
const NATIVE_O1_MS_PER_MB = 2_000;

const DEFAULT_ATTEMPT_TIMEOUT_MS = 600_000;
/** Below this, an attempt cannot finish on any module the lanes compile. */
const MIN_ATTEMPT_MS = 5_000;
/** Share of the remaining lane budget a non-final rung may spend. */
const NON_FINAL_RUNG_SHARE = 0.6;

/**
 * @param {number} rawBytes
 * @param {number} requestedLevel
 * @returns {{ level: number, reason: string }}
 */
export function planStandaloneOptimization(rawBytes, requestedLevel, ceilings = STANDALONE_OPT_SIZE_CEILINGS) {
  const index = ceilings.findIndex((entry) => entry.level <= requestedLevel && rawBytes <= entry.maxRawBytes);
  const fit = ceilings[index] ?? ceilings.at(-1);
  if (fit.level === requestedLevel || index <= 0) return { level: fit.level, reason: "requested" };
  const above = ceilings[index - 1];
  return {
    level: fit.level,
    reason: `raw module ${rawBytes} B exceeds the -O${above.level} size ceiling (${above.maxRawBytes} B)`,
  };
}

// Keep the budget and receipt helpers usable from plain Node without a TypeScript loader.
async function optimizeLane(raw, { target, ...step }) {
  const { optimizeBinaryAsync, requestedOptimization } = await import("../../src/optimize.ts");
  const policy = target === "linear" ? {} : requestedOptimization({ target, optimize: step.level });
  return optimizeBinaryAsync(raw, { ...policy, ...step });
}

// In plain Node the TypeScript resolver or its imports can be unavailable.
// Only positive identification of the selected executable changes the budget.
async function usesNativePackage() {
  try {
    const { resolveWasmOpt } = await import("../../src/wasm-opt-path.ts");
    return resolveWasmOpt()?.nativePackage === true;
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" || error?.code === "ERR_UNKNOWN_FILE_EXTENSION") return false;
    throw error;
  }
}

async function attemptBudget(bytes, level, target, optimize, available) {
  const minimum = (rate) => Math.max(MIN_ATTEMPT_MS, Math.round((bytes / 1_000_000) * rate));
  const floorMs = minimum(MIN_MS_PER_MB[level] ?? 0);
  const timeoutMs = available();
  // Only probe when the faster estimate could change the decision.
  const eligible = level === 1 && bytes > O2_MAX_RAW_BYTES && target === "standalone" && optimize === optimizeLane;
  const nativeMs = minimum(NATIVE_O1_MS_PER_MB);
  if (!eligible || timeoutMs >= floorMs || timeoutMs < nativeMs) return { floorMs, timeoutMs };
  return {
    floorMs: (await usesNativePackage()) ? nativeMs : floorMs,
    timeoutMs: available(), // The executable probe counts against the deadline.
  };
}

/**
 * Optimize a raw standalone lane binary under the size/time budget.
 *
 * @param {Uint8Array} raw
 * @param {object} options
 * @param {"standalone" | "linear"} [options.target]
 * @param {typeof optimizeLane} [options.optimize]
 * @param {number} options.requestedLevel
 * @param {number} [options.deadline] `now()` value by which optimization must end.
 * @param {() => number} [options.now]
 * @param {boolean} [options.preserveNames]
 * @param {number} [options.attemptTimeoutMs]
 * @param {readonly { level: number, maxRawBytes: number }[]} [options.ceilings]
 * @param {(attempt: { level: number, timeoutMs: number }) => void} [options.onAttempt]
 *   Called before each wasm-opt run, so a bounded lane child can record which
 *   rung was running if its parent kills it at the lane budget.
 */
export async function optimizeStandaloneLaneBinary(raw, options) {
  const { optimize = optimizeLane, target = "standalone", requestedLevel, deadline, preserveNames } = options;
  const now = options.now ?? (() => performance.now());
  const attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const ceilings = options.ceilings ?? STANDALONE_OPT_SIZE_CEILINGS;
  const plan = planStandaloneOptimization(raw.length, requestedLevel, ceilings);
  const ladder = ceilings.map((entry) => entry.level).filter((level) => level <= plan.level);
  const started = now();
  const attempts = [];
  let reason = plan.reason;
  for (const level of ladder) {
    const share = level === ladder.at(-1) ? 1 : NON_FINAL_RUNG_SHARE;
    const { floorMs, timeoutMs } = await attemptBudget(raw.length, level, target, optimize, () =>
      Math.floor(deadline === undefined ? attemptTimeoutMs : Math.min(attemptTimeoutMs, (deadline - now()) * share)),
    );
    if (timeoutMs < floorMs) {
      const detail = `needs at least ${floorMs} ms, ${Math.max(0, timeoutMs)} ms available`;
      attempts.push({ level, outcome: "skipped", detail });
      reason = `-O${level} skipped: ${detail}`;
      continue;
    }
    options.onAttempt?.({ level, timeoutMs });
    const attemptStarted = now();
    const result = await optimize(raw, { target, level, preserveNames, timeoutMs });
    const durationMs = Math.round(now() - attemptStarted);
    const flattenOmitted =
      level === 4 && (result.warning === O4_TRY_TABLE_FLATTEN_OMISSION || result.warning === O4_BR_ON_FLATTEN_OMISSION);
    if (result.optimized && (!result.warning || flattenOmitted)) {
      attempts.push({ level, outcome: "optimized", durationMs });
      return {
        binary: result.binary,
        metadata: laneMetadata(raw, requestedLevel, level, reason, attempts, now() - started, flattenOmitted),
      };
    }
    const outcome = result.timedOut ? "timeout" : "error";
    attempts.push({ level, outcome, durationMs, detail: String(result.warning ?? "no artifact").slice(0, 400) });
    reason = `-O${level} ${outcome === "timeout" ? "timed out" : "failed"}`;
  }
  return { binary: raw, metadata: laneMetadata(raw, requestedLevel, 0, reason, attempts, now() - started, false) };
}

function laneMetadata(raw, requestedLevel, level, reason, attempts, optimizeDurationMs, flattenOmitted) {
  return {
    optimizationRequested: true,
    optimizationVerified: level > 0,
    optimizationLevel: level,
    optimizationLevelRequested: requestedLevel,
    ...(level !== requestedLevel ? { optimizationLevelReason: reason } : {}),
    optimizationAttempts: attempts,
    rawBinaryBytes: raw.length,
    optimizeDurationMs: Math.round(optimizeDurationMs),
    ...(flattenOmitted ? { optimizationOmittedPasses: ["flatten"] } : {}),
  };
}

/**
 * Whether a measured lane carries an honest optimizer receipt: either the
 * plain verified receipt at the expected level, or a budget receipt (#6742)
 * whose recorded level is the one its last attempt actually produced
 * (0 = raw module, never marked verified).
 */
export function optimizationReceiptHolds(lane, expectedLevel) {
  if (lane?.optimizationRequested !== true) return false;
  if (!Array.isArray(lane.optimizationAttempts)) {
    return lane.optimizationVerified === true && lane.optimizationLevel === expectedLevel;
  }
  if (lane.optimizationLevelRequested !== expectedLevel) return false;
  if (lane.optimizationLevel === 0) return lane.optimizationVerified === false;
  const last = lane.optimizationAttempts.at(-1);
  return (
    lane.optimizationVerified === true &&
    last?.outcome === "optimized" &&
    last.level === lane.optimizationLevel &&
    lane.optimizationLevel <= expectedLevel
  );
}

/**
 * (#6742) Phase marker of a bounded lane child. The parent kills the child at
 * the lane budget with SIGKILL, so the child cannot report anything itself;
 * it records each phase as it starts (`codegen`, `wasm-opt -O<n>`,
 * `instantiate and measure`) in `<partial-output>.phase`, and the parent reads
 * the last one when the budget runs out.
 */
export function lanePhasePath(partialOutputPath) {
  return `${partialOutputPath}.phase`;
}

export function writeLanePhase(partialOutputPath, phase, atMs) {
  try {
    // A worker can time out before the partial report creates its directory.
    mkdirSync(dirname(partialOutputPath), { recursive: true });
    writeFileSync(lanePhasePath(partialOutputPath), JSON.stringify({ phase, atMs: Math.round(atMs) }));
  } catch {
    // A missing marker only makes the overrun text less specific.
  }
}

/** Read and remove the marker; `null` when the child never wrote one. */
export function takeLanePhase(partialOutputPath) {
  const path = lanePhasePath(partialOutputPath);
  try {
    const marker = JSON.parse(readFileSync(path, "utf-8"));
    return typeof marker?.phase === "string" ? marker : null;
  } catch {
    return null;
  } finally {
    rmSync(path, { force: true });
  }
}

/**
 * Diagnostic and extra record fields for a lane child killed at its budget.
 * Names the phase that was running, so "codegen alone exceeds the budget" and
 * "a wasm-opt rung overran" are distinguishable on the dashboard.
 */
export function laneBudgetOverrun(lane, budgetMs, marker) {
  const where = marker ? `during ${marker.phase} (started at ${marker.atMs} ms)` : "before it recorded a phase";
  return {
    diagnostic: `${lane} lane exceeded the ${budgetMs}ms harness budget ${where} (compile-budget)`,
    phase: marker?.phase ?? "startup",
  };
}
