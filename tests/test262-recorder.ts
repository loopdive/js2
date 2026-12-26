// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// oracle-version-exempt: moved from tests/test262-shared.ts unchanged, so that a run can record two targets (#9668).
/** What a Test262 shard writes down: one JSONL row per test, and the counts of its log. One recorder per target. */
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync as fdWrite } from "fs";
import { join } from "path";
import {
  test262RequestedCompilerPathMetadata,
  type requireTest262CompilerPath,
} from "../scripts/test262-compiler-path.mjs";
import { normalizeErrorSignature } from "./test262-error-signature.js";
import { ORACLE_FAST_REV, ORACLE_VERSION } from "./test262-oracle-version.js";
import { classifyError, standaloneHostImportError, type Test262Scope } from "./test262-runner.js";

// ── Result tracking (JSONL output for report.html) ──────────────────

const RESULTS_DIR = join(import.meta.dirname ?? ".", "..", "benchmarks", "results");
mkdirSync(RESULTS_DIR, { recursive: true });

// Timestamped filename — env var from run-test262-vitest.sh, or generate one
export const RUN_TIMESTAMP =
  process.env.RUN_TIMESTAMP || new Date().toISOString().replace(/[-:T]/g, "").replace(/\..+/, "").slice(0, 15);
class ConformanceError extends Error {
  constructor(status: string, detail?: string) {
    super(`[${status}] ${detail || "unknown"}`);
    this.name = "ConformanceError";
  }
}

export type RecordMetadata = {
  compilerAttempts?: number;
  compilerPathVerified?: boolean;
  executionCompilerPath?: string;
  preparedExecutionReport?: Readonly<Record<string, unknown>>;
  frontendPathVerified?: boolean;
  preparedFrontendReport?: Readonly<Record<string, unknown>>;
  compilerPathFailureKind?: string;
  imports?: string[];
  hostImportLeakClass?: string;
  // Fallback-free pass metric (worker `summarizeIrRoute`).
  irUnits?: number;
  irLegacyUnits?: number;
  irDualUnits?: number;
  irFallbackCodes?: readonly { code: string; count: number }[];
  reachedTest?: boolean;
  // (#7354 U) Prepared lane: the functions whose body is the run-time abort (`src/ir/control-flow/abort-bodies.ts`).
  abortBodies?: readonly { readonly name: string; readonly line: number; readonly detail: string }[];
  // (#2939/#2940) True when the `fail` is a vacuity correction (harness-wrapper
  // callback never executed). Surfaced in the JSONL so the report tallies the
  // integrity correction separately from genuine fails.
  vacuous?: boolean;
  // (#3451) Set by the worker when the LINKED shadow lane could not compile
  // this body against the harness provider and fell back to the honest whole
  // assembly for this row. Per-row, never per-run: a lane that silently
  // degraded on some rows would report an unearned parity number.
  linkedFallback?: boolean;
  // (#8657) A sampled file only: whether the Prepared self-checks ran on it.
  preparedSelfChecks?: boolean;
  // (#6486) Why this row fell back, carried into the JSONL so the non-authoritative
  // parity report can histogram the misses. Linked lane only; absent everywhere else.
  linkedFallbackReason?: string;
};

function summarizeImportName(desc: any): string | undefined {
  if (!desc || typeof desc !== "object") return undefined;
  const moduleName = desc.module ?? desc.moduleName ?? desc.module_name ?? "env";
  const name = desc.name ?? desc.field ?? desc.fieldName ?? desc.importName;
  return name ? `${moduleName}::${name}` : undefined;
}

function summarizeImports(imports: any[] | undefined): string[] {
  if (!Array.isArray(imports)) return [];
  return [...new Set(imports.map(summarizeImportName).filter((name): name is string => Boolean(name)))].sort();
}

function classifyHostImportLeak(imports: string[] | undefined): string | undefined {
  if (!imports || imports.length === 0) return undefined;
  const joined = imports.join(" ");
  if (
    /__extern_|__object_|__defineProperty|__get_builtin|__new_plain_object|__register_|__proto_method_call/.test(joined)
  ) {
    return "dynamic_object_property";
  }
  if (/__iterator|__array_from_iter|__gen_|generator|async_iterator/.test(joined)) return "iterator_protocol";
  if (/RegExp_|regexp/i.test(joined)) return "regexp";
  if (/JSON_/i.test(joined)) return "json";
  if (/__extern_eval|__dynamic_import|Function_new/.test(joined)) return "dynamic_code";
  if (/wasm:js-string/.test(joined)) return "js_string";
  if (/wasi_snapshot_preview1/.test(joined)) return "wasi";
  return "host_import";
}

