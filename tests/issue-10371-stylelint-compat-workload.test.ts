// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it, vi } from "vitest";
import { correctnessRollup, correctnessVerdict } from "../scripts/lib/npm-compat-correctness.mjs";
import { PACKAGE_ENTRY_LIMITS } from "./dogfood/package-entry-harness.mjs";
import { runHarness } from "./dogfood/stylelint-lint.mjs";
import { catalogWorkload } from "./helpers/npm-catalog-workload.mjs";

const empty = "true|1|no-empty-source:error:1:1";
const valid = "false|0|";
const first = { seed: 0, expected: empty, actual: empty };
const second = { seed: 1, expected: valid, actual: valid };

const worker = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: worker,
}));

function workerResponse(cases: unknown, failure = {}) {
  worker.mockReturnValueOnce({ status: 0, stdout: "log\n__JS2_STYLELINT_CASES__" + JSON.stringify(cases), ...failure });
}

function probe(cases: unknown, failure = {}) {
  workerResponse(cases, failure);
  const { tests } = runHarness();
  expect(worker).toHaveBeenLastCalledWith(
    process.execPath,
    [...PACKAGE_ENTRY_LIMITS.nodeArgs, "--import", "tsx", expect.stringMatching(/stylelint-lint\.mjs$/), "--workload"],
    expect.objectContaining({ timeout: PACKAGE_ENTRY_LIMITS.timeoutMs, killSignal: "SIGKILL" }),
  );
  return tests;
}

it.each([
  [{ compile: { success: false, error: "entry failure" } }, /entry failure/],
  [{ compile: { success: true }, validation: { validates: false, firstError: "invalid Wasm" } }, /invalid Wasm/],
] as const)("keeps the package entry diagnostic without running the workload (%#)", async (report, reason) => {
  worker.mockClear();
  expect(await catalogWorkload("stylelint", report)).toEqual({
    kind: "api-workload",
    status: "blocked",
    reason: expect.stringMatching(reason),
  });
  expect(worker).not.toHaveBeenCalled();
});

it("scores the two distinct CSS inputs independently of benchmark repetitions", async () => {
  workerResponse([first, second]);
  const report = { compile: { success: true }, validation: { validates: true } };
  expect(await catalogWorkload("stylelint", report)).toEqual({
    kind: "api-workload",
    status: "measured",
    passed: 2,
    total: 2,
    cases: [
      { ...first, input: "", match: true },
      { ...second, input: "a { color: red; }", match: true },
    ],
  });
});

const suite = { kind: "upstream-suite", passed: 108, total: 108, executed: 108 };

it("keeps the upstream denominator when both API inputs match", () => {
  const packageApiWorkload = probe([first, second]);
  expect(correctnessVerdict({ ...suite, packageApiWorkload })).toEqual({ status: "verified", passed: 108, total: 108 });
});

it.each([undefined, { status: "blocked", passed: 0, total: 2 }, { status: "measured" }])(
  "does not score an absent, blocked or incomplete API check",
  (packageApiWorkload) => {
    const scored = correctnessVerdict({ ...suite, packageApiWorkload });
    expect(scored).toEqual(correctnessVerdict(suite));
    const blocked = { ...suite, status: "blocked", reason: "suite unavailable", packageApiWorkload };
    expect(correctnessVerdict(blocked)).toEqual({ status: "unverified", reason: blocked.reason });
  },
);

it("preserves upstream failures even when both API inputs match", () => {
  const failing = { ...suite, passed: 107 };
  expect(correctnessVerdict({ ...failing, packageApiWorkload: probe([first, second]) })).toEqual(
    correctnessVerdict(failing),
  );
});

it.each([
  { ...first, actual: "true|1|no-empty-source:error:1:2", match: true },
  { seed: 0, expected: empty, error: "RuntimeError: unreachable" },
])("retains the failing input and its successful control", (failure) => {
  const packageApiWorkload = probe([failure, second]);
  expect(packageApiWorkload).toMatchObject({
    status: "measured",
    passed: 1,
    total: 2,
    cases: [
      { ...failure, match: false },
      { ...second, match: true },
    ],
  });
  const tests = { ...suite, packageApiWorkload };
  const correctness = correctnessVerdict(tests);
  expect(correctness).toMatchObject({
    status: "divergent",
    passed: 1,
    total: 2,
    reason: expect.stringMatching(/API.*1 of 2/),
  });
  expect(tests).toMatchObject(suite);
  expect(correctnessRollup([{ name: "stylelint", correctness }])).toMatchObject({
    counts: { divergent: 1, verified: 0, unverified: 0 },
    divergent: ["stylelint"],
  });
});

it.each([
  [[first], {}, /missing.*comparisons/i],
  [[first, first], {}, /input 1/],
  [[{ ...first, expected: valid, actual: valid }, second], {}, /Node result/],
  [[first, { seed: 1, expected: valid }], {}, /missing.*Wasm/i],
  [[{ ...first, error: "also threw" }, second], {}, /invalid Wasm/i],
  [[first, second], { status: 1, stderr: "lint did not settle" }, /did not settle/],
  [[first, second], { error: { code: "ETIMEDOUT" } }, /900000ms budget/],
  [[first, second], { status: null, signal: "SIGKILL" }, /SIGKILL/],
  [[first, second], { stdout: "" }, /no comparisons/],
  [[first, second], { stdout: "__JS2_STYLELINT_CASES__[" }, /JSON/],
] as const)("leaves incomplete or unavailable evidence unscored (%#)", (cases, failure, reason) => {
  const tests = probe(cases, failure);
  expect(tests).toMatchObject({ kind: "api-workload", status: "blocked", reason: expect.stringMatching(reason) });
  expect(tests).not.toHaveProperty("passed");
  expect(tests).not.toHaveProperty("total");
});
