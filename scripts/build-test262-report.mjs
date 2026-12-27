#!/usr/bin/env node

import {
  parseTest262CompilerPath,
  requireTest262CompilerPath,
  summarizeTest262CompilerPaths,
} from "./test262-compiler-path.mjs";
import { createCounts } from "./lib/test262-counts.mjs";
import { buildRootCauseMap, loadFileEditions, rootCauseLines } from "./lib/test262-root-cause-map.mjs";
import { createReadStream, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// (#2871 follow-up) Per-file ES-edition index written by
// scripts/generate-editions.ts. Read here so every standalone root-cause bucket
// carries a per-edition count breakdown — without it the report page's edition
// slider has nothing to filter the standalone view by (it ships no per-file
// JSONL, so the page cannot classify those failures itself).
// Resolved against the repo, not the cwd: CI runs this from several working
// directories, and a silently-missing index would just drop the breakdown.
const DEFAULT_FILE_EDITIONS = join(
  REPO_ROOT,
  "website",
  "public",
  "benchmarks",
  "results",
  "test262-file-editions.json",
);

function parseArgs(argv) {
  const args = {
    input: "",
    output: "",
    includeProposals: false,
    baselineSha: "",
    baselineGeneratedAt: "",
    target: "",
    compilerPath: undefined,
    maxUnclassifiedRootCauses: undefined,
    fileEditions: DEFAULT_FILE_EDITIONS,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input") {
      args.input = argv[++i] || "";
    } else if (arg === "--output") {
      args.output = argv[++i] || "";
    } else if (arg === "--include-proposals") {
      args.includeProposals = true;
    } else if (arg === "--baseline-sha") {
      args.baselineSha = argv[++i] || "";
    } else if (arg === "--baseline-generated-at") {
      args.baselineGeneratedAt = argv[++i] || "";
    } else if (arg === "--compiler-path") {
      const value = argv[++i];
      if (!value) throw new Error("--compiler-path requires legacy or ir");
      args.compilerPath = parseTest262CompilerPath(value);
    } else if (arg === "--eval-engine") {
      args.evalEngine = argv[++i];
      if (!["quickjs", "interpreter"].includes(args.evalEngine)) throw new Error("Invalid requested eval engine");
    } else if (arg === "--target") {
      args.target = argv[++i] || "";
    } else if (arg === "--file-editions") {
      args.fileEditions = argv[++i] || "";
    } else if (arg === "--max-unclassified-root-causes") {
      const raw = argv[++i] || "";
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        console.error(`Invalid --max-unclassified-root-causes value: ${raw}`);
        process.exit(1);
      }
      args.maxUnclassifiedRootCauses = parsed;
    }
  }

  if (!args.input || !args.output) {
    console.error(
      "Usage: node scripts/build-test262-report.mjs --input <results.jsonl> --output <report.json> [--include-proposals] [--target standalone|linear|native] [--file-editions <file-editions.json>] [--max-unclassified-root-causes N]",
    );
    process.exit(1);
  }

  return args;
}

/** The lanes whose programs run without a JavaScript host: WasmGC (`standalone`), linear memory and native ones. */
const isHostFree = (target) => ["standalone", "linear", "native"].includes(target);

function buildSummary(counter, target) {
  const hostFreePass = counter.host_free_pass ?? 0;
  return {
    total: counter.total,
    pass: counter.pass,
    fail: counter.fail,
    compile_error: counter.compile_error,
    compile_timeout: counter.compile_timeout,
    skip: counter.skip,
    compilable: counter.pass + counter.fail,
    host_free_pass: hostFreePass,
    // Raw host-satisfied passes have no standalone meaning and are omitted.
    ...(isHostFree(target) ? {} : { leaky_pass: (counter.pass ?? 0) - hostFreePass }),
    ir_only_pass: counter.ir_only_pass ?? 0,
    ir_measured: counter.ir_measured ?? 0,
    // Separate percentage: fallback-free passes over ALL tests, not over
    // measured rows, so it reads against the same denominator as `pass`.
    ir_only_pass_pct: counter.total > 0 ? Math.round(((counter.ir_only_pass ?? 0) / counter.total) * 1000) / 10 : 0,
    stale: 0,
  };
}

function inferTarget(args) {
  if (args.target) return args.target;
  return `${args.input} ${args.output}`.includes("standalone") ? "standalone" : "gc";
}

