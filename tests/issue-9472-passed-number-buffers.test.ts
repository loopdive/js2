// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9472: a module's typed array that the program passes on is memory of numbers and a value with the same elements. Each
 * program runs on both backends against the same source in the JS engine.
 */
import { describe, expect, it } from "vitest";
import type { Backend } from "./helpers/neutral-programs.js";
import {
  buildNumberProgram as build,
  expectedNumber as expected,
  type NumberProgram as Program,
  numberProgramSource as sourceOf,
} from "./helpers/number-programs.js";

const SUM = `function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }`;

const PASSED: Record<string, Program> = {
  ...Object.fromEntries(
    [
      "Int8Array",
      "Uint8Array",
      "Int16Array",
      "Uint16Array",
      "Int32Array",
      "Uint32Array",
      "Float32Array",
      "Float64Array",
    ].map((type) => [
      `a ${type}`,
      [
        `${SUM} const X = new ${type}(5); function store(a, v) { for (let i = 0; i < a.length; i++) a[i] = v * (i - 1); }`,
        `store(X, 1000.5); X[4] = 7; return sum(X) + X[0] * 3;`,
      ] as const,
    ]),
  ),
  "a `var` and a `let`": [
    `${SUM} var X = new Int32Array([1, 2]); let Y = new Int32Array([3, 4, 5]);`,
    `return sum(X) * 100 + sum(Y);`,
  ],
  "a store through the parameter between two reads": [
    `const X = new Float64Array(4); function put(a, i, v) { a[i] = v; return X[i]; }`,
    `const before = X[2]; const stored = put(X, 2, 5); return before * 100 + stored * 10 + X[2];`,
  ],
  "a store through the name between two reads": [
    `const X = new Float64Array(4); function twice(a, i) { const v = a[i]; X[i] = v + 1; return v * 10 + a[i]; }`,
    `X[1] = 3; return twice(X, 1);`,
  ],
  "a number too large for the range of the name's stores": [
    `const X = new Int32Array(2); function put(a) { a[0] = 2147483647; } `,
    `X[0] = 1; put(X); return X[0] + X[0] + 1;`,
  ],
  "module arrays and local ones in one parameter": [
    `${SUM} const X = new Int32Array([1, 2]);`,
    `const own = new Int32Array([10, 20, 30]); return sum(X) + sum(own) * 100;`,
  ],
  "another name": [`const X = new Int32Array(4);`, `const y = X; y[1] = 5; return X[1] + y.length;`],
  "a result": [
    `const X = new Uint8Array(4); function get() { return X; }`,
    `get()[1] = 300; return X[1] + get().length;`,
  ],
  "stores while the module starts": [
    `const X = new Int32Array(4); function put(a, v) { a[1] += v; } put(X, 4); X[1]++; put(X, 10);`,
    `put(X, 100); return X[1];`,
  ],
  "it is not there before its declaration": [
    `function first(a) { return a[0]; } let r = 0; function early() { try { return first(X); } catch (e) { return e instanceof ReferenceError ? 7 : 8; } } r = early(); const X = new Int32Array([3]);`,
    `return r * 10 + early();`,
  ],
  "a `fill` of a parameter": [
    `${SUM} const X = new Float64Array(3); function ones(a) { a.fill(1.5); }`,
    `ones(X); return sum(X) + X[2];`,
  ],
  "an index out of range": [
    `const X = new Int32Array([4, 5]); function pick(a, i) { return a[i] | 0; }`,
    `return pick(X, 1) * 10 + pick(X, 2) + pick(X, -1);`,
  ],
};

const REALM: Record<string, Program> = {
  "one of the functions sees more": [
    `${SUM} const X = new Int32Array([1, 2]); function last(a) { return a.at(-1); }`,
    `return sum(X) * 10 + last(X);`,
  ],
  "a parameter that gets another array too": [
    `${SUM} const X = new Int32Array([1, 2]);`,
    `return sum(X) * 10 + sum([4, 5]);`,
  ],
  "a parameter that gets another type too": [
    `${SUM} const X = new Int32Array([1, 2]); const Y = new Uint8Array([300]);`,
    `return sum(X) * 10 + sum(Y);`,
  ],
  "a missing key is stored under": [
    `const X = new Int32Array([1, 2]); const K = new Int32Array(1); function at(a, i) { return a[K[i]]; }`,
    `X[K[3]] = 9; return at(X, 3) === 9 ? 1 : 2;`,
  ],
  "a store of a missing key through the parameter": [
    `const X = new Int32Array([1, 2]); const K = new Int32Array(1); function put(a, i, v) { a[K[i]] = v; }`,
    `put(X, 3, 9); return X[K[3]] === 9 ? 1 : 2;`,
  ],
  "it has another name in the module": [`${SUM} const X = new Int32Array([1, 2]); const Y = X;`, `return sum(Y);`],
  "it is passed to a callback": [
    `const X = new Int32Array([1, 2]);`,
    `let s = 0; [X].forEach((a) => { s += a[1]; }); return s;`,
  ],
  "it is compared": [
    `const X = new Int32Array(1); function same(a, b) { return a === b; }`,
    `return same(X, X) ? 1 : 2;`,
  ],
};

/** What the module's own import, under another name, reads before the declaration. */
const SELF_IMPORT = (body: string) => `import { g } from "./main.js";
  let r = g();
  function sum(a) { return a[0] + a.length; }
  function f() { try { return ${body}; } catch (e) { return 9; } }
  var X = new Int32Array([3]);
  export { f as g };
  export function run() { return +(r * 10 + f()); }`;

describe.each<Backend>(["wasmgc", "linear"])("#9472 module arrays passed on (%s)", (backend) => {
  it.each(Object.entries(PASSED))("memory of numbers: %s", async (_name, program) => {
    const source = sourceOf(program);
    expect(await build(source, backend)).toMatchObject({ value: expected(source), realm: false });
  });
  it.each(Object.entries(REALM))("a realm array: %s", async (_name, program) => {
    const source = sourceOf(program);
    expect((await build(source, backend)).value).toBe(expected(source));
  });
  it("a realm array: a module that imports itself calls a function too early", async () => {
    expect((await build(SELF_IMPORT("sum(X)"), backend)).value).toBe(94);
  });
});
