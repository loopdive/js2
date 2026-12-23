// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7857 — a host-free lane refuses a sync generator at select instead of claiming it and failing at build.
import { describe, expect, it } from "vitest";

import { compile, type IrObservedOutcome } from "../src/index.js";

const SOURCE = `function* gen(n: number) { yield n; return; }
export function run(): number { gen(1); return 1; }
`;

async function compileWithOutcomes(target: "standalone" | "wasi") {
  const result = await compile(SOURCE, { fileName: "test.ts", target, experimentalIR: true, trackIrOutcomes: true });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const outcome = (name: string): IrObservedOutcome | undefined =>
    (result.irOutcomes ?? []).find((entry) => entry.displayName === name);
  return { result, outcome };
}

describe("#7857 generator selection", () => {
  it("refuses a sync generator at select on the standalone lane, with no post-claim failure", async () => {
    const { result, outcome } = await compileWithOutcomes("standalone");
    expect(result.irPostClaimErrors ?? []).toEqual([]);
    expect(outcome("gen")).toMatchObject({ code: "generator-function", stage: "select" });
    expect(outcome("run")).toMatchObject({ code: "call-graph-closure", stage: "select" });
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as () => number)()).toBe(1);
  });

  it("refuses it at select on the wasi lane too", async () => {
    const { result, outcome } = await compileWithOutcomes("wasi");
    expect(result.irPostClaimErrors ?? []).toEqual([]);
    expect(outcome("gen")).toMatchObject({ code: "generator-function", stage: "select" });
  });

  // (#8116) Passed on the gc target, fails on standalone: expected to fail until the gap is closed.
  it.fails(
    "leaves the JavaScript-environment lane as it was (known defect: it still claims, then demotes at build)",
    async () => {
      const { result } = await compileWithOutcomes("standalone");
      expect((result.irPostClaimErrors ?? []).map((error) => `${error.kind}:${error.func}`)).toEqual(["build:gen"]);
    },
  );
});
