// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { measure, selection, summary } from "./dogfood/cpython/report.mjs";
import { readLibrary, VERSION } from "./dogfood/cpython/snapshot.mjs";

const name = "test.test_example";
const report = (changes = {}) =>
  "\nJS2-CPYTHON " +
  JSON.stringify({
    version: VERSION,
    module: name,
    discovered: 1,
    ran: 1,
    passed: [name + ".Case.test_example"],
    errors: [],
    failures: [],
    skipped: [],
    expectedFailures: [],
    unexpectedSuccesses: [],
    ...changes,
  });
const measured = (changes = {}) => measure(() => report(changes), name);

describe("#10323 CPython coverage", () => {
  it("rejects incomplete source trees and incomplete discovery", () => {
    expect(() => readLibrary("tests/dogfood/cpython")).toThrow("Expected CPython");
    expect(() => selection(report({ module: "", modules: [name] }), [])).toThrow("inventory");
  });
  it("keeps a successful subset separate from a complete run", async () => {
    const result = summary({ available: 492, names: [name] }, [await measured()]);
    expect(result).toMatchObject({ selectedPassed: true, fullSuitePassed: false, counts: { ran: 1, passed: 1 } });
    expect(() => summary({ available: 492, names: [name] }, [])).toThrow("Incomplete");
  });
  it("counts successful cases independently of subtests and class cleanup errors", async () => {
    const row = await measured({
      errors: [
        ["cleanup", "error"],
        ["tearDownClass", "error"],
      ],
    });
    const result = summary({ available: 1, names: [name] }, [row]);
    expect(result).toMatchObject({
      modules: { failed: 1 },
      counts: { ran: 1, passed: 1, errors: 2 },
      fullSuitePassed: false,
    });
  });
  it("never passes on skips, expected failures, no cases or an aborted suite", async () => {
    for (const changes of [
      { skipped: [["case", "reason"]] },
      { expectedFailures: [["case", "reason"]] },
      { unexpectedSuccesses: ["case"] },
      { skip: "platform" },
      { error: "import failed" },
      { ran: 0, discovered: 0, passed: [] },
      { discovered: 2 },
      { passed: [] },
    ]) {
      expect((await measured(changes)).status).not.toBe("passed");
    }
  });
  it("distinguishes timeouts from invalid, empty, mismatched and repeated reports", async () => {
    expect(
      (
        await measure(() => {
          throw new Error("timeout");
        }, name)
      ).status,
    ).toBe("timeout");
    for (const output of [
      "",
      report() + report(),
      report({ version: "wrong" }),
      report({ module: "other" }),
      report({ ran: 0 }),
    ]) {
      expect((await measure(() => output, name)).status).toBe("runner-error");
    }
  });
});
