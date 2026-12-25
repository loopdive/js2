// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9091: a typed array a function allocates is memory of numbers too, also where functions pass it on and return it.
 * Each program runs on both backends against the same source in the JS engine. The second table holds programs that see
 * more of the array than its numbers, which keep the realm's.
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
const WRAP = (type: string): Program => [
  `const V = new Float64Array([1, 200.75, 70000, 2147483648, 4294967299, 1e20, -0.5]); function store(a, v) { a[0] = v; a[1] = -v; a[2] += v; a[2]--; return a; }`,
  `let s = 0; for (let i = 0; i < V.length; i++) { const v = V[i]; const a = store(new ${type}(3), v); s = (s * 7 + (a[0] || 0) + (a[1] || 0) * 3 + (a[2] || 0) * 5) % 1000003; } return s;`,
];

const VALUES: Record<string, Program> = {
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
    ].map((type) => [`stores into a ${type}`, WRAP(type)]),
  ),
  "a parameter and a result": [
    `${SUM} function times(a, k) { for (let i = 0; i < a.length; i++) a[i] = i * k; return a; }`,
    `const a = new Uint8Array(100); const b = times(a, 7); return sum(b) + a[3];`,
  ],
  "one array under two names": [
    `function put(a, b, i) { a[i] = 5; return b[i] + 1; }`,
    `const a = new Int32Array(3); const b = new Int32Array(3); return put(a, a, 1) * 10 + put(a, b, 2);`,
  ],
  "a length computed at run time": [
    `${SUM} function ones(n) { const a = new Uint16Array(n * 2); a.fill(1); return a; }`,
    `let s = 0; for (let n = 0; n < 5; n++) s = s * 10 + sum(ones(n)); return s;`,
  ],
  "a length that is no index": [
    `function make(n) { const a = new Float64Array(n); return a.length; }`,
    `return make(2.9) * 100 + make(NaN) * 10 + make(-0.5);`,
  ],
  "elements given as numbers": [
    `${SUM} function make(x) { return new Uint8Array([x, x * 2, 300, -1.5]); }`,
    `return sum(make(100)) * 10 + make(3)[3];`,
  ],
  "no elements": [
    `${SUM}`,
    `const a = new Int8Array([]); const b = new Int8Array(0); return sum(a) + sum(b) + a.length;`,
  ],
  "missing elements": [
    `function read(a, i) { const v = a[i]; return (v === undefined ? 1 : 0) + (a[i] | 0) * 10 + (a[i] + 1 > 0 ? 100 : 0); }`,
    `const a = new Uint8Array([4, 5]); return read(a, 1) + read(a, 2) * 3 + read(a, -1) * 5 + read(a, 0.5) * 7;`,
  ],
  "stores out of range": [
    `${SUM} function put(a, i) { a[i] = 9; a[i] += 2; a[i]++; return a; }`,
    `const a = new Uint8Array(3); put(a, 3); put(a, -1); put(a, 1.5); put(a, 2 ** 32); put(a, NaN); return sum(a) * 10 + a.length;`,
  ],
  "a missing key reads nothing": [
    `function look(a, b, i) { return b[a[i]] + 1; }`,
    `const a = new Uint8Array([1]); const b = new Float64Array([1, 2]); const v = look(a, b, 5); return look(a, b, 0) * 10 + (v === v ? 1 : 2);`,
  ],
  "a recursive sort": [
    `function order(a, lo, hi) { if (lo >= hi) return; const p = a[(lo + hi) >> 1]; let i = lo, j = hi; while (i <= j) { while (a[i] < p) i++; while (a[j] > p) j--; if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } } order(a, lo, j); order(a, i, hi); }`,
    `const a = new Int32Array(200); for (let i = 0; i < 200; i++) a[i] = (i * 7919) % 211 - 100; order(a, 0, 199); let s = 0; for (let i = 0; i < 200; i++) s = (s * 31 + a[i]) % 1000003; return s;`,
  ],
  "an array of an iteration": [
    `${SUM}`,
    `let s = 0; for (let i = 0; i < 6; i++) { const a = new Uint32Array(i); for (let j = 0; j < i; j++) a[j] = s + j; s = sum(a) % 1000; } return s;`,
  ],
  "a result that is read at once": [
    `function pair(x) { const p = new Float64Array(2); p[0] = x; p[1] = -x; return p; }`,
    `return pair(3)[0] * 10 + pair(4)[1] + pair(5).length;`,
  ],
  "a result nobody reads": [
    `function clear(a) { a.fill(3); return a; }`,
    `const a = new Uint8Array(4); clear(a); return a[0] + a[3];`,
  ],
  "one of two results": [
    `function pick(a, b, x) { if (x) return a; return b; }`,
    `const a = new Uint8Array([1]); const b = new Uint8Array([2]); return pick(a, b, 1)[0] * 10 + pick(a, b, 0)[0];`,
  ],
  "an element that is a parameter of numbers": [
    `function rot(x, n) { return (x >>> n) | (x << (32 - n)); } function mix(w, i) { return (rot(w[i], 7) ^ rot(w[i + 1], 9)) >>> 0; }`,
    `const w = new Uint32Array([0x80000001, 0xdeadbeef]); return mix(w, 0) % 100003;`,
  ],
  "float32 elements round": [
    `function half(a, i) { a[i] = a[i] / 3; return a[i] + 0; }`,
    `const a = new Float32Array([1, 2]); return half(a, 0) * 1e6 + half(a, 1);`,
  ],
  "a sum of large integers": [
    `function add(a) { return (a[0] + a[1] + a[2]) | 0; } function whole(a) { return a[0] + a[1]; }`,
    `const a = new Uint32Array([4294967295, 4294967295, 9]); return add(a) + whole(a);`,
  ],
  "a length out of other lengths": [
    `function joined(a, b) { const r = new Uint8Array(a.length + b.length); for (let i = 0; i < a.length; i++) r[i] = a[i]; for (let i = 0; i < b.length; i++) r[a.length + i] = b[i]; return r; } ${SUM}`,
    `const r = joined(new Uint8Array([1, 2]), new Uint8Array([3])); return sum(r) * 10 + r.length;`,
  ],
  "a length counted in a variable": [
    `function longer(a) { let n = a.length; n += 1; const r = new Int16Array(n); return r.length; }`,
    `return longer(new Uint8Array(6));`,
  ],
  "the least element": [
    `function min(a) { let m = Infinity; for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i]; return m; }`,
    `return min(new Float64Array([3, -4, 5]));`,
  ],
};

