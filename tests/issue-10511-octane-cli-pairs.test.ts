// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// No Octane sources or downloads in the unit suite. The CLI comparison uses
// the pinned programs and rejects a failed validation in either variant.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { cliPair, provenShare } from "../benchmarks/octane/cli-cases.mjs";

const delta = `var DeltaBlue = new BenchmarkSuite("DeltaBlue", [], []);
var calls = 0;
function deltaBlue() { ++calls; }`;

const navier = `var NavierStokes = new BenchmarkSuite("NavierStokes", [],
  [new Benchmark()]);
var nsFrameCounter = 0;
var solver;
function setupNavierStokes() { solver = { getDens: function () { return 77; } }; }
function runNavierStokes() {
  if (++nsFrameCounter === 15) checkResult(solver.getDens());
}
function checkResult(density) {
  if (density !== 77) throw new Error("invalid checksum");
  this.result = density;
}
function tearDownNavierStokes() { solver = null; }`;

function run(script: string, expected: string) {
  const values: string[] = [];
  const state = { console: { log: (n: number) => values.push(String(n)) } };
  runInNewContext(script, state);
  expect(values).toEqual([expected]);
  return state;
}

describe("Octane CLI controls", () => {
  it("counts dynamic and guessed operations and rejects invalid totals", () => {
    const counts = { proven: 2, guessed: 1, dynamic: 1 };
    expect(provenShare("example", counts)).toBe(0.5);
    for (const guessed of ["1", -1, 0.5, undefined, Number.MAX_SAFE_INTEGER]) {
      expect(() => provenShare("example", { ...counts, guessed })).toThrow("example");
    }
    expect(() => provenShare("example", { proven: 0, guessed: 0, dynamic: 0 })).toThrow("example");
  });

  it("adds only a global assignment without executing the published function", () => {
    const { base, changed, expected } = cliPair("deltablue", () => delta);
    expect(changed.replace("globalThis.program = function () { deltaBlue(); };\n", "")).toBe(base);
    expect(run(base, expected)).not.toHaveProperty("program");
    const result = run(changed, expected);
    expect(result).toHaveProperty("calls", Number(expected));
    expect(typeof Reflect.get(result, "program")).toBe("function");
    expect(() => run(changed.replace("++calls;", 'alert("invalid");'), expected)).toThrow("invalid");
  });

  it("calls the checker in both scripts and keeps the receiver difference observable", () => {
    const { base, changed, expected } = cliPair("navier-stokes", () => navier);
    expect(changed.replace("checkResult.call({}, ", "checkResult(")).toBe(base);
    expect(run(base, expected)).toMatchObject({ result: 77, solver: null });
    expect(run(changed, expected)).not.toHaveProperty("result");
    for (const script of [base, changed]) {
      expect(() => run(script.replace("return 77", "return 76"), expected)).toThrow("invalid checksum");
    }
  });

  it("refuses a missing pin, duplicate registration or missing checksum call", () => {
    expect(() => cliPair("deltablue", () => undefined)).toThrow("fetch.mjs");
    expect(() => cliPair("deltablue", () => delta + "\n" + delta)).toThrow("exactly one");
    expect(() => cliPair("navier-stokes", () => navier.replace("checkResult(", "other("))).toThrow("exactly one");
  });
});
