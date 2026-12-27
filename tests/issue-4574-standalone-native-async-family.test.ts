// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type CompileResult, compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { js2Exports as exportsOf, nodeExports } from "./helpers/both-answers.js";

const SOURCE = readFileSync(new URL("../website/playground/examples/js/async.ts", import.meta.url), "utf8").replace(
  /^async function/gm,
  "export async function",
);

let compiled: CompileResult;
beforeAll(async () => {
  compiled = await compile(SOURCE);
}, 240_000);

/** The example's exports in a fresh instance that uses the timers and the clock of the moment. */
async function js2Exports() {
  const imports = buildCompiledImports(compiled, { setTimeout, dateNow: () => Date.now() });
  const { instance } = await WebAssembly.instantiate(compiled.binary, imports);
  imports.setInstance?.(instance);
  return wrapCompiledExports(compiled, instance);
}

/** After how many milliseconds a call is fulfilled, and with what. */
async function fulfillment(call: unknown): Promise<{ after: number; value: unknown }> {
  const start = Date.now();
  const settled = (call as Promise<unknown>).then((value) => ({ after: Date.now() - start, value }));
  await Promise.all([settled, vi.advanceTimersByTimeAsync(1_000)]);
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([
  ["js2", js2Exports],
  ["Node", async () => nodeExports(SOURCE)],
])("#4574 the async example in %s", (_name, load) => {
  it("answers a request after its delay", async () => {
    expect(await fulfillment((await load()).fetchUser!(7))).toEqual({ after: 30, value: 70 });
  });

  it("starts each sequential request after the one before", async () => {
    expect(await fulfillment((await load()).fetchAllSequential!([3, 1, 2]))).toEqual({ after: 90, value: 60 });
  });

  it("starts all parallel requests at once", async () => {
    expect(await fulfillment((await load()).fetchAllParallel!([3, 1, 2]))).toEqual({ after: 30, value: 60 });
  });

  it.each(["fetchAllSequential", "fetchAllParallel"])("needs no timer in %s of an empty list", async (name) => {
    const call = (await load())[name]!([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(await fulfillment(call)).toEqual({ after: 0, value: 0 });
  });

  it("prints the lines of main in order", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await fulfillment((await load()).main!())).toEqual({ after: 180, value: undefined });
    expect(log.mock.calls.flat().join("\n").split("\n")).toEqual([
      "async/await demo",
      "sequential sum = 150 (took ~150ms)",
      "parallel  sum = 150 (took ~30ms)",
      "done",
    ]);
  });
});

it("#8896 stores what an await or a yield answers in a variable that held a number", async () => {
  vi.useRealTimers();
  const source = `
    function* sum(): any { let t = 0; t = t + (yield 1); t += yield 2; return t; }
    async function same(x: number) { return x; }
    export async function run() {
      const it = sum(); it.next(); it.next(4);
      let set: number = 0; set = await same(3);
      let product = 1; for (const x of [1, 2]) product *= await same(x + 1);
      let kept = 0; const one = await same(1); kept = kept + one;
      let choice = 5; choice = (await same(1)) ? 2 : 3;
      return [it.next(5).value, set, product, kept, choice].join();
    }
  `;
  const expected = await nodeExports(source).run!();
  expect(expected).toBe("9,3,6,1,2");
  expect(await (await exportsOf(source)).run!()).toBe(expected);
}, 60_000);
