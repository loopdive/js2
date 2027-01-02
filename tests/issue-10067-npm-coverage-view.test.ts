// @vitest-environment jsdom
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10067) What the npm page says about results that are missing, failed, partial or older than the others.
import { beforeEach, expect, it } from "vitest";
import { npmPage } from "./helpers/npm-page.js";

const measured = { status: "measured", wasmUs: 5, nodeUs: 2, ratio: 0.4 };
const failed = { status: "compile-error", diagnostic: "import(fileURL.href) reads an export with no Prepared home" };
const ok = { kind: "upstream-suite", passed: 3, total: 3 };
const page = (...packages: object[]) => npmPage({ packages });

beforeEach(() => history.replaceState(null, "", "?"));

it("takes the measured speed, not the quotient of the median times", async () => {
  const lanes = {
    nativeDynamic: { ...measured, wasmUs: 1, ratio: 1.95 },
    standaloneDynamic: measured,
    linearDynamic: { ...measured, wasmUs: 8, ratio: 0.25 },
    standalone: { ...measured, ratio: 3 },
  };
  const { row, open } = await page({ perf: { lanes } });
  expect(row()).toMatch(/WasmGC–0\.40×Linear memory–0\.25×Native–1\.95×/);
  const { details } = open();
  expect(details["Times, lower is better"]).toBe(
    "WasmGC: warm 5 µs, V8 2 µsLinear memory: warm 8 µs, V8 2 µsNative: warm 1 µs, V8 2 µs",
  );
  expect(details["Input known to the compiler"]).toBe("3.00× of V8's speed, higher is better, WasmGC");
});

it("gives the reason for a build without a speed, and never an old or a false one", async () => {
  const { row } = await page({ perf: { lanes: { linearDynamic: { ...failed, ratio: 5 }, nativeDynamic: measured } } });
  expect(row()).toContain("WasmGCNot measuredLinear memoryUnresolved dynamic importNative–0.40×");
  expect(row()).not.toContain("5.00×");
});

it("says a reason once when it stops every build", async () => {
  const { row } = await page({
    perf: { lanes: { standaloneDynamic: failed, linearDynamic: failed, nativeDynamic: failed } },
  });
  expect(row()).toMatch(/–not testedUnresolved dynamic import$/);
});

it.each([
  [{ status: "host-import-error" }, "Host imports required"],
  [{ status: "validation-error" }, "Wasm validation failed"],
  [{ status: "result-mismatch" }, "Result mismatch"],
  [{ status: "skipped", reason: "lane not selected <img src=x>" }, "Skipped"],
  [{ status: "compile-error", diagnostic: "exceeded the 120000ms budget" }, "Time limit reached"],
  [
    { status: "compile-error", diagnostic: "standalone-dynamic codegen left the machine less than 512 MB of memory" },
    "Memory limit reached",
  ],
  [
    { status: "skipped", reason: "It requires external runtime input. Static evaluation is disabled." },
    "Runtime input",
  ],
])("explains %o without the raw diagnostics", async (lane, label) => {
  const all = { ...lane, ratio: 0.99 };
  const { root, row, open } = await page({
    perf: { lanes: { linearDynamic: all, nativeDynamic: all, standalone: all } },
  });
  expect(row()).toContain(label);
  expect(open().details["Input known to the compiler"]).toContain(label);
  expect(root.textContent).not.toMatch(/0\.99|lane not selected|120000/);
  expect(root.querySelector("img")).toBeNull();
});

it("shows a cold speed only with two valid times of a successful run", async () => {
  const pair = { ...measured, coldWasmUs: 1500, coldNodeUs: 300 };
  const { row, open } = await page({ perf: { lanes: { linearDynamic: pair } } });
  expect(row()).toContain("Linear memory0.20×0.40×");
  expect(open().details["Times, lower is better"]).toContain("cold 1,500 µs, V8 300 µs");
  const invalid = [
    { coldWasmUs: undefined },
    { coldNodeUs: 0 },
    { coldWasmUs: Infinity },
    { coldDiagnostic: "failed" },
  ];
  for (const part of invalid) {
    const other = await page({ perf: { lanes: { linearDynamic: { ...pair, ...part } } } });
    expect(other.row()).toContain("Linear memory–0.40×");
    expect(other.open().details["Times, lower is better"]).not.toContain("cold");
  }
});

