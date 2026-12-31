// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9978) `array.fill(value, start, end)` and `array.set(source, offset)` keep a typed array memory of numbers. Each
 * program runs compiled and in the JS engine; without `fill(value, undefined, end)`, where Node 22 ignores the end.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";

const TYPES = ["Int8", "Uint8", "Int16", "Uint16", "Int32", "Uint32", "Float32", "Float64"].map((t) => `${t}Array`);
/** Hashes the elements of `array` without an array or a text of its own. */
const see = (array: string): string =>
  `for (let i = 0; i < ${array}.length; i++) h = (h * 31 + ((${array}[i] * 4) | 0) + (${array}[i] < 0 ? 5 : 0)) | 0;`;
const hashed = (module: string, body: string): NumberProgram => [module, `let h = 7; ${body} return h;`];
const VALUES = "[0, 1.5, -1, 200, 70000, 4294967295, 1e300, 3]";
const EDGES = [-9, -5, -2, -0.5, 0, 1.9, 4, 5, 9, 4294967297, NaN, Infinity, -Infinity];
const over = (values: readonly unknown[], statement: (value: unknown) => string): string =>
  values.map(statement).join("\n");
const make = (body: string): string => `function make(n) { const a = new Int16Array(n); ${body} return a; }`;

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "every range": hashed(
    "const X = new Int32Array(5);",
    over(EDGES, (from) => `X.fill(0); X.fill(7, ${from}); ${see("X")}`) +
      over(EDGES, (to) => `X.fill(0); X.fill(7, 1, ${to}); ${see("X")} X.fill(8, ${to}, -1); ${see("X")}`),
  ),
  "a range that the program computes": hashed(
    "const X = new Uint8Array(9);",
    `for (let k = -10; k < 10; k++) { X.fill(k, k, k + 3); X.fill(k + 100, k / 2); ${see("X")} }`,
  ),
  "places that are missing elements": hashed(
    "const X = new Int32Array(4); const Y = new Int32Array([1, 2]);",
    `for (let k = 1; k < 3; k++) { X.fill(k, Y[k]); ${see("X")} X.fill(5, 1, Y[k]); ${see("X")} X.set(Y, Y[k]); ${see("X")} }`,
  ),
  "a value converted once": hashed(
    "const X = new Uint16Array(4); let calls = 0; function next() { calls++; return calls * 70000.5; }",
    `X.fill(next(), next() - 140000, next()); ${see("X")} h += calls;`,
  ),
  "a fill of an array that is a value": hashed(
    make("a.fill(3, 1); a.fill(4, -1);"),
    `for (let n = 1; n < 5; n++) { const x = make(n); ${see("x")} }`,
  ),
  "each type into each other": hashed(
    TYPES.map((type) => `const ${type}From = new ${type}(${VALUES}); const ${type}To = new ${type}(9);`).join("\n"),
    "Float32ArrayFrom[7] = 0 / (started - 1); Float64ArrayFrom[7] = 0 / (started - 1);" +
      TYPES.flatMap((to) => TYPES.map((from) => `${to}To.set(${from}From, 1); ${see(`${to}To`)}`)).join("\n"),
  ),
  "a table": hashed(
    "const T = [1, 2.5, -3]; const X = new Int8Array(5);",
    `X.set(T, 2); ${see("X")} X.set(T); ${see("X")}`,
  ),
  "an array onto itself": hashed(
    "const X = new Int32Array([4, 5, 6]);",
    `X.set(X); X.set(X, 0); ${see("X")} const Y = new Int32Array(3); Y.set(X); Y.set(Y); ${see("Y")}`,
  ),
  "two that copy each other": hashed(
    "const X = new Int32Array([4, 5, 6]); const Y = new Float64Array([1.5, 2, 3]);",
    `X.set(Y); Y.set(X); ${see("X")} ${see("Y")}`,
  ),
  "a key that may be missing beside them": hashed(
    "const X = new Int32Array(3); const Y = new Int32Array(3); function f(k) { return Y[k] | 0; }",
    "Y.fill(1, 1); X.set(Y); let o = 8; o += 0; h = f(Y[1]) * 10 + f(X[o]);",
  ),
  "arrays that are values": hashed(
    make("a.fill(n);"),
    `const x = new Float32Array(5); x.set(make(2)); x.set(make(3), 2); ${see("x")}
     const y = make(4); y.set(make(2), 1.9); ${see("y")}`,
  ),
  "from a buffer to an array that is a value": hashed(
    "const X = new Int32Array([1, 2, 3]); function grown(n) { const a = new Int32Array(n); a.set(X, n - 3); return a; }",
    `const x = grown(3); ${see("x")} const y = grown(5); ${see("y")}`,
  ),
  "each offset": hashed(
    "const X = new Int32Array(4); const Y = new Int32Array([1, 2, 3]);",
    over(
      [-1, -0.9, 0, 1, 1.9, 2, 5, 4294967296, NaN, Infinity, -Infinity],
      (at) =>
        `try { X.fill(0); X.set(Y, ${at}); ${see("X")} } catch (e) { h = h * 3 + (e instanceof RangeError ? 1 : 2) | 0; }`,
    ),
  ),
  "an array that is too long": hashed(
    "const X = new Int32Array(4); const Y = new Int32Array([1, 2, 3]);",
    `X.fill(9); try { Y.set(X); } catch (e) { h = e instanceof RangeError ? 1 : 2; } ${see("Y")}`,
  ),
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "arrays that a function joins": hashed(
    `${make("a.fill(n);")}
     function join(a, b, n) { const c = new Float32Array(n); c.set(a); c.set(b, a.length); return c; }`,
    `const x = join(make(2), make(3), 5); ${see("x")} const y = make(4); y.set(make(2), 1.9); ${see("y")}`,
  ),
  "a place that a parameter takes from a missing element": hashed(
    "const X = new Int32Array(4); const Y = new Int32Array([1, 2]); function f(to) { X.fill(5, 1, to); }",
    `for (let k = 0; k < 3; k++) { X.fill(k); f(Y[k]); ${see("X")} f(0 / (started - 1)); ${see("X")} }`,
  ),
  "what `fill` answers": ["const X = new Int32Array(4);", "return X.fill(5, 1).fill(6, 2).length * 10 + X[1] + X[3];"],
  "an end that is `undefined`": ["const X = new Int32Array(4);", "X.fill(5, 1, undefined); return X[0] * 10 + X[3];"],
  "a start that is a text": ["const X = new Int32Array(4);", 'X.fill(5, "2"); return X[1] * 10 + X[2];'],
  "arguments that are spread": [
    "const X = new Int32Array(4); const A = [5, 1, 3];",
    "X.fill(...A); return X[3] * 10 + X[2];",
  ],
  "a literal": ["const X = new Int32Array(4);", "X.set([3, 4], 1); return X[1] * 10 + X[2];"],
  "an array that grows": ["const X = new Int32Array(4); const A = [];", "A.push(5); X.set(A, 1); return X[1];"],
  "a view": [
    "const X = new Int32Array(4);",
    "for (let i = 0; i < 4; i++) X[i] = i; X.set(X.subarray(0, 3), 1); return X[1] * 100 + X[2] * 10 + X[3];",
  ],
  "the key of a map": [
    "const M = new Map(); const X = new Int32Array(2);",
    "X.fill(4); M.set(X, 5); for (const key of M.keys()) key[0] = 7; return M.get(X) * 10 + X[0];",
  ],
  "a method of the program that is called `set`": [
    "const box = { set(a) { a.extra = 5; this.a = a; } };",
    "const x = new Int32Array(3); box.set(x); return box.a.extra + x.length;",
  ],
  "such a method that hands it on": [
    "class Box { set(a) { this.a = a; } } function put(b, a) { b.set(a); return b.a[1]; }",
    "const x = new Float64Array(3); x.fill(2, 1); return put(new Box(), x) + (x[7] === undefined ? 10 : 20);",
  ],
  "a method that the program replaced": [
    "const X = new Int32Array(2); const Y = new Int32Array(2); X.set = function (a) { a.undefined = 9; };",
    "X.set(Y); return Y[Y[5]];",
  ],
  "a method replaced by its name": [
    'const X = new Int32Array(2); const Y = new Int32Array(2); X["set"] = function (a) { a.undefined = 9; }; function f(k) { return Y[k] | 0; }',
    "X.set(Y); return f(Y[5]);",
  ],
  "a method of the prototype": [
    "Float64Array.prototype.set = function (a) { a.undefined = 9; }; const X = new Float64Array(2); const Y = new Int32Array(2); function f(k) { return Y[k] | 0; }",
    "X.set(Y); return f(Y[5]);",
  ],
};

describe.each(["wasmgc", "linear"] as const)("range writes of typed arrays on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("like the JS engine: %s", async (_name, program) => {
    await compare(program);
  });
});
