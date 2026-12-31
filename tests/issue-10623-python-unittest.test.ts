// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compareTests, referenceRows } from "./dogfood/cpython/direct.mjs";

describe("Direct CPython unittest accounting", () => {
  const version = "3.14.6";
  const row = {
    version,
    module: "test.test_example",
    status: "passed",
    discovered: 3,
    ran: 3,
    passed: ["A", "B", "A"],
    errors: [],
    failures: [],
    skipped: [],
    expectedFailures: [],
    unexpectedSuccesses: [],
  };
  const reference = { version, engine: "embedded-cpython", selected: 1, rows: [row] };
  const output = "test output\nJS2-UNITTEST\nA\nA\nB\nJS2-END 3 3 3 0 0 0 0 0 0\n";
  it("keeps multiplicities of factory-generated test IDs", () => {
    expect(referenceRows(reference, version, [])).toEqual([row]);
    expect(compareTests(row, output).status).toBe("passed");
    expect(compareTests(row, output.replace("A\nA", "B\nA")).status).toBe("incomplete");
  });
  it("rejects incomplete or ambiguous reference data", () => {
    for (const bad of [
      { selected: 2 },
      { version: "3.14.0" },
      { rows: [{ ...row, skipped: ["C"] }] },
      { rows: [{ ...row, ran: 2 }] },
      { rows: [row, row], selected: 2 },
    ]) {
      expect(() => referenceRows({ ...reference, ...bad }, version, [])).toThrow();
    }
    expect(() => referenceRows(reference, version, [row.module, row.module])).toThrow();
    expect(() => referenceRows(reference, version, ["test.test_missing"])).toThrow();
  });
  it("never counts missing results or loader errors as passes", () => {
    for (const bad of ["", output + output, output.replace("A\nA", "A"), output.replace("JS2-END", "END")])
      expect(() => compareTests(row, bad)).toThrow();
    expect(compareTests(row, output.trimEnd().slice(0, -1) + "1\n").status).toBe("incomplete");
    expect(compareTests(row, output.replace("3 3 3", "4 3 3")).status).toBe("incomplete");
  });
});