it("marks results that were not measured again", async () => {
  const { open } = await page({ refresh: { status: "stale" }, measuredAt: "2026-12-26T14:00:00Z" });
  expect(open().details.Measured).toBe("2026-12-26 14:00 UTC, not measured again in the newest run");
});

it("does not read a broken entry as a failure of the tests, nor the other way round", async () => {
  const { row, open } = await page({
    tests: { ...ok, packageApiWorkload: { status: "blocked", reason: "heap out of memory <img src=x>" } },
    compile: { success: false, timedOut: true, durationMs: 900000, binaryBytes: 100 },
    validation: { validates: false },
  });
  expect(row()).toContain("3 / 3own tests, WasmGCentry does not compile");
  const { details, body } = open();
  expect(details["Package entry"]).toBe("Time limit reached · 900 s to compile");
  expect(details["Sample calls"]).toBe("Memory limit reached");
  expect(body.querySelector("img")).toBeNull();
});

it("reports the time and the size of the entry, without the text of the compiler", async () => {
  const sample = "This code throws an error when it is reached: <img src=x>";
  const compile = { success: true, durationMs: 1250, binaryBytes: 2048, categories: { warning: { sample } } };
  const { open } = await page({ compile }, { compile: { success: true, durationMs: -1, binaryBytes: 1.5 } });
  expect(open("pkg-0").details["Package entry"]).toBe("1.3 s to compile · 2 kB · some code throws if it is reached");
  expect(open("pkg-1").details).not.toHaveProperty("Package entry");
});

it("counts only real scores, and keeps own tests apart from sample inputs", async () => {
  const workload = { ...ok, kind: "api-workload" };
  const { totals, root } = await page(
    { tests: ok },
    { tests: { ...ok, passed: 2 } },
    { tests: { ...ok, filesWithoutResult: 1 } },
    { tests: { ...ok, passed: 0, total: 0 } },
    { tests: { ...ok, passed: null, total: null } },
    { tests: workload },
    { tests: { ...workload, passed: 1 } },
  );
  expect(totals()).toEqual([
    "7 of 7packages compile to valid WebAssembly (WasmGC)",
    "1 of 5pass all of their own tests that we run on WasmGC",
    "1 of 2match Node on every sample input on WasmGC",
  ]);
  expect(root.textContent).not.toMatch(/null|0 \/ 0|undefined|NaN/);
});

it("shows the tests of each build beside its speed, and a build without them as not tested (#11055)", async () => {
  const targets = { linear: { ...ok, passed: 1, executed: 2, reason: "timed out" } };
  const { row, open } = await page({
    tests: { ...ok, targets },
    compile: { success: false },
    perf: { lanes: { standaloneDynamic: failed, linearDynamic: failed, nativeDynamic: failed } },
  });
  const problem = "Unresolved dynamic import";
  expect(row()).toContain(
    `3 / 3entry does not compileWasmGC${problem}1 / 3Linear memory${problem}–not testedNative${problem}`,
  );
  const { details } = open();
  expect(details["Tests, WasmGC"]).toBe("3 of 3 (own tests)");
  expect(details["Tests, Linear memory"]).toBe("1 of 3 (own tests) · 3 scored · 2 executed · Time limit reached");
  expect(details).not.toHaveProperty("Tests, Native");
});

