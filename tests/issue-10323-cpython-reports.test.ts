// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { testRequest } from "./dogfood/cpython/targets.mjs";
import { measure, selection, summary } from "./dogfood/cpython/report.mjs";
import { readLibrary, testRuntime, VERSION } from "./dogfood/cpython/snapshot.mjs";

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
  it("uses the same bounded request for both embedded targets", () => {
    expect(testRequest(name)).toBe(name);
    expect(testRequest("", "2G")).toBe(":2G");
    expect(testRequest(name, "2.5GB")).toBe(name + ":2.5GB");
    expect(() => testRequest(name + ":2G")).toThrow("Invalid test module");
    for (const limit of ["", "2", "1G", "2G:3G", "2G\n", "x", "-1K"])
      expect(() => testRequest(name, limit)).toThrow("limit");
    expect(() => testRequest("test.test_" + "x".repeat(243), "2G")).toThrow("too long");
  });
  it("only credits a run that applied the requested CPython memory setting", async () => {
    const row = { memlimit: "2G", memoryBytes: 2 ** 31 };
    expect((await measure(() => report(row), name, "2G")).status).toBe("passed");
    for (const changes of [
      {},
      { memlimit: "2G" },
      { ...row, memlimit: "3G" },
      { ...row, memoryBytes: 0 },
      { ...row, memoryBytes: 2 ** 32 },
    ]) {
      expect((await measure(() => report(changes), name, "2G")).status).toBe("runner-error");
    }
  });
  it("#10334 keeps the standard runtime free of C test extensions and their extra exports", () => {
    const { binary, extensions } = testRuntime();
    expect(extensions.size).toBe(0);
    const names = WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource)).map((item) => item.name);
    expect(names).not.toContain("__assert_fail");
    expect(names).not.toContain("raise");
  });
  it("#10334 refuses an incomplete test build before attempting discovery", () => {
    expect(() => testRuntime("tests/dogfood/cpython")).toThrow("_testcapi.so");
  });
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
