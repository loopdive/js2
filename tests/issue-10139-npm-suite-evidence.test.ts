// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { upstreamSuiteEvidence, withTestAccounting } from "../scripts/lib/npm-compat-playground.mjs";
import { summarizeUpstreamRuns } from "./dogfood/upstream-suite-runner.mjs";

const pin = {
  repo: "https://github.com/original/package",
  tag: "v3",
  commit: "abc123",
  registrationSites: 2,
  selectedRegistrationSites: 1,
};
const file = "unit/a file.js";
const names = ["a", "b", "c", "native failure"];

function fixture(statuses = [true, true, true, false]) {
  return summarizeUpstreamRuns({
    name: "fixture",
    pin,
    testFiles: [file, "unit/deferred.js"],
    selectedFiles: [file],
    runs: [
      {
        file,
        result: {
          native: { count: 4, names, statuses: [true, true, true, false], errors: ["", "", "", "native error"] },
          compile: { success: true, validates: true, durationMs: 3, binaryBytes: 12 },
          wasm: { names, statuses, errors: [] },
        },
      },
    ],
  });
}

describe("npm upstream test evidence", () => {
  it("uses the same pinned runner for expanded cases and source links", () => {
    const { tests, playground } = upstreamSuiteEvidence(fixture(), "Test suite", 3995);
    expect(tests).toMatchObject({
      passed: 3,
      total: 3,
      passRatePct: 100,
      executed: 3,
      admitted: 4,
      registrationSites: 2,
      harnessIncompatible: 1,
      unavailableInfra: 1,
      filesWithoutResult: 0,
      sourceIssue: 3995,
      upstreamPin: { commit: "abc123" },
    });
    expect(playground?.summary).toEqual({ pass: 3, fail: 0, skip: 0, compile_error: 0, total: 3 });
    expect(playground?.files).toMatchObject([
      {
        path: file,
        passed: 3,
        total: 3,
        sourceUrl: "https://raw.githubusercontent.com/original/package/abc123/unit/a%20file.js",
      },
      { path: "unit/deferred.js", status: "skip" },
    ]);
  });
  it("retains the native denominator for a suite with no registration-site inventory", () => {
    const report = fixture();
    const { tests } = upstreamSuiteEvidence(
      {
        ...report,
        upstreamSuite: { ...report.upstreamSuite, registrationSites: undefined },
        extraction: { ...report.extraction, filesWithoutResult: 8 },
        results: { ...report.results, executed: undefined },
        summary: { implementationInvalidTests: 2 },
      },
      "Unit tests",
      3977,
    );
    expect(tests).toMatchObject({
      upstreamTestsSeen: 4,
      executed: null,
      implementationInvalidTests: 2,
      filesWithoutResult: 8,
    });
  });
  it.each([
    ["validation-failed", true],
    ["compile-failed", false],
  ])("keeps a %s module visible without inventing calls", (status, success) => {
    const report = {
      upstreamSuite: { ...pin, testFilePaths: [file] },
      compile: { files: [{ file, success, validates: false }] },
      summary: { filesWithoutResult: 1 },
      results: {
        scored: 1,
        passed: 0,
        harnessIncompatible: 1,
        tests: [
          { file, name: "ok", status },
          { file, name: "native", status, nativeError: "bad fixture" },
        ],
      },
    };
    const { tests, playground } = upstreamSuiteEvidence(report, "Suite", 3995);
    expect(tests).toMatchObject({
      executed: null,
      passed: 0,
      passRatePct: 0,
      filesWithoutResult: 1,
      harnessIncompatible: 1,
    });
    expect(playground?.summary).toMatchObject({ compile_error: 1, total: 1 });
    const empty = upstreamSuiteEvidence(
      { ...report, results: { ...report.results, scored: 0, tests: report.results.tests.slice(1) } },
      "Suite",
      3995,
    );
    expect(empty.playground?.files[0].status).toBe("compile_error");
    expect(empty.playground?.summary.total).toBe(0);
    expect(empty.tests.passRatePct).toBeNull();
  });
  it("derives only measured percentages and preserves an explicit execution count", () => {
    expect(withTestAccounting({ passed: 2862, total: 2865 })).toMatchObject({ passRatePct: 99.9 });
    for (const input of [
      { passed: 1 },
      { passed: null, total: 1 },
      { passed: 2, total: 1 },
      { passed: 1, total: 1, status: "blocked" },
    ]) {
      expect(withTestAccounting(input)).not.toHaveProperty("passRatePct");
    }
    const { tests } = upstreamSuiteEvidence({ results: { passed: 1, scored: 3, executed: 2 } }, "Suite", 3995);
    expect(tests).toMatchObject({ passRatePct: 33.3, executed: 2 });
  });
});

it("preserves an execution timeout as a runtime failure", () => {
  const { playground } = upstreamSuiteEvidence(
    {
      upstreamSuite: { ...pin, testFilePaths: [file] },
      compile: { details: [{ file, success: false, validates: false, timeoutStage: "execution" }] },
      results: { passed: 0, scored: 1, tests: [{ file, name: "case", status: "runtime-failed" }] },
    },
    "Suite",
    3995,
  );
  expect(playground?.summary).toMatchObject({ pass: 0, total: 1, fail: 1, compile_error: 0 });
  expect(playground?.files[0].status).toBe("fail");
});

it("counts a failed callback as executed and leaves a missing callback unexecuted", () => {
  const report = fixture([true, false]);
  expect(report.results).toMatchObject({ passed: 1, scored: 3, executed: 2 });
  const { tests, playground } = upstreamSuiteEvidence(report, "Suite", 3995);
  expect(tests).toMatchObject({ passed: 1, total: 3, executed: 2, passRatePct: 33.3 });
  expect(playground?.summary).toMatchObject({ pass: 1, fail: 2, total: 3 });
});
