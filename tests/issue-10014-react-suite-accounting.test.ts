import { describe, expect, it } from "vitest";
// @ts-expect-error — the dogfood adapter has no declaration file
import { reactSuiteTests, summarizeReactPrograms } from "./dogfood/react-jest-suite.mjs";

const files = ["a.js", "b.js"];
const names = ["a.js > first", "a.js > [GATED, SHOULD FAIL] hidden", "b.js > second", "a.js > last", "b.js > native"];
const native = { count: 5, names, statuses: [true, true, true, true, false], errors: ["", "", "", "", "native"] };
const compiled = { success: true, validates: true, durationMs: 12, binaryBytes: 123 };
const complete = { ...native, statuses: [true, true, true, true, true], errors: [] };

function report(wasm: unknown, compile: object = compiled) {
  return summarizeReactPrograms({
    name: "react-dom@19.2.6",
    pin: {},
    selectedFiles: files,
    testFiles: files,
    programs: [{ file: "react-dom program 4", files, result: { native, compile, wasm } }],
  });
}

describe("React suite execution accounting", () => {
  it("keeps all native admissions when a grouped compile runs no callbacks", () => {
    const message = "<--- Last few GCs --->\nFATAL ERROR: JavaScript heap out of memory\nunique stack frame";
    const failed = report(null, { success: false, validates: false, errors: [{ message }] });
    expect(failed.results).toMatchObject({ passed: 0, scored: 3, executed: 0, failed: 3 });
    expect(reactSuiteTests(failed, 3982)).toMatchObject({
      total: 3,
      executed: 0,
      passed: 0,
      harnessIncompatible: 1,
      unavailableInfra: 0,
    });
    expect(failed.results.tests.map((test: { status: string }) => test.status)).toEqual([
      "compile-failed",
      "compile-failed",
      "compile-failed",
      "harness-incompatible",
    ]);
    for (const file of files) {
      expect(failed.results.tests.find((test: { file: string }) => test.file === file).compiledError).toContain(
        "JavaScript heap out of memory",
      );
    }
    expect(failed.compile.details[0].errors[0].message).toBe(message);
    expect(JSON.stringify(failed).match(/unique stack frame/g)).toHaveLength(1);
  });

  it("keeps a failed program in a mixed suite without attributing another program's results to it", () => {
    const failed = {
      success: false,
      validates: false,
      timedOut: true,
      timeoutStage: "compile",
      errors: [{ message: "compile timeout" }],
    };
    const mixed = summarizeReactPrograms({
      name: "react",
      pin: {},
      testFiles: files,
      selectedFiles: files,
      programs: [
        { file: "react program 1", files: ["a.js"], result: { native, compile: compiled, wasm: complete } },
        { file: "react program 2", files: ["b.js"], result: { native, compile: failed, wasm: null } },
      ],
    });
    expect(mixed.compile).toMatchObject({ modules: 2, validated: 1, succeeded: 1 });
    expect(reactSuiteTests(mixed, 3958)).toMatchObject({ passed: 2, total: 3, executed: 2 });
    expect(mixed.results.tests[2]).toMatchObject({
      status: "compile-failed",
      file: "b.js",
      compiledError: "compile timeout",
    });
  });

  it("counts failed assertions as executed and preserves scores and historical card totals", () => {
    const passed = report(complete);
    expect(passed.results).toMatchObject({ passed: 3, scored: 3, executed: 3 });
    expect(passed.compile).toMatchObject({ modules: 1, succeeded: 1, validated: 1, durationMs: 12, binaryBytes: 123 });
    const partial = report({ ...complete, statuses: [true, true, false, true, false] });
    expect(partial.results).toMatchObject({ passed: 2, scored: 3, executed: 3, failed: 1 });
    const legacy = { ...partial, results: { passed: 2, scored: 3 } };
    expect(reactSuiteTests(legacy, 3958)).toEqual(reactSuiteTests(partial, 3958));
  });

  it("requires a matching name and an actual outcome at the same program index", () => {
    const partial = report({
      ...complete,
      names: [names[0], names[1], "b.js > other", names[3]],
      statuses: [true, true, true],
    });
    expect(partial.results).toMatchObject({ passed: 1, scored: 3, executed: 1 });
    expect(report({ ...complete, names: undefined }).results).toMatchObject({ passed: 0, scored: 3, executed: 0 });
  });

  it("separates invalid binaries from runtime failures and execution watchdogs", () => {
    const invalid = report(complete, { success: true, validates: false, validationError: "invalid binary" });
    expect(invalid.results.tests[0]).toMatchObject({ status: "compile-failed", compiledError: "invalid binary" });
    const fatal = report({ count: 0, fatal: "module init failed", statuses: [] });
    expect(fatal.results).toMatchObject({ executed: 0, scored: 3, runtimeFailed: 3 });
    const timeout = report(null, { success: false, validates: false, timedOut: true, timeoutStage: "execution" });
    expect(timeout.results.executed).toBe(0);
    expect(timeout.results.tests[0].status).not.toBe("compile-failed");
  });
});
