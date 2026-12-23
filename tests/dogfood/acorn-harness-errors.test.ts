// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error — .mjs harness, no .d.ts (pure tooling)
import { runHarness } from "./acorn-harness.mjs";

const { compile, wrapExports, writeReport } = vi.hoisted(() => ({
  compile: vi.fn(),
  wrapExports: vi.fn(),
  writeReport: vi.fn(),
}));

vi.mock("../../src/index.ts", () => ({ compile }));
vi.mock("../../src/runtime.ts", () => ({ wrapExports }));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  writeFileSync: writeReport,
}));

// (module (type (struct)) (func (export "parse") (result (ref 0)) struct.new 0))
const opaqueResult = Uint8Array.of(
  0,
  97,
  115,
  109,
  1,
  0,
  0,
  0,
  1,
  8,
  2,
  0x5f,
  0,
  0x60,
  0,
  1,
  0x64,
  0,
  3,
  2,
  1,
  1,
  7,
  9,
  1,
  5,
  112,
  97,
  114,
  115,
  101,
  0,
  0,
  10,
  7,
  1,
  5,
  0,
  0xfb,
  0,
  0,
  0x0b,
);
const opaqueMessage = "uncaught Wasm-GC exception (non-stringifiable payload)";

beforeEach(() => {
  vi.resetAllMocks();
});

it("persists opaque and empty parse failures and continues through the remaining fixtures", async () => {
  compile.mockResolvedValue({ success: true, binary: opaqueResult });
  let calls = 0;
  wrapExports.mockImplementation((instance: WebAssembly.Instance) => ({
    parse() {
      if (++calls === 1) {
        const payload = (instance.exports.parse as () => unknown)();
        throw payload;
      }
      if (calls === 2) throw new Error("");
      if (calls === 3) throw undefined;
      return null;
    },
  }));

  const { diff, summary } = await runHarness({ quiet: true });
  expect(diff.runnable).toBe(true);
  expect(diff.oracleSelfCheck.passed).toBe(true);
  expect(diff.fixtures.slice(0, 3)).toMatchObject([
    { status: "compiled-parse-threw", compiledError: opaqueMessage },
    { status: "compiled-parse-threw", compiledError: "" },
    { status: "compiled-parse-threw", compiledError: "undefined" },
  ]);
  expect(calls).toBe(diff.fixtures.length);
  expect(calls).toBeGreaterThan(3);
  expect(summary.runtimeDiff.errored).toBe(3);
  expect(JSON.parse(writeReport.mock.calls[0]![1] as string).diff.fixtures).toEqual(diff.fixtures);
});

it("records an empty compile exception and writes the report", async () => {
  compile.mockRejectedValue(new Error(""));
  const report = await runHarness({ quiet: true });
  expect(report.compile).toMatchObject({ success: false, threw: "" });
  expect(report.summary.headline).toBe("compile() THREW");
  expect(JSON.parse(writeReport.mock.calls[0]![1] as string).compile).toEqual(report.compile);
});
