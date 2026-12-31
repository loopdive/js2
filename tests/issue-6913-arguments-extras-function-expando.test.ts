// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6913 — a function expression's per-source closure facts (`needsCallSiteArity
// === false`, `inlineBody`) were published on the SHARED per-signature wrapper
// struct type, so a declared function of the same signature inherited them:
// `[11].filter(callbackfn)` dropped the third argument that `arguments[2]`
// reads once ANY function in the module had an expando (every test262 harness
// assigns `assert._isSameValue = function (a, b) {…}`), and `[1, 2].map(d)`
// spliced in another function's body.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function run(source: string, fileName = "issue-6913.js"): Promise<unknown> {
  const result = await compile(source, { fileName });
  expect(result.success, result.errors.map((error) => error.message).join("; ")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports as { test: () => unknown }).test();
}

const EXPANDO = "assert._isSameValue = function (a, b) { return a === b; };";
const program = (expando: boolean, call: string) => `
function assert(m) { return m; }
${expando ? EXPANDO : ""}
function callbackfn(val, idx) { return val > 10 && arguments[2][idx] === val; }
var result = ${call};
export function test() { return result; }
`;

describe("#6913 arguments beyond the formals with a function expando in the module", () => {
  it(`filter callback sees arguments[2]`, async () => {
    expect(await run(program(true, "[11].filter(callbackfn).length"))).toBe(1);
    expect(await run(program(false, "[11].filter(callbackfn).length"))).toBe(1);
  });

  it(`map callback sees arguments[2]`, async () => {
    expect(await run(program(true, "[11].map(callbackfn)[0] ? 1 : 0"))).toBe(1);
  });

  it(`direct call passes the extra argument`, async () => {
    expect(await run(program(true, "callbackfn(11, 0, [11]) ? 1 : 0"))).toBe(1);
  });

  it(`a same-signature function expression's body is not inlined for a declaration`, async () => {
    const source = `
        const o: any = {};
        o.f = function (x: number): number { return x * 2; };
        function d(x: number): number { return x + 100; }
        const r = [1, 2].map(d);
        export function test(): number { return r[0] + r[1] + o.f(1); }
      `;
    expect(await run(source, "issue-6913.ts")).toBe(205);
  });
});