/** The realm makes the error. */
const THROWS: Record<string, Program> = {
  "a length no array can have": [
    `function make(n) { const a = new Float64Array(n); a[0] = 1; return a; }`,
    `let s = 0; for (const n of [-1, 2 ** 53, -Infinity]) { try { s += make(n)[0]; } catch (e) { s += e instanceof RangeError ? 10 : 100; } } return s;`,
  ],
  "a constant length no array can have": [
    `function make() { const a = new Float64Array(-1); return a[0]; }`,
    `try { return make(); } catch (e) { return e instanceof RangeError ? 1 : 2; }`,
  ],
};

const REALM: Record<string, Program> = {
  "an element compared with undefined": [
    `function count(a) { let i = 0; while (a[i] !== undefined) i++; return i; }`,
    `return count(new Uint8Array(4));`,
  ],
  "an element or something else": [
    `function sum(a, n) { let s = 0; for (let i = 0; i < n; i++) s += a[i] || 3; for (let i = 0; i < n; i++) s += a[i] ?? 5; return s; }`,
    `return sum(new Uint8Array([1, 0]), 3);`,
  ],
  "a use before the declaration": [
    `function size(a) { return a.length; }`,
    `try { size(a); const a = new Uint8Array(2); return a[0]; } catch (e) { return e instanceof ReferenceError ? 5 : 6; }`,
  ],
  "a use in another case": [
    ``,
    `let s = 0; for (const k of [1, 2]) switch (k) { case 1: const a = new Uint8Array(2); s += a.length; break; case 2: try { a[0] = 1; } catch (e) { s += 10; } } return s;`,
  ],
  "a loop over its elements": [
    `function sum(a) { let s = 0; for (const v of a) s += v; return s; }`,
    `const a = new Int32Array([1, 2]); return sum(a);`,
  ],
  "elements read beside a closure": [
    `function sum(a) { let s = 0; const add = (i) => { s += a[i]; }; for (let i = 0; i < a.length; i++) add(i); return s; }`,
    `return sum(new Int32Array([1, 2]));`,
  ],
  "elements added where a prototype changed": [
    `Uint8Array.prototype.own = 1; function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }`,
    `return sum(new Uint8Array([1, 2]));`,
  ],
  "elements added beside a store of a string": [
    `function sum(a, v) { a[0] = v; let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }`,
    `return sum(new Uint8Array([1, 2]), "7");`,
  ],
  "elements added at a key of any type": [
    `function sum(a, keys) { let s = 0; for (const k of keys) s += a[k]; return s; }`,
    `return sum(new Uint8Array([1, 2]), ["1", 0]);`,
  ],
  "stored in an object": [
    `function make() { const a = new Uint8Array(3); const o = { a }; o.a[1] = 7; return o; }`,
    `return make().a[1] + make().a.length;`,
  ],
  "captured by a closure": [
    `function make() { const a = new Uint8Array(3); const put = (i) => { a[i] = i; }; put(2); return a; }`,
    `const a = make(); return a[2];`,
  ],
  compared: [
    `function same(a, b) { return a === b ? 1 : 2; }`,
    `const a = new Uint8Array(3); const b = new Uint8Array(3); return same(a, b) * 10 + same(a, a);`,
  ],
  "two types in one parameter": [
    `${SUM}`,
    `const a = new Uint8Array([300]); const b = new Int8Array([200]); return sum(a) * 1000 + sum(b);`,
  ],
  "an ordinary array beside it": [`${SUM}`, `const a = new Uint8Array([3]); return sum(a) + sum([1, 2]);`],
  "other methods": [
    `function tail(a) { const b = a.subarray(1); b[0] = 9; return b; }`,
    `const a = new Uint8Array([1, 2, 3]); return tail(a)[0] + a[1] + a.slice(0, 2).length + a.indexOf(3);`,
  ],
  "a variable that takes another": [
    `${SUM}`,
    `let a = new Uint8Array([1]); const b = new Uint8Array([2]); a = b; a[0]++; return sum(a) + sum(b);`,
  ],
  "a parameter that is written": [
    `function first(a) { a = new Uint8Array([8]); return a[0]; }`,
    `const a = new Uint8Array([1]); return first(a) + a[0];`,
  ],
  "an argument left out": [
    `function size(a) { return a === undefined ? 0 : a.length; }`,
    `const a = new Uint8Array(4); return size(a) + size();`,
  ],
  "a key that is no number": [
    `function read(a, k) { return a[k]; }`,
    `const a = new Uint8Array(4); return read(a, "length") + read(a, 0);`,
  ],
  "a copy of another array": [
    `function copy(a) { const b = new Uint8Array(a); b[0]++; return b; }`,
    `const a = new Uint8Array([4]); const b = copy(a); return a[0] * 10 + b[0];`,
  ],
  "clamped elements": [
    `function put(a, v) { a[0] = v; return a[0]; }`,
    `const a = new Uint8ClampedArray(1); return put(a, 300) * 1000 + put(a, -4) + put(a, 1.5);`,
  ],
  "a length that is a string": [
    `function make(n) { const a = new Uint8Array(n); return a.length; }`,
    `return make("3");`,
  ],
  "a changed prototype": [
    `Uint8Array.prototype.fill = function () { return this; }; function make() { const a = new Uint8Array(2); a.fill(3); return a; }`,
    `return make()[0];`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("#9091 typed arrays that are values (%s)", (backend: Backend) => {
  it.each(Object.entries(VALUES))("%s: memory of numbers", async (_name, program) => {
    const source = sourceOf(program);
    const { value, realm } = await build(source, backend);
    expect(value).toBe(expected(source));
    expect(realm).toBe(false);
  });
  it.each(Object.entries({ ...THROWS, ...REALM }))("%s: beside the realm", async (_name, program) => {
    const source = sourceOf(program);
    expect((await build(source, backend)).value).toBe(expected(source));
  });
});
