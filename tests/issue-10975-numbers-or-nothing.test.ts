// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10975: two values that are each a number, or undefined or null, are compared as numbers, and functions that return
 * each other's numbers give them as numbers.
 */
import { describe, expect, it } from "vitest";
import { answerAndCallsOf, answerIn, compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** Compares each of `ones` with each of `twos`, all of them in the field of an instance. */
const pairs = (ones: string, twos = ones): string => `
class One { constructor(v) { this.v = v; } }
class Two { constructor(v) { this.w = v; } }
function compare(a, b) { return (a.v === b.w ? 8 : 0) + (a.v == b.w ? 4 : 0) + (a.v !== b.w ? 2 : 0) + (a.v != b.w ? 1 : 0); }
function test() { const ones = [${ones}].map((v) => new One(v)), twos = [${twos}].map((v) => new Two(v)); let s = "";
  for (const a of ones) for (const b of twos) s += compare(a, b).toString(16); return s; }`;

/** As in cd of "Are We Fast Yet": the callee gives int32s, and the caller returns its result. */
const ORDER = `"use strict";
class Point { constructor(x, y) { this.x = x; this.y = y; }
  compareTo(o) { const r = order(this.x, o.x); if (r) return r; return order(this.y, o.y); } }
function order(a, b) { if (a === b) return 0; if (a < b) return -1; if (a > b) return 1; if (a === a) return 1; return -1; }
function test() { const all = []; let s = "";
  for (const x of [1, 2.5, NaN, undefined, -0, 0]) for (const y of [0, NaN, undefined]) all.push(new Point(x, y));
  for (const a of all) for (const b of all) s += a.compareTo(b) + 1; return s; }`;

/** What boxes the values or asks about a boxed one. */
const SLOW = ["$__js_strict_eq", "$__extern_is_undefined", "$__box_number", "$__unbox_number"];

/** How each of the functions `names` that direct calls run gives its result, in order. */
function resultsOf(wat: string, names: RegExp): readonly (string | undefined)[] {
  const types = [...wat.matchAll(/^\s*\(type \$\S+ (.*)$/gm)].map(([, text]) => text!);
  const functions = [...wat.matchAll(/\n {2}\(func \$(\S+) (?:\(type (\d+)\))?(.*)\n(.*)/g)];
  return functions.flatMap(([, name, type, signature, start]) => {
    if (!names.test(name!)) return [];
    expect(start, `${name} is code that never runs`).not.toContain("unreachable");
    return [/\(result ([^)]*)\)/.exec(type ? types[Number(type)]! : signature!)?.[1]];
  });
}

describe("#10975 numbers or nothing", TIMEOUT, () => {
  it.each([
    ["numbers and undefined", pairs("0, -0, 1.5, NaN, undefined")],
    ["numbers and null", pairs("0, -0, 1.5, NaN, null")],
    ["numbers and undefined, numbers and null", pairs("0, 1.5, NaN, undefined", "0, 1.5, NaN, null")],
  ])("compares %s like V8", async (_, source) => {
    const expected = engineAnswerOf(source);
    const { answer, text } = await answerAndCallsOf(source, "compare");
    expect(answer).toBe(expected);
    expect(text).toContain("f64.eq");
    for (const helper of SLOW) expect(text).not.toContain(helper);
    expect((await run(source, "real", { target: "linear" })).answer).toBe(expected);
  });

  it("gives int32s that another function returns without a box", async () => {
    const { binary, wat } = await compiled(ORDER, "real", { emitWat: true });
    expect(await answerIn(binary)).toBe(engineAnswerOf(ORDER));
    expect(resultsOf(wat, /^Point_compareTo__of_call/)).toEqual(["i32"]);
  });

  it.each([
    ["an int32 as another number", ["f64", "i32"], "return 0.5;", "return v > 3 ? 1 : 0;"],
    ["a number beside undefined", ["f64", "f64"], "", "return v / 2;"],
    ["an int32 beside null", ["f64", "i32"], "return null;", "return v > 4 ? 1 : 0;"],
    ["a number beside undefined and null", ["eqref", "eqref"], "", "return v > 3 ? null : v;"],
  ])("gives %s through two functions", async (_, types, first, second) => {
    // Each calls itself too, so that no copy of it takes its place.
    const source = `"use strict"; class N { constructor(v) { this.v = v; }
      pick(v) { if (v > 9) return this.pick(v - 7); if (v > 2) return this.half(v); ${first} }
      half(v) { if (v > 6) return this.half(v - 2); ${second} } }
      function test() { const n = new N(0), s = []; for (let v = 0; v < 30; v++) { const r = n.pick(v); s.push(typeof r + r, r === null, r === undefined, r + n.v); } return s.join(); }`;
    const expected = engineAnswerOf(source);
    const { binary, wat } = await compiled(source, "real", { emitWat: true });
    expect(await answerIn(binary)).toBe(expected);
    expect(resultsOf(wat, /^N_(pick|half)__of_call/)).toEqual(types);
    expect((await run(source, "real", { target: "linear" })).answer).toBe(expected);
  });
});
