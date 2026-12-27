import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  requireTest262CompilerPath,
  summarizeTest262CompilerPaths,
  TEST262_REQUESTED_COMPILER,
} from "./test262-compiler-path.mjs";
import { test262ResultPrefix } from "./test262-lane.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("ir is the only compiler path and the default", () => {
  for (const raw of [undefined, "", "ir"]) assert.equal(requireTest262CompilerPath(raw), "ir");
  assert.throws(() => requireTest262CompilerPath("legacy"), /the only compiler path is ir/);
  assert.throws(() => requireTest262CompilerPath("IR"), /Invalid compiler path/);
  assert.throws(() => summarizeTest262CompilerPaths([{ status: "pass" }], "legacy"), /the only compiler path is ir/);
});

test("results are filed as those of the IR", () => {
  assert.equal(test262ResultPrefix(), "test262-standalone-ir");
  assert.equal(test262ResultPrefix("linear"), "test262-linear-ir");
});

test("caller supplied verified flags do not admit IR numbers", () => {
  assert.throws(() => summarizeTest262CompilerPaths([{ compilerPath: "ir", compilerPathVerified: true }]));
  assert.throws(() => summarizeTest262CompilerPaths([{ compilerPath: "legacy", executionCompilerPath: "ir" }]));
  assert.throws(() => summarizeTest262CompilerPaths([{ executionCompilerPath: "garbage" }]));
});

test("mixed old and labelled rows stay mixed even when a duplicate would hide history", () => {
  const identity = summarizeTest262CompilerPaths([{ file: "x" }, { file: "x", compilerPath: "legacy" }]);
  assert.equal(identity.compilerPath, "mixed");
  assert.equal(identity.compilerPathVerified, false);
});