function normalizeStandaloneVerdict(record, target) {
  if (!isHostFree(target) || record.status !== "pass") return record;
  const imports = Array.isArray(record.imports) ? record.imports : [];
  if (imports.length === 0 && !record.host_import_leak_class) return record;

  const leaked = imports.length > 0 ? imports.join(", ") : record.host_import_leak_class;
  const error = `${target} target emitted host imports: ${leaked} (#2961)`;
  return {
    ...record,
    status: "compile_error",
    error,
    error_category: "host_import_leak",
    error_signature: `host_import_leak:${error}`,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const target = inferTarget(args);
  if (args.compilerPath !== undefined) requireTest262CompilerPath(args.compilerPath);
  const compilerPathRows = [];

  const statuses = createCounts();
  const officialStatuses = createCounts();
  const strictCounts = createCounts();
  const categories = new Map();
  // Fallback reason code → { tests, units, passing_tests } across every row.
  const irFallbackCodes = new Map();
  const errorCategories = new Map();
  const skipReasons = new Map();
  // #1853 — hard-error stability bucket (malformed_wasm / missing_test_export),
  // aggregated separately from coverage so it can be gated as a regression.
  const hardErrors = new Map();
  const scopeCounts = new Map([
    ["standard", createCounts()],
    ["annex_b", createCounts()],
    ["proposal", createCounts()],
    ["staging", createCounts()],
    ["intl", createCounts()],
  ]);
  const rootCauseRecords = [];
  // #2096: capture the oracle_version stamped on the result rows so the
  // merged report carries the same identity. If rows disagree (a merge of
  // shards produced under different oracles) we keep the LOWEST seen and flag
  // it as mixed — a mixed report should never be promoted to a baseline.
  let semanticProviders;
  let oracleVersion;
  let oracleVersionMixed = false;

  // (#2913) Dedup duplicate result rows by `file` BEFORE counting. The merged
  // JSONL can carry >1 row per test (the poison/flake retry path recording both
  // the original and the retry, or a shard artifact concatenated twice), and the
  // counters below run per-record — so a duplicated file double-counts into both
  // numerator and denominator and, when the two rows disagree (e.g.
  // compile_error vs fail), makes the headline pass rate non-deterministic.
  // Keep exactly one row per file using a deterministic WORST-status precedence
  // (compile_error > fail > timeout/crash > pass > skip), so the report is stable
  // regardless of retry timing / row order.
  const STATUS_PRECEDENCE = {
    compile_error: 6,
    fail: 5,
    timeout: 4,
    crash: 4,
    pass: 3,
    skip: 2,
  };
  const statusRank = (s) => STATUS_PRECEDENCE[s] ?? 1;
  const recordsByFile = new Map();
  let dedupDropped = 0;

  const rl = createInterface({
    input: createReadStream(args.input),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    const record = JSON.parse(line);
    compilerPathRows.push({
      file: record.file,
      compilerPath: record.compilerPath,
      executionCompilerPath: record.executionCompilerPath,
      compilerPathVerified: record.compilerPathVerified,
      configuredCompilerPath: record.configuredCompilerPath,
      status: record.status,
      compilerAttempts: record.compilerAttempts,
      preparedExecutionReport: record.preparedExecutionReport,
      frontendPathVerified: record.frontendPathVerified,
      preparedFrontendReport: record.preparedFrontendReport,
      compilerPathFailureKind: record.compilerPathFailureKind,
    });
    // (#6979) Rows from the removed host-assisted control lane cannot be merged.
    const rowProviders = record.semantic_providers ?? "auto";
    if (rowProviders !== "auto") {
      throw new Error(`Cannot merge test262 rows from the removed semantic-provider lane ${rowProviders}`);
    }
    semanticProviders = rowProviders;
    if (typeof record.oracle_version === "number") {
      if (oracleVersion === undefined) {
        oracleVersion = record.oracle_version;
      } else if (oracleVersion !== record.oracle_version) {
        oracleVersionMixed = true;
        oracleVersion = Math.min(oracleVersion, record.oracle_version);
      }
    }
    // Dedup rows that carry a `file` key (every test row does). A row without a
    // file is unexpected here but is passed through uncounted-dedup as its own
    // key so nothing is silently dropped.
    const dedupKey = record.file ?? `__nofile_${recordsByFile.size}`;
    const prior = recordsByFile.get(dedupKey);
    if (prior === undefined) {
      recordsByFile.set(dedupKey, record);
    } else {
      dedupDropped++;
      // Worst-status wins; on a tie keep the later row (last-write-wins) for
      // determinism against a fixed input ordering.
      if (statusRank(record.status) >= statusRank(prior.status)) {
        recordsByFile.set(dedupKey, record);
      }
    }
  }

  if (dedupDropped > 0) {
    console.warn(
      `[build-test262-report] #2913: dropped ${dedupDropped} duplicate result row(s); counting ${recordsByFile.size} distinct file(s).`,
    );
  }

  const normalizedCompilerCases = [];
  for (const rawRecord of recordsByFile.values()) {
    // Defense in depth for old JSONL or alternate runners: a host-satisfied
    // result can never contribute a standalone pass, even if it arrived with
    // the legacy `status: "pass"` verdict.
    const record = normalizeStandaloneVerdict(rawRecord, target);
    normalizedCompilerCases.push(record);
    const status = record.status;
    const scope = record.scope ?? "standard";
    const scopeOfficial = record.scope_official ?? scope !== "proposal";
    const strict = record.strict ?? "both";
    const category = record.category ?? "unknown";

    // (#2879) A pass is HOST-FREE iff it emitted no host runtime import. The
    // worker records `host_import_leak_class` exactly when an `env::__*` import
    // leaked (verified equivalent to "no env:: import"); its absence on a pass
    // means the module ran without the JS host. Counted in parallel to status
    // so the honest standalone metric is available per scope/category.
    const hostFreePass = status === "pass" && !record.host_import_leak_class;
    // (#2939/#2940) Vacuity correction: `fail` rows whose harness-wrapper
    // callback never executed (previously-counted-as-pass before the in-runner
    // vacuity gate). Tallied separately so the report surfaces the integrity
    // correction ("N previously-counted passes are vacuous") without inflating
    // the genuine-fail bucket's interpretation.
    const isVacuous = record.vacuous === true;
    // Fallback-free pass: the compile's IR ledger shows zero legacy bodies.
    const irMeasured = typeof record.ir_units === "number";
    const irOnlyPass = status === "pass" && irMeasured && record.ir_legacy_units === 0;
    const bumpIr = (counter) => {
      if (irMeasured) counter.ir_measured = (counter.ir_measured ?? 0) + 1;
      if (irOnlyPass) counter.ir_only_pass = (counter.ir_only_pass ?? 0) + 1;
    };
    if (Array.isArray(record.ir_fallback_codes)) {
      for (const entry of record.ir_fallback_codes) {
        if (!entry || typeof entry.code !== "string") continue;
        const bucket = irFallbackCodes.get(entry.code) ?? { code: entry.code, tests: 0, units: 0, passing_tests: 0 };
        bucket.tests++;
        bucket.units += Number(entry.count) || 0;
        if (status === "pass") bucket.passing_tests++;
        irFallbackCodes.set(entry.code, bucket);
      }
    }

    statuses.total++;
    statuses[status] = (statuses[status] ?? 0) + 1;
    if (hostFreePass) statuses.host_free_pass = (statuses.host_free_pass ?? 0) + 1;
    bumpIr(statuses);
    if (isVacuous) statuses.vacuous = (statuses.vacuous ?? 0) + 1;

    if (!scopeCounts.has(scope)) scopeCounts.set(scope, createCounts());
    const scopeCounter = scopeCounts.get(scope);
    scopeCounter.total++;
    scopeCounter[status] = (scopeCounter[status] ?? 0) + 1;
    if (hostFreePass) scopeCounter.host_free_pass = (scopeCounter.host_free_pass ?? 0) + 1;
    bumpIr(scopeCounter);

    if (scopeOfficial) {
      officialStatuses.total++;
      officialStatuses[status] = (officialStatuses[status] ?? 0) + 1;
      if (hostFreePass) officialStatuses.host_free_pass = (officialStatuses.host_free_pass ?? 0) + 1;
      bumpIr(officialStatuses);
      if (strict !== "no") {
        strictCounts.total++;
        strictCounts[status] = (strictCounts[status] ?? 0) + 1;
        if (hostFreePass) strictCounts.host_free_pass = (strictCounts.host_free_pass ?? 0) + 1;
        bumpIr(strictCounts);
      }
    }

    if (!categories.has(category)) categories.set(category, createCounts());
    const categoryCounter = categories.get(category);
    categoryCounter.total++;
    categoryCounter[status] = (categoryCounter[status] ?? 0) + 1;
    if (hostFreePass) categoryCounter.host_free_pass = (categoryCounter.host_free_pass ?? 0) + 1;
    bumpIr(categoryCounter);

    if (record.error_category) {
      errorCategories.set(record.error_category, (errorCategories.get(record.error_category) ?? 0) + 1);
    }
    // #1853 — count hard errors (malformed Wasm / missing test export) into the
    // stability bucket. `hard_error_kind` is set by the runner only where the
    // outcome is unambiguously a compiler bug, never for unsupported-feature.
    if (record.hard_error_kind) {
      hardErrors.set(record.hard_error_kind, (hardErrors.get(record.hard_error_kind) ?? 0) + 1);
    }
    if (status === "skip" && record.error) {
      skipReasons.set(record.error, (skipReasons.get(record.error) ?? 0) + 1);
    }
    if (isHostFree(target) && status !== "pass" && status !== "skip") {
      rootCauseRecords.push(record);
    }
  }

  // #106 — split totals by ECMAScript-current-standard vs proposals.
  // The headline `summary` already tracks current-standard tests only
  // (standard + annex_b); proposals, staging and ECMA-402 are surfaced
  // separately via `full_summary` and their `scope_summaries` entries.
  // Add a `summary.by_category` map so clients (statusline, landing-page
  // toggle) can read both numbers from a single field without reaching
  // into multiple top-level objects.
  const standardSummary = buildSummary(scopeCounts.get("standard") ?? createCounts(), target);
  const annexBSummary = buildSummary(scopeCounts.get("annex_b") ?? createCounts(), target);
  const proposalSummary = buildSummary(scopeCounts.get("proposal") ?? createCounts(), target);
  const officialSummaryBuilt = buildSummary(officialStatuses, target);
  const fullSummaryBuilt = buildSummary(statuses, target);

  // Preserve every input row's route contradictions, but count completed cases
  // from the same worst-status, normalized per-file population as the report.
  const pathHistory = summarizeTest262CompilerPaths(compilerPathRows, args.compilerPath);
  const caseIdentity = summarizeTest262CompilerPaths(normalizedCompilerCases, args.compilerPath);
  const allExecutionsVerified = pathHistory.compilerPathVerified && caseIdentity.compilerPathVerified;
  const report = {
    ...caseIdentity,
    compilerPath: pathHistory.compilerPath,
    configuredCompilerPath: pathHistory.configuredCompilerPath,
    compilerPathVerified: allExecutionsVerified,
    executionCompilerPath: allExecutionsVerified ? "ir" : "unknown",
    measurementState: pathHistory.measurementState === "unavailable" ? "unavailable" : caseIdentity.measurementState,
    timestamp: new Date().toISOString(),
    baseline_generated_at: args.baselineGeneratedAt || new Date().toISOString(),
    baseline_sha: args.baselineSha || "",
    // #2096: oracle identity for the merged report. Carried so diff-test262
    // can refuse cross-version comparisons. `oracle_version_mixed` flags a
    // report assembled from shards run under different oracles — never promote
    // such a report to a baseline.
    oracle_version: oracleVersion ?? null,
    ...(oracleVersionMixed ? { oracle_version_mixed: true } : {}),
    mode: {
      target,
      semantic_providers: semanticProviders ?? "auto",
      ...(args.evalEngine ? { eval_engine_requested: args.evalEngine } : {}),
      ...(args.compilerPath === "ir" ? { runtime_eval_provider: "unsupported-strict-native" } : {}),
      include_proposals: args.includeProposals ? 1 : 0,
      label: args.includeProposals ? "official test262 + proposals" : "official test262 (default scope)",
    },
    summary: {
      ...officialSummaryBuilt,
      by_category: {
        standard: { ...standardSummary, label: "ECMAScript current standard" },
        annex_b: { ...annexBSummary, label: "Annex B (legacy web compat)" },
        proposal: { ...proposalSummary, label: "TC39 proposals" },
        staging: { ...buildSummary(scopeCounts.get("staging"), target), label: "test262 staging" },
        intl: { ...buildSummary(scopeCounts.get("intl"), target), label: "ECMA-402 (Intl)" },
        official: { ...officialSummaryBuilt, label: "standard + annex_b (default)" },
        full: { ...fullSummaryBuilt, label: "all of test262" },
      },
    },
    official_summary: officialSummaryBuilt,
    full_summary: fullSummaryBuilt,
    strict_summary: buildSummary(strictCounts, target),
    // The IR-path backlog, ranked: every fallback reason with the number of
    // tests (and terminal units) that still take a legacy body for it.
    ir_fallback_codes: [...irFallbackCodes.values()].sort((a, b) => b.tests - a.tests || a.code.localeCompare(b.code)),
    scope_summaries: Object.fromEntries(
      [...scopeCounts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, counter]) => [name, buildSummary(counter, target)]),
    ),
    categories: [...categories.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, counter]) => ({
        // `name` retained for backward compatibility with existing
        // landing-page reader (`report.categories[i].name`); `path`
        // is the canonical field per the #1201 spec.
        name,
        path: name,
        ...counter,
      })),
    error_categories: Object.fromEntries([...errorCategories.entries()].sort(([a], [b]) => a.localeCompare(b))),
    // #1853 — hard-error stability bucket, surfaced separately from coverage and
    // gated by scripts/check-test262-hard-errors.mjs against a committed baseline.
    hard_errors: Object.fromEntries([...hardErrors.entries()].sort(([a], [b]) => a.localeCompare(b))),
    skip_reasons: Object.fromEntries([...skipReasons.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };

  if (isHostFree(target)) {
    report.root_cause_map = buildRootCauseMap(rootCauseRecords, {
      target,
      compilerPath: report.compilerPath,
      maxUnclassified: args.maxUnclassifiedRootCauses,
      fileEditions: loadFileEditions(args.fileEditions),
    });
    if (report.compilerPath === "ir")
      console.log(["Failures by cause:", ...rootCauseLines(report.root_cause_map)].join("\n"));
  }

  writeFileSync(args.output, JSON.stringify(report, null, 2));

  if (
    isHostFree(target) &&
    args.maxUnclassifiedRootCauses !== undefined &&
    report.root_cause_map.unclassified.count > args.maxUnclassifiedRootCauses
  ) {
    console.error(
      `Standalone root-cause map has ${report.root_cause_map.unclassified.count} unclassified failures; threshold is ${args.maxUnclassifiedRootCauses}.`,
    );
    process.exitCode = 1;
  }

  // #1201 — also write a standalone categories file at
  // `<output-dir>/test262-categories.json` for clients that only need
  // the per-path breakdown (e.g. landing-page feature-row hydration,
  // the categorical table in report.html). Smaller than the full
  // report and avoids the indirection of "fetch report.json then read
  // .categories". Same schema as `report.categories`.
  const outputDir = args.output.replace(/[^/\\]+$/, "");
  const categoryPrefix = isHostFree(target) ? "test262-standalone" : "test262";
  const categoriesFile = `${categoryPrefix}${report.compilerPath === "ir" ? "-ir" : ""}-categories.json`;
  const categoriesPath = outputDir + categoriesFile;
  const categoriesPayload = {
    compilerPath: report.compilerPath,
    compilerPathVerified: report.compilerPathVerified,
    executionCompilerPath: report.executionCompilerPath,
    configuredCompilerPath: report.configuredCompilerPath,
    ...(report.requestedCompilerPath === undefined ? {} : { requestedCompilerPath: report.requestedCompilerPath }),
    measurementState: report.measurementState,
    attemptedCases: report.attemptedCases,
    completedCases: report.completedCases,
    skippedCases: report.skippedCases,
    compileErrorCases: report.compileErrorCases,
    compileTimeoutCases: report.compileTimeoutCases,
    verifiedExecutionCases: report.verifiedExecutionCases,
    verifiedFrontendCases: report.verifiedFrontendCases,
    unverifiedExecutionCases: report.unverifiedExecutionCases,
    timestamp: report.timestamp,
    baseline_generated_at: report.baseline_generated_at,
    baseline_sha: report.baseline_sha,
    mode: report.mode,
    categories: report.categories,
  };
  writeFileSync(categoriesPath, JSON.stringify(categoriesPayload, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
