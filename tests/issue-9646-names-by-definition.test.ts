// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9646: a name that the program uses for several values has the types of those that a read can find, and only what a
 * built-in takes apart keeps an object from being a struct.
 */
import { describe, expect, it } from "vitest";
import { randomStoreProgram } from "./helpers/random-store-program.js";
import { check, POINT } from "./helpers/sealed-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const N = "function N(x) { if (x === undefined) x = 0; this.x = x; }";
const both = ["N", "P"];
const TIMEOUT = { timeout: 120_000 };

describe("#9646 names by definition", TIMEOUT, () => {
  it.each([
    ["one name for a number and an object", "var v = 1, s = v + 1; v = new N(s); s = v.x; v = 'end'; return s + v;"],
    ["a parameter with a default", "return new N().x + new N(2).x;"],
    ["a store in a condition", "var c; if (!c && (c = new N(3))) return c.x + new N(c.x).x; return 0;"],
    [
      "a loop that comes back with another value",
      "var v = 1, s = ''; for (var i = 0; i < 3; i++) { s += typeof v; v = new N(i); } return s + v.x;",
    ],
    [
      "`break` and `continue`",
      "var v, s = ''; for (var i = 0; i < 4; i++) { v = new N(i); if (i === 1) continue; if (i === 3) { v = 7; break; } s += v.x; } return s + v;",
    ],
    [
      "a throw between two stores",
      "var v = 1; try { v = new N(2); null.x; v = 3; } catch (e) { return typeof v + v.x; } return v;",
    ],
    [
      "a function that runs later",
      "var v = new N(1), f = function () { return typeof v; }; v = 'text'; return f() + v;",
    ],
    [
      "a `switch` that falls through",
      "var v = 1, s = ''; switch (new N(1).x) { case 1: v = new N(4); case 2: s = typeof v; } return s + v.x;",
    ],
  ])("knows what a read finds: %s", async (_, body) => {
    await check(`${POINT}${N} function test() { new P(1, 2).who(); ${body} }`, both);
  });

  it.each([1, 2, 3, 4])("states no type that a value does not have: random programs %i", async (part) => {
    const wrong: string[] = [];
    for (let seed = part * 1_000; seed < part * 1_000 + 40; seed++)
      wrong.push(...(await checkClaims(randomStoreProgram(seed))).wrong.map((claim) => `${seed}: ${claim}`));
    expect(wrong).toEqual([]);
  });
});

describe("#9646 conversions", TIMEOUT, () => {
  it.each([
    ["`<` and its like", "var a = new N(1), b = new N(2); return [a < b, a <= b, a > b, a >= b, a < 1].join();", both],
    [
      "`<` with a `toString`",
      "N.prototype.toString = function () { return 'n' + this.x; }; return [new N(1) < new N(2), new N(1) >= 'n1'].join();",
      ["P"],
    ],
    ["the text of an object", "return 'a' + new N(1) + (new N(2) + 1);", both],
    [
      "`Object.defineProperty`",
      "var d = new N(1), o = {}; Object.defineProperty(o, 'k', { value: d }); return o.k.x + d.x;",
      both,
    ],
    [
      "a function as a key",
      "function F() {} F.n = new N(5); var o = {}; o[F] = 1; return Object.keys(o).length + F.n.x;",
      both,
    ],
    ["an array as a key takes its elements", "var o = { '[object Object]': 1 }; return o[[new N(1)]] + 1;", ["P"]],
    [
      "an object with a symbol",
      "var o = { n: new N(3) }; o[Symbol.toPrimitive] = function () { return this.n.x; }; return +o;",
      ["P"],
    ],
  ])("%s", async (_, body, sealed) => {
    await check(`${POINT}${N} function test() { new P(1, 2).who(); ${body} }`, sealed);
  });

  it("knows a function whose prototype is a literal by one symbol", async () => {
    const twice = "N.prototype = { get twice() { return this.x * 2; } };";
    await check(`${POINT}${N} ${twice} function test() { return new N(4).twice + new P(1, 2).who(); }`, ["P"]);
  });
});
