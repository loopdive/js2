// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// oracle-version-exempt: moved from tests/test262-shared.ts unchanged, so that a run can record two targets (#9668).
/** What a Test262 shard writes down: one JSONL row per test, and the counts of its log. One recorder per target. */
import { closeSync, fsyncSync, mkdirSync, openSync, writeSync as fdWrite } from "fs";
import { join } from "path";
import { TEST262_REQUESTED_COMPILER } from "../scripts/test262-compiler-path.mjs";
import { normalizeErrorSignature } from "./test262-error-signature.js";
import { ORACLE_VERSION } from "./test262-oracle-version.js";
import { classifyError, type Test262Scope } from "./test262-runner.js";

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
  reachedTest?: boolean;
  // (#7354 U) The functions whose body is the run-time abort (`src/ir/control-flow/abort-bodies.ts`).
  abortBodies?: readonly { readonly name: string; readonly line: number; readonly detail: string }[];
  // (#8657) A sampled file only: whether the Prepared self-checks ran on it.
  preparedSelfChecks?: boolean;
};

type Test262RowCounts = Record<"total" | "pass" | "fail" | "compile_error" | "compile_timeout" | "skip", number>;

/** The rows of one target, in `benchmarks/results/<prefix>-results-<run>.jsonl`. Each chunk appends to its own file. */
export function createTest262Recorder(prefix: string) {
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
    const errorCategory = status === "fail" || status === "compile_error" ? classifyError(error) : undefined;

    const entry = JSON.stringify({
      timestamp: new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" }),
      // #2096: oracle identity. Every row carries the version of the verdict
      // logic that produced its status so diff-test262 can refuse cross-version
      // comparisons (which would read oracle skew as regressions). Bump in
      // tests/test262-oracle-version.ts when the oracle tightens (e.g. #1945).
      oracle_version: ORACLE_VERSION,
      ...TEST262_REQUESTED_COMPILER,
      compilerAttempts: metadata?.compilerAttempts ?? 0,
      compilerPathVerified: metadata?.compilerPathVerified === true,
      executionCompilerPath: metadata?.compilerPathVerified === true ? "ir" : "unknown",
      preparedExecutionReport: metadata?.preparedExecutionReport,
      frontendPathVerified: metadata?.frontendPathVerified === true,
      preparedFrontendReport: metadata?.preparedFrontendReport,
      compilerPathFailureKind: metadata?.compilerPathFailureKind,
      // Constants of the row format: baselines and the comparisons with them hold older rows that differ in both.
      oracle_lane: "honest",
      semantic_providers: "auto",
      file,
      category,
      status,
      error: error || undefined,
      error_category: errorCategory,
      error_signature: normalizeErrorSignature(status, errorCategory, error),
      imports: metadata?.imports && metadata.imports.length > 0 ? metadata.imports : undefined,
      host_import_leak_class: metadata?.hostImportLeakClass,
      reached_test: metadata?.reachedTest ?? false,
      // (#8657) A sampled file only: whether the Prepared self-checks ran on it.
      prepared_self_checks: metadata?.preparedSelfChecks,
      // (#7354 U) The functions whose body is the run-time abort, with their refusal.
      abort_bodies: metadata?.abortBodies?.map((row) => `${row.name} (L${row.line}): ${row.detail}`),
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