it("says how the scored tests relate to all tests of a project", async () => {
  const jest = {
    tests: {
      ...ok,
      passed: 355,
      total: 356,
      executed: 355,
      admitted: 358,
      registrationSites: 3288,
      unavailableInfra: 2930,
      harnessIncompatible: 2,
    },
    correctness: { status: "divergent", reason: "1 of 356 operations diverged from native node" },
    playground: {
      files: [
        {
          path: "packages/test/errorWithStack.test.ts",
          status: "compile_error",
          tests: [{ name: "calls captureStackTrace", status: "failed" }],
        },
      ],
    },
  };
  const { details } = (await page(jest)).open();
  expect(details["Tests, WasmGC"]).toBe(
    "355 of 356 (own tests) · 358 selected · 356 scored · 355 executed · 2,930 of 3,288 test definitions not run, " +
      "their setup is missing · 2 left out, they fail in Node too",
  );
  expect(details["Against Node, WasmGC"]).toBe("1 of 356 scored cases without an execution result");
  expect(details["Failed test, WasmGC"]).toBe("errorWithStack.test.ts · calls captureStackTrace (does not compile)");
});

it("counts the same tests of older React reports once", async () => {
  const tests = { ...ok, upstreamTestsSeen: 24, unavailableInfra: 21, harnessIncompatible: 21 };
  const { details } = (await page({ name: "react", tests })).open("react");
  expect(details["Tests, WasmGC"]).toBe("3 of 3 (own tests) · 24 in the project · 21 left out, they fail in Node too");
});

it("shows a selection without a score", async () => {
  const tests = { kind: "upstream-suite", status: "blocked", admitted: 6, executed: 0 };
  const { row, open } = await page({ tests });
  expect(row()).toContain("–no result");
  expect(open().details["Tests, WasmGC"]).toBe("No result: blocked · 6 selected · 0 executed");
});

it("shows the first sample input that differs, without the stack of the program", async () => {
  const workload = { kind: "api-workload", status: "measured", passed: 0, total: 1 };
  const { root, open } = await page(
    { tests: { ...workload, cases: [{ seed: 1, expected: 1, actual: 0, match: false }] } },
    {
      tests: { ...workload, cases: [{ seed: 0, expected: 0, error: "TypeError: /private/<img src=x>", match: false }] },
    },
    { tests: { kind: "api-workload", status: "blocked", reason: "[object WebAssembly.Exception]" } },
  );
  expect(open("pkg-0").details["First difference"]).toBe("Input 1: Node returned 1, js2 returned 0");
  expect(open("pkg-1").details["First difference"]).toBe("Input 0: Node returned 0, js2 threw (TypeError)");
  expect(open("pkg-2").details["Tests, WasmGC"]).toBe("No result: Guest exception (payload unavailable)");
  expect(root.textContent).not.toContain("/private");
});

it("keeps packages without code or without a report out of the totals", async () => {
  const { row, open, totals, titles } = await page(
    { name: "runs", tests: ok },
    {
      name: "@types/node",
      shape: "declarations",
      compile: { status: "declarations-only" },
      tests: { kind: "declaration-check", status: "typechecked", reason: "TypeScript consumer passed." },
    },
    {
      name: "unreported",
      version: null,
      entryFile: null,
      compile: { success: false },
      tests: { kind: "upstream-suite", status: "refresh-failed" },
      measuredAt: "2026-12-26T14:00:00Z",
    },
  );
  expect(totals()[0]).toBe("1 of 1packages compile to valid WebAssembly (WasmGC)");
  expect(titles()).toEqual(["Packages (2)", "Types only (1)"]);
  expect(row("@types/node")).toContain("CheckedtypesOnly types, nothing to run");
  expect(open("@types/node").details.Check).toBe("TypeScript consumer passed.");
  expect(row("unreported")).toBe("unreported–No measurement report available");
  const { body, details } = open("unreported");
  expect(Object.keys(details)).toEqual(["Status", "Needs edition", "Links"]);
  expect(body.querySelector("dd a")?.getAttribute("href")).toBe("https://www.npmjs.com/package/unreported");
});
