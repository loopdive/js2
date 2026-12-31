// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9668 — a test262 run measures both backends: each program is prepared once and lowered twice.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CompilerPool } from "../scripts/compiler-pool.js";
import { setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { compile, linearResult, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const PROGRAMS = {
  "a text that grows": `var text = ""; for (var i = 0; i < 99; i++) text += "part" + i; if (text.length < 99) throw text;`,
  "objects, closures and a Map": `
    var seen = new Map(); [3, 1, 2].sort().forEach(function (n) { seen.set({ n: n }, n); });
    if (JSON.stringify([...seen.values()]) !== "[1,2,3]") throw new TypeError("order");`,
  // Many reads of a reflected object keep ordinary constructors off the struct path (#9568).
  "an ordinary temporary passed to a function": `
    function Other() { this.x = 1; }
    var one = new Other(); Object.keys(one);
    function reads() { ${"one.x + one.x + one.x + one.x + one.x; ".repeat(24)} }
    function Pair(a,b) { this.a = a; this.b = b; }
    function sum(p) { return p.a + p.b; }
    function run() { reads(); var pair = new Pair(7, 5); return sum(pair); }
    if (run() + run() !== 24) throw new Error("bad pair");`,
  "typed arrays and a generator": `
    function* count() { yield* new Uint8Array([1, 2, 3]); }
    var sum = 0; for (var n of count()) sum += n; if (sum !== 6) throw new RangeError(String(sum));`,
};

describe("#9668 one compile gives the program for both backends", () => {
  const compileFor = (source: string, options: Partial<Test262CompileOptions>) =>
    compile(source, { ...runnerOptions(), ...options });

  it.each(Object.entries(PROGRAMS))("%s", async (_name, source) => {
    setPreparedValidation(false);
    const both = await compileFor(source, { target: "standalone", backend: "wasmgc", besideLinear: true });
    expect(both.errors).toEqual([]);
    expect(both).toEqual(await compileFor(source, { target: "standalone", backend: "wasmgc" }));
    const beside = linearResult(both);
    expect(beside?.success).toBe(true);
    expect(beside).toEqual(await compileFor(source, { target: "linear", backend: "linear" }));
  });

  it("leaves a program without a result to a compile of its own", async () => {
    const failed = await compileFor("var = 1;", { target: "standalone", backend: "wasmgc", besideLinear: true });
    expect(failed.success).toBe(false);
    expect(linearResult(failed)).toBeUndefined();
  });
});

describe("#9668 the pool runs the second target behind the first", () => {
  let pool: CompilerPool | undefined;
  afterEach(() => pool?.shutdown());
  const start = async (size: number) => {
    pool = new CompilerPool(size, join(import.meta.dirname, "fixtures", "compiler-pool-beside-worker.mjs"));
    await pool.ready();
    return pool;
  };
  it("which runs the program that the first one compiled", async () => {
    pool = new CompilerPool(1);
    await pool.ready();
    const options = {
      wholeProgram: { kind: "prepared-program-required", version: 1 } as const,
      originalHarness: true,
      scriptGoal: true,
    };
    for (const [source, status] of [
      [PROGRAMS["a text that grows"], "pass"],
      [`throw new TypeError("no");`, "fail"],
    ] as const) {
      const { standalone, linear } = pool.runTestBesideLinear(source, options, 60_000, false);
      expect(await standalone).toMatchObject({ status });
      // A second compile would take milliseconds.
      expect(await linear).toMatchObject({ status, compileMs: expect.closeTo(0, 0) });
    }
  }, 120_000);
  /** The fixture tells in `error` what it was asked. */
  const seen = async (result: Promise<{ error?: string }>) => JSON.parse((await result).error!);

  it("in the same process, before any waiting job", async () => {
    const one = await start(1);
    const { standalone, linear } = one.runTestBesideLinear("both", {}, 5_000, false);
    const other = one.runTest("other", {}, 5_000);
    const [first, second, third] = [await seen(standalone), await seen(linear), await seen(other)];
    expect(first).toMatchObject({ call: 1, target: "standalone", besideLinear: true });
    expect(second).toMatchObject({ call: 2, target: "linear", compiledWith: first.id, pid: first.pid });
    expect(third.call).toBe(3);
  });

  it("also when the first one killed its process", async () => {
    const { standalone, linear } = (await start(2)).runTestBesideLinear("crash", {}, 5_000, false);
    await expect(standalone).resolves.toMatchObject({ status: "compile_error" });
    expect(await seen(linear)).toMatchObject({ target: "linear" });
  });

  it("and leaves linear memory out of the first one's retry, which it may have killed", async () => {
    const { standalone, linear } = (await start(1)).runTestBesideLinear("crash beside", {}, 5_000, false);
    expect(await seen(standalone)).toMatchObject({ target: "standalone" });
    expect(await seen(linear)).toMatchObject({ target: "linear" });
  });

  it("also behind a job that takes too long", async () => {
    const { standalone, linear } = (await start(1)).runTestBesideLinear("hang", {}, 1_000, false);
    await expect(standalone).resolves.toMatchObject({ status: "compile_timeout" });
    expect(await seen(linear)).toMatchObject({ target: "linear", call: 1 });
  });
});