test("the real report builder preserves historical numbers as path unknown", () => {
  const directory = mkdtempSync(join(tmpdir(), "test262-path-report-"));
  try {
    const input = join(directory, "rows.jsonl");
    const output = join(directory, "report.json");
    writeFileSync(
      input,
      JSON.stringify({ file: "language/x.js", status: "pass", category: "language", scope: "standard" }) + "\n",
    );
    const child = spawnSync(
      process.execPath,
      [join(root, "scripts/build-test262-report.mjs"), "--input", input, "--output", output, "--target", "standalone"],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    const data = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(data.summary.pass, 1);
    assert.equal(data.summary.total, 1);
    assert.equal(data.compilerPath, "unknown");
    assert.equal(data.compilerPathVerified, false);
    const categories = JSON.parse(readFileSync(join(directory, "test262-standalone-categories.json"), "utf8"));
    assert.equal(categories.compilerPath, data.compilerPath);
    assert.equal(categories.compilerPathVerified, false);
    assert.equal(categories.executionCompilerPath, "unknown");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("historical unavailable artifacts remain historical and unscored", () => {
  for (const name of ["test262-ir-status.json", "test262-standalone-ir-status.json"]) {
    const status = JSON.parse(readFileSync(join(root, "benchmarks/results", name), "utf8"));
    assert.equal(status.state, "unavailable");
    assert.equal(status.compilerPathVerified, false);
    assert.equal(Object.hasOwn(status, "summary"), false);
  }
});

const proof = {
  schema: "test262-prepared-execution-report-v1",
  jobId: 3,
  workerPid: 7,
  backend: "wasmgc",
  target: "standalone",
  sourceSha256: "0".repeat(64),
  binaryBytes: 42,
  emittedUnits: 1,
};
test("measured all-fail IR keeps the requested denominator without invented execution", () => {
  const data = summarizeTest262CompilerPaths(
    [
      { compilerPath: "ir", status: "compile_error", compilerAttempts: 1, executionCompilerPath: "unknown" },
      { compilerPath: "ir", status: "compile_error", compilerAttempts: 1, executionCompilerPath: "unknown" },
    ],
    "ir",
  );
  assert.equal(data.measurementState, "measured");
  assert.equal(data.completedCases, 2);
  assert.equal(data.attemptedCases, 2);
  assert.equal(data.compileErrorCases, 2);
  assert.equal(data.verifiedExecutionCases, 0);
  assert.equal(data.unverifiedExecutionCases, 2);
  assert.equal(data.compilerPathVerified, false);
  assert.equal(data.executionCompilerPath, "unknown");
});
test("mixed skip, compilation refusal and verified execution have consistent independent denominators", () => {
  const data = summarizeTest262CompilerPaths(
    [
      { compilerPath: "ir", status: "skip" },
      { compilerPath: "ir", status: "compile_error", compilerAttempts: 1 },
      {
        compilerPath: "ir",
        status: "pass",
        compilerAttempts: 2,
        compilerPathVerified: true,
        executionCompilerPath: "ir",
        preparedExecutionReport: proof,
      },
    ],
    "ir",
  );
  assert.equal(data.attemptedCases, 3);
  assert.equal(data.completedCases, 3);
  assert.equal(data.skippedCases, 1);
  assert.equal(data.verifiedExecutionCases, 1);
  assert.equal(data.unverifiedExecutionCases, 1);
  assert.equal(data.compilerPathVerified, false);
});
test("a program without a statement is a verified execution, units without sections are not", () => {
  const row = {
    file: "staging/empty.js",
    compilerPath: "ir",
    status: "pass",
    compilerAttempts: 1,
    compilerPathVerified: true,
    executionCompilerPath: "ir",
  };
  const summarize = (units) =>
    summarizeTest262CompilerPaths([{ ...row, preparedExecutionReport: { ...proof, ...units } }], "ir");
  assert.equal(summarize({ emittedUnits: 0, binaryBytes: 8 }).verifiedExecutionCases, 1);
  for (const units of [
    { emittedUnits: 0, binaryBytes: 42 },
    { emittedUnits: 1, binaryBytes: 8 },
    { emittedUnits: undefined, binaryBytes: 8 },
  ])
    assert.throws(() => summarize(units), /execution report: staging\/empty\.js/);
});
test("infrastructure failure is unavailable rather than a uniform compiler-refusal measurement", () => {
  const data = summarizeTest262CompilerPaths(
    [{ compilerPath: "ir", status: "compile_error", compilerAttempts: 1, compilerPathFailureKind: "transport" }],
    "ir",
  );
  assert.equal(data.measurementState, "unavailable");
});
test("report builder carries actual requested-attempt counters through full and category outputs", () => {
  const directory = mkdtempSync(join(tmpdir(), "test262-ir-report-"));
  try {
    const input = join(directory, "rows.jsonl"),
      output = join(directory, "report.json");
    writeFileSync(
      input,
      JSON.stringify({
        file: "language/x.js",
        status: "compile_error",
        category: "language",
        scope: "standard",
        compilerPath: "ir",
        compilerAttempts: 1,
        executionCompilerPath: "unknown",
        error: "Prepared IR: unsupported original source",
      }) + "\n",
    );
    const child = spawnSync(
      process.execPath,
      [
        join(root, "scripts/build-test262-report.mjs"),
        "--input",
        input,
        "--output",
        output,
        "--target",
        "standalone",
        "--compiler-path",
        "ir",
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    const data = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(data.summary.compile_error, 1);
    assert.equal(data.compilerPath, "ir");
    assert.equal(data.measurementState, "measured");
    assert.equal(data.attemptedCases, 1);
    assert.equal(data.verifiedExecutionCases, 0);
    assert.equal(data.unverifiedExecutionCases, 1);
    const categories = JSON.parse(readFileSync(join(directory, "test262-standalone-ir-categories.json"), "utf8"));
    assert.equal(categories.measurementState, "measured");
    assert.equal(categories.compileErrorCases, 1);
    // The IR view's strict-mode figure reads this, exactly as the regular view does.
    assert.equal(data.strict_summary.total, 1);
    assert.equal(data.strict_summary.pass, 0);
    assert.equal(data.strict_summary.compile_error, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the edition history generator the IR measurement reuses emits one unlabelled snapshot", () => {
  const directory = mkdtempSync(join(tmpdir(), "test262-ir-editions-"));
  try {
    const editions = join(directory, "test262-editions.json");
    writeFileSync(editions, JSON.stringify([{ edition: "ES5", pass: 1, fail: 1, ce: 0, skip: 0, total: 2, pct: 50 }]));
    const child = spawnSync(
      process.execPath,
      [
        join(root, "scripts/append-run-history.mjs"),
        "--runs-dir",
        join(directory, "runs"),
        "--standalone-editions",
        editions,
        "--sha",
        "0123456789abcdef",
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    const history = JSON.parse(readFileSync(join(directory, "runs/standalone-editions-index.json"), "utf8"));
    // Bare arrays: the IR measurement job wraps them in its own identity before publishing.
    assert.equal(history.length, 1);
    assert.equal(history[0].gitHash, "01234567");
    assert.deepEqual(history[0].editions, [{ edition: "ES5", pass: 1, total: 2 }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// These reporting controls use serialized observations; they grant no compiler
// or runtime ownership and do not count as a Test262 corpus execution.
const frontendProof = {
  schema: "test262-prepared-frontend-report-v1",
  requestVersion: 1,
  jobId: 4,
  workerPid: 7,
  backend: "wasmgc",
  target: "standalone",
  sourceSha256: "0".repeat(64),
  sources: [{ file: "test.js", sourceSha256: "0".repeat(64) }],
  phase: "syntax",
  expectedPhase: "parse",
  errorType: "SyntaxError",
  diagnostics: [{ severity: "error", code: "syntax", message: "actual grammar rejection" }],
};
test("verified frontend negatives remain distinct from executed IR cases", () => {
  const row = {
    compilerPath: "ir",
    executionCompilerPath: "unknown",
    status: "pass",
    compilerAttempts: 1,
    frontendPathVerified: true,
    preparedFrontendReport: frontendProof,
  };
  const summary = summarizeTest262CompilerPaths([row], "ir");
  assert.equal(summary.verifiedFrontendCases, 1);
  assert.equal(summary.verifiedExecutionCases, 0);
  assert.equal(summary.unverifiedExecutionCases, 1);
  assert.equal(summary.compilerPathVerified, false);
  assert.equal(summary.executionCompilerPath, "unknown");
  assert.equal(summary.measurementState, "measured");
});
test("frontend flags alone, and mismatched phases cannot admit a negative pass", () => {
  const row = { compilerPath: "ir", status: "pass", frontendPathVerified: true };
  assert.throws(() => summarizeTest262CompilerPaths([row], "ir"));
  for (const override of [
    { phase: "syntax", expectedPhase: "early" },
    { expectedPhase: "resolution" },
    { diagnostics: [] },
  ]) {
    assert.throws(() =>
      summarizeTest262CompilerPaths([{ ...row, preparedFrontendReport: { ...frontendProof, ...override } }], "ir"),
    );
  }
});

test("an early SyntaxError satisfies a parse negative, and a link error a resolution negative", () => {
  const row = { compilerPath: "ir", status: "pass", compilerAttempts: 1, frontendPathVerified: true };
  const proofs = [{ phase: "early" }, { phase: "resolution", expectedPhase: "resolution" }];
  const rows = proofs.map((proof) => ({ ...row, preparedFrontendReport: { ...frontendProof, ...proof } }));
  const summary = summarizeTest262CompilerPaths(rows, "ir");
  assert.equal(summary.verifiedFrontendCases, 2);
  assert.equal(summary.verifiedExecutionCases, 0);
});

test("generated IR request metadata roundtrips as configuration without execution credit", () => {
  const summary = summarizeTest262CompilerPaths(
    [{ ...TEST262_REQUESTED_COMPILER, status: "compile_error", compilerAttempts: 1 }],
    "ir",
  );
  assert.equal(summary.configuredCompilerPath, "ir");
  assert.equal(summary.measurementState, "measured");
  assert.equal(summary.compilerPathVerified, false);
  assert.equal(summary.verifiedExecutionCases, 0);
});

test("duplicate frontend reporting rows do not inflate distinct-case denominators", () => {
  const directory = mkdtempSync(join(tmpdir(), "test262-ir-frontend-dedup-"));
  try {
    const input = join(directory, "rows.jsonl"),
      output = join(directory, "report.json");
    const row = {
      file: "language/negative.js",
      category: "language",
      scope: "standard",
      status: "pass",
      compilerPath: "ir",
      executionCompilerPath: "unknown",
      compilerAttempts: 1,
      frontendPathVerified: true,
      preparedFrontendReport: frontendProof,
    };
    writeFileSync(input, [row, row].map((value) => JSON.stringify(value)).join("\n") + "\n");
    const child = spawnSync(
      process.execPath,
      [
        join(root, "scripts/build-test262-report.mjs"),
        "--input",
        input,
        "--output",
        output,
        "--target",
        "standalone",
        "--compiler-path",
        "ir",
      ],
      { encoding: "utf8" },
    );
    assert.equal(child.status, 0, child.stderr);
    const report = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(report.summary.total, 1);
    assert.equal(report.completedCases, 1);
    assert.equal(report.attemptedCases, 1);
    assert.equal(report.verifiedFrontendCases, 1);
    assert.equal(report.verifiedExecutionCases, 0);
    assert.equal(report.compilerPathVerified, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