export function metadataFromImports(imports: any[] | undefined, reachedTest: boolean): RecordMetadata {
  const names = summarizeImports(imports);
  return {
    ...(names.length > 0 ? { imports: names } : {}),
    ...(names.length > 0 ? { hostImportLeakClass: classifyHostImportLeak(names) } : {}),
    reachedTest,
  };
}

type Test262RowCounts = Record<"total" | "pass" | "fail" | "compile_error" | "compile_timeout" | "skip", number>;

/** The rows of one target, in `benchmarks/results/<prefix>-results-<run>.jsonl`. Each chunk appends to its own file. */
export function createTest262Recorder({
  target,
  compilerPath,
  oracleLane,
  prefix,
}: {
  readonly target: "linear" | "wasi" | "standalone" | undefined;
  readonly compilerPath: ReturnType<typeof requireTest262CompilerPath>;
  readonly oracleLane: string;
  readonly prefix: string;
}) {
  const path = join(RESULTS_DIR, `${prefix}-results-${RUN_TIMESTAMP}.jsonl`);
  const jsonlFd = openSync(path, "a");
  let flushCount = 0;
  const summary: Test262RowCounts = { total: 0, pass: 0, fail: 0, compile_error: 0, compile_timeout: 0, skip: 0 };
  // Keep a per-identity count in addition to the headline counters. The latter
  // are useful for logging, but a Vitest parent may host several local shard
  // entry files; filtering this map by one shard's registered paths makes that
  // shard's manifest independent of another shard's summary state.
  const canonicalRowCounts = new Map<string, number>();
  const errorCategoryCounts: Record<string, number> = {};
  const skipReasonCounts: Record<string, number> = {};

  const record = (
    file: string,
    category: string,
    status: string,
    error?: string,
    timing?: { compileMs?: number; execMs?: number },
    scopeInfo?: { scope: Test262Scope; official: boolean; reason?: string; strict?: "only" | "no" | "both" },
    retryInfo?: { retried?: boolean; retryCount?: number },
    metadata?: RecordMetadata,
  ) => {
    const hostImportError = status === "pass" ? standaloneHostImportError(target, metadata?.imports) : undefined;
    if (hostImportError) {
      status = "compile_error";
      error = hostImportError;
    }
    const errorCategory = status === "fail" || status === "compile_error" ? classifyError(error) : undefined;

    const entry = JSON.stringify({
      timestamp: new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" }),
      // #2096: oracle identity. Every row carries the version of the verdict
      // logic that produced its status so diff-test262 can refuse cross-version
      // comparisons (which would read oracle skew as regressions). Bump in
      // tests/test262-oracle-version.ts when the oracle tightens (e.g. #1945).
      oracle_version: ORACLE_VERSION,
      ...test262RequestedCompilerPathMetadata(compilerPath, target),
      ...(compilerPath === "ir"
        ? {
            compilerAttempts: metadata?.compilerAttempts ?? 0,
            compilerPathVerified: metadata?.compilerPathVerified === true,
            executionCompilerPath: metadata?.compilerPathVerified === true ? "ir" : "unknown",
            preparedExecutionReport: metadata?.preparedExecutionReport,
            frontendPathVerified: metadata?.frontendPathVerified === true,
            preparedFrontendReport: metadata?.preparedFrontendReport,
            compilerPathFailureKind: metadata?.compilerPathFailureKind,
          }
        : { compilerAttempts: metadata?.compilerAttempts ?? 0 }),
      // #3462: oracle LANE discriminator (the #3450 hybrid). "honest" is the
      // in-wasm v8 lane (host + standalone, the published number); a fast-mode
      // HOST run stamps "fast-nativeharness" and its own `oracle_fast_rev`. This
      // is an INDEPENDENT axis from oracle_version — a fast row and an honest row
      // are both v8 but produced by different oracles, so diff-test262 keys on the
      // (version, lane, fast_rev) tuple. Absent on pre-#3462 rows ⇒ treated as
      // "honest" (backward-compatible; existing honest baselines are unaffected).
      // (#3451) A linked row that fell back to the honest assembly for THIS body
      // (a link-shape compile error) is not a linked measurement and must not be
      // counted as one — it is stamped separately rather than silently.
      oracle_lane:
        oracleLane === "linked-harness" && metadata?.linkedFallback === true ? "linked-harness-fallback" : oracleLane,
      // (#6979) Row-format constant: the regime is the only policy since S7, but
      // baseline-pair admission and report merging still key on this field.
      semantic_providers: "auto",
      oracle_fast_rev: oracleLane === "fast-nativeharness" ? ORACLE_FAST_REV : undefined,
      file,
      category,
      status,
      error: error || undefined,
      error_category: errorCategory,
      error_signature: normalizeErrorSignature(status, errorCategory, error),
      imports: metadata?.imports && metadata.imports.length > 0 ? metadata.imports : undefined,
      host_import_leak_class: metadata?.hostImportLeakClass,
      // Fallback-free pass metric: terminal IR units and how many of them fell
      // back to a direct (legacy) body, with the fallback codes. Absent when the
      // compiler bundle recorded no outcome ledger.
      ir_units: metadata?.irUnits,
      ir_legacy_units: metadata?.irLegacyUnits,
      ir_dual_units: metadata?.irDualUnits,
      ir_fallback_codes: metadata?.irFallbackCodes,
      reached_test: metadata?.reachedTest ?? false,
      // (#8657) A sampled file only: whether the Prepared self-checks ran on it.
      prepared_self_checks: metadata?.preparedSelfChecks,
      // (#7354 U) The functions whose body is the run-time abort, with their refusal (Prepared lane only).
      abort_bodies: metadata?.abortBodies?.map((row) => `${row.name} (L${row.line}): ${row.detail}`),
      // (#2939/#2940) vacuity correction marker (only on `fail` rows it applies to).
      vacuous: metadata?.vacuous || undefined,
      // (#6486) Only ever present on a `linked-harness-fallback` row; truncated
      // because a compile-error message can be kilobytes and this is a histogram key.
      linked_fallback_reason:
        metadata?.linkedFallback === true && metadata?.linkedFallbackReason
          ? metadata.linkedFallbackReason.slice(0, 200)
          : undefined,
      compile_ms: timing?.compileMs !== undefined ? Math.round(timing.compileMs) : undefined,
      exec_ms: timing?.execMs !== undefined ? Math.round(timing.execMs) : undefined,
      scope: scopeInfo?.scope ?? "standard",
      scope_official: scopeInfo?.official ?? true,
      scope_reason: scopeInfo?.reason,
      strict: scopeInfo?.strict ?? "both",
      retried: retryInfo?.retried || undefined,
      retry_count: retryInfo?.retryCount || undefined,
    });
    fdWrite(jsonlFd, entry + "\n");
    canonicalRowCounts.set(file, (canonicalRowCounts.get(file) ?? 0) + 1);
    summary.total++;
    summary[status as keyof typeof summary]++;

    if (errorCategory) {
      errorCategoryCounts[errorCategory] = (errorCategoryCounts[errorCategory] || 0) + 1;
    }
    if (status === "skip" && error) {
      skipReasonCounts[error] = (skipReasonCounts[error] || 0) + 1;
    }

    flushCount++;
    if (flushCount % 50 === 0) {
      try {
        fsyncSync(jsonlFd);
      } catch {}
    }

    if (status !== "pass") {
      throw new ConformanceError(status, error || status);
    }
  };

  const listCounts = (title: string, counts: Record<string, number>) => {
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    if (entries.length > 0) console.log(`\n${title}:`);
    for (const [name, count] of entries) console.log(`  ${name}: ${count}`);
  };

  return {
    path,
    record,
    /** How many rows the tests at `paths` have. */
    rowCount: (paths: readonly string[]) => paths.reduce((sum, file) => sum + (canonicalRowCounts.get(file) ?? 0), 0),
    logSummary(chunk: string) {
      listCounts("Error categories", errorCategoryCounts);
      listCounts("Unsupported features (skipped)", skipReasonCounts);
      console.log(
        `\nTest262 chunk ${chunk}: ${summary.total} total — ${summary.pass} pass, ${summary.fail} fail, ${summary.compile_error} CE, ${summary.skip} skip`,
      );
    },
    close: () => closeSync(jsonlFd),
  };
}
