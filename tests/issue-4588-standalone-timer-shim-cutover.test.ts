// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { bothAnswers, js2Exports } from "./helpers/both-answers.js";
import { instantiateProject } from "./helpers/instantiate-project.js";

describe("#4588 setTimeout in a compiled program", () => {
  it("runs a timer once unless it is cleared", async () => {
    const { schedule, count } = await js2Exports(`
      let ticks = 0;
      export function schedule(): void {
        const cleared = setTimeout(() => { ticks += 10; }, 1);
        setTimeout(() => { ticks++; }, 1);
        clearTimeout(cleared);
      }
      export function count(): number { return ticks; }
    `);
    schedule!();
    await expect.poll(() => count!()).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(count!()).toBe(1);
  });

  // #8896 gap: a timer has no number yet: `+setTimeout(…)` is NaN, in Node an id that `clearTimeout` takes
  it.fails("turns a timer into a number", async () => {
    const { run } = await js2Exports(`
      export function run(): boolean {
        const timer: any = setTimeout(() => {}, 1);
        clearTimeout(timer);
        return +timer > 0;
      }
    `);
    expect(run!()).toBe(1);
  });

  it("calls a function of the program that is named setTimeout", async () => {
    const { js2, node } = await bothAnswers(
      `function setTimeout(callback: () => void, ms: number): number { callback(); return ms + 41; }
       export function run(): number { return setTimeout(() => {}, 1); }`,
      "run",
    );
    expect(node).toBe(42);
    expect(js2).toBe(node);
  });

  it("wakes a promise of an imported file", async () => {
    const result = await compileMulti(
      {
        "dep.ts": `export function dep(): any {
          return new Promise(function (resolve) { setTimeout(function () { resolve(7); }, 0); });
        }`,
        "entry.ts": `import { dep } from "./dep"; export function main(): any { return dep(); }`,
      },
      "entry.ts",
    );
    const { instance } = await instantiateProject(result);
    await expect(wrapCompiledExports(result, instance).main!()).resolves.toBe(7);
  });
});
