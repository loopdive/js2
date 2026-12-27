// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#2895) An async function that waits goes on after the export returned, as in Node. */
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const PROGRAMS = {
  "an await of a settled promise": `
    let cap: number = 0;
    async function g(): Promise<number> { return 41; }
    async function f(): Promise<number> { const x = await g(); cap = x; return x + 1; }`,
  "a value through two async functions": `
    let cap: number = 0;
    async function g(): Promise<number> { return 41; }
    async function h(): Promise<number> { const a = await g(); return a + 1; }
    async function f(): Promise<number> { const x = await h(); cap = x; return x + 1; }`,
  "an await of a pending promise": `
    let cap: number = 0;
    async function f(): Promise<void> { cap = await Promise.resolve(1).then((v: number) => v + 40); }`,
};

describe("#2895 async functions that wait", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, program) => {
    const source = `${program}
    export function start(): number { f(); return cap; }
    export function read(): number { return cap; }`;
    const answers = [];
    for (const exports of [await js2Exports(source), nodeExports(source)]) {
      const before = exports.start!();
      await setImmediate();
      answers.push([before, exports.read!()]);
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[1]).toEqual([0, expect.any(Number)]);
  });
});
