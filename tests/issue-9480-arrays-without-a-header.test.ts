// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9480: a proven array that nothing changes is its elements alone, and answers like any other array. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { randomArrayProgram } from "./helpers/random-array-program.js";
import { engineAnswerOf, POINT, run, textOf } from "./helpers/sealed-programs.js";

const SHOW = `${POINT}
function show(v) { return v === null ? "null" : typeof v === "object" ? "object" : v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
function all(a) { var s = a.length + ":"; for (var i = 0; i <= a.length; i++) s += show(a[i]) + ","; return s; }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
`;

/** The program answers as in the JS engine, and exactly the arrays of these texts are fixed, or fixed and of int32. */
async function same(body: string, claims: { fixed?: string[]; int32?: string[] }): Promise<void> {
  const source = `${SHOW} ${body} function test() { return new P(1, 2).who() + result(); }`;
  const { wrong, thrown, fixed, ofInt32 } = checkArrays(`${source}\ntest();`);
  expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
  expect({ fixed: [...fixed].sort(), int32: ofInt32 }).toEqual({
    fixed: [...(claims.int32 ?? []), ...(claims.fixed ?? [])].sort(),
    int32: claims.int32 ?? [],
  });
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
}

describe("#9480 arrays without a header", { timeout: 240_000 }, () => {
  it("makes one object for the array in a leaf of splay's tree", async () => {
    const source = `${POINT} function leaf(tag) { return { array: [0, 1, 2], string: "leaf " + tag }; }
      var kept = new P(null, 1); function test() { kept.x = leaf(7); return kept.x.string + kept.x.array[1]; }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
    const text = await textOf(source, "leaf");
    expect(text).toMatch(/array\.new_fixed \S+ 3/);
    expect(text.match(/struct\.new /g)?.length).toBe(1);
  });

  it.each<[string, string, { fixed?: string[]; int32?: string[] }]>([
    [
      "the ends of int32",
      "function result() { var a = [2147483647, -2147483648, 0, -1]; return all(a) + (a[0] + 1) + (a[1] - 1) + (1 / a[2]); }",
      { int32: ["[2147483647, -2147483648, 0, -1]"] },
    ],
    [
      "numbers that are no int32",
      "function result() { return all([1, -0]) + all([1, NaN]) + all([1, 2147483648]) + all([1, 0.5]) + all([1, 1 / 0]); }",
      { fixed: ["[1, -0]", "[1, 2147483648]", "[1, 0.5]", "[1, NaN]", "[1, 1 / 0]"] },
    ],
    [
      "holes and undefined",
      "function result() { return all([1, , 3]) + all([1, undefined]); }",
      { fixed: ["[1, , 3]", "[1, undefined]"] },
    ],
    [
      "arrays without a value",
      "function result() { return all([, ]) + all([]) + all([, , ]); }",
      { fixed: ["[, ]", "[]", "[, , ]"] },
    ],
    [
      "other values",
      "function result() { var p = new P(3, 4), a = [null, undefined, 's', true, p, 1]; return all(a) + (a[4] === p) + a[4].x; }",
      { fixed: ["[null, undefined, 's', true, p, 1]"] },
    ],
    [
      "keys that are no index",
      "function at(a, k) { return show(a[k]); } function result() { var a = [5, 6]; return at(a, -1) + at(a, 0.5) + at(a, NaN) + at(a, -0) + at(a, undefined) + at(a, null) + at(a, 2) + at(a, 4294967296) + at(a, 1); }",
      { int32: ["[5, 6]"] },
    ],
    [
      "a value beyond int32 that is stored later",
      "function result() { var a = [1, 2], b = [1, 3]; a[1] = 2147483648; b[0] = b[0] + 0.5; return all(a) + all(b); }",
      {},
    ],
    [
      "each change",
      "function result() { var a = [1], b = [2], c = [3], d = [4], e = [5], f = [6], g = [7]; a.push(9); var x = b.pop(); c.length = 3; d[2] = 1; e[0]++; f[0] += 0.5; g[0] &&= 8; return all(a) + x + all(b) + all(c) + all(d) + all(e) + all(f) + all(g); }",
      {},
    ],
    [
      "a change through another name",
      "function N() { this.a = [1, 2]; } function add(b) { b.push(3); } function result() { var n = new N(); add(n.a); return all(n.a); }",
      {},
    ],
    [
      "a change of one of two arrays in a place",
      "function N(k) { this.a = k ? [1, 2] : [3]; } function result() { var n = new N(1), m = new N(0); m.a.push(0.5); return all(n.a) + all(m.a); }",
      {},
    ],
    [
      "int32 and other numbers in one place",
      "function N(k) { this.a = k ? [1, 2] : [0.5]; } function result() { return all(new N(1).a) + all(new N(0).a); }",
      { fixed: ["[1, 2]", "[0.5]"] },
    ],
    [
      "one array in fields, variables, parameters and results",
      `function N(a) { this.a = a; } function same(a) { return a; } var kept = [7, 8];
        function result() { var n = new N(kept), v = same(n.a), w = v; w = same(w); return all(w) + (w === kept) + (n.a == v) + (v !== kept) + typeof v + !v + (v ? 1 : 2) + (v && v[1]) + (null || v)[0] + (v ?? null)[1]; }`,
      { int32: ["[7, 8]"] },
    ],
    [
      "equal arrays that are two",
      "function make() { return [1, 2]; } function result() { return (make() === make()) + '' + (make() == make()) + all(make()); }",
      { int32: ["[1, 2]"] },
    ],
    [
      "null in a place of arrays",
      "function N() { this.a = null; } N.prototype.fill = function () { this.a = [1, 2]; }; function result() { var n = new N(), s = thrown(function () { return n.a.length; }) + thrown(function () { return n.a[0]; }) + (n.a === null) + !n.a; n.fill(); return s + all(n.a) + (n.a === null) + (n.a == null); }",
      { int32: ["[1, 2]"] },
    ],
    [
      "undefined in a place of arrays",
      "function N() { } N.prototype.fill = function () { this.a = [1, 2]; }; function result() { var n = new N(), s = thrown(function () { return n.a.length; }) + (n.a === undefined) + typeof n.a; n.fill(); return s + all(n.a) + typeof n.a; }",
      { int32: ["[1, 2]"] },
    ],
    [
      "null and undefined in a place of arrays",
      "function N(a) { this.a = a; } function all3(n) { return thrown(function () { return n.a.length; }) + thrown(function () { return n.a[1]; }) + (n.a === null) + (n.a === undefined) + (n.a == null) + typeof n.a; } function result() { return all3(new N(null)) + all3(new N(undefined)) + all3(new N([1, 2])); }",
      { int32: ["[1, 2]"] },
    ],
    [
      "arrays in arrays",
      "function result() { var a = [[1, 2], [3], null]; var s = ''; for (var i = 0; i < 2; i++) for (var j = 0; j < a[i].length; j++) s += a[i][j]; return s + (a[2] === null) + (a[0] === a[0]) + thrown(function () { return a[2][0]; }); }",
      { fixed: ["[[1, 2], [3], null]"], int32: ["[1, 2]", "[3]"] },
    ],
    [
      "an array that a closure, a generator and a loop share",
      "function result() { var a = [4, 5], s = ''; function f() { return a[1]; } function* g() { yield a[0]; yield a.length; } for (var x of g()) s += x; for (var i = 0; i < 3; i++) { var b = [i, 1]; s += b[0] + f(); } return s; }",
      { int32: ["[4, 5]", "[i, 1]"] },
    ],
  ])("answers for %s", (_, body, claims) => same(body, claims));

  it("reads a length that only the second array has", () =>
    same(
      `function N() { this.a = [1]; } N.prototype.size = function () { return this.a.length; };
        function result() { var n = new N(), s = n.size(); n.a[4000000000] = 2; s += " " + n.size(); n.a.push(3); s += " " + n.size(); n.a.length = 1e7; s += " " + n.size(); n.a[-1] = 5; n.a.length = 0; return s + " " + n.size() + n.a[-1]; }`,
      {},
    ));

  it.each([1, 2, 3, 4])("answers random program %i as node does", async (seed) => {
    const source = randomArrayProgram(seed, 8);
    const { wrong, thrown, fixed, ofInt32 } = checkArrays(`${source}\ntest();`);
    expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
    expect(fixed.length).toBeGreaterThan(ofInt32.length);
    expect(ofInt32.length).toBeGreaterThan(0);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
