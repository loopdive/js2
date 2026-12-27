// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8886: a module's typed arrays and number tables are memory of numbers on the Prepared path, and a parameter every
 * call gives a number is one. Each program runs on both backends against the same source in the JS engine. The second
 * table holds programs that see more of the array than its numbers, which keep the realm's.
 */
import { describe, expect, it } from "vitest";
import type { Backend } from "./helpers/neutral-programs.js";
import {
  buildNumberProgram as build,
  expectedNumber as expected,
  type NumberProgram as Program,
  numberProgramSource as sourceOf,
} from "./helpers/number-programs.js";

const BUFFERS: Record<string, Program> = {
  "stores wrap to a signed byte": [
    `const X = new Int8Array(4);`,
    `X[0] = 200; X[1] = -129; X[2] = 1.9; X[3] = NaN; return X[0] * 1000 + X[1] * 10 + X[2] + X[3];`,
  ],
  "stores wrap to an unsigned byte": [
    `const X = new Uint8Array(3);`,
    `X[0] = 300; X[1] = -1; X[2] = 1e20; return X[0] * 1000 + X[1] + X[2];`,
  ],
  "stores wrap to 16 bits": [
    `const X = new Int16Array(2); const Y = new Uint16Array(2);`,
    `X[0] = 40000; Y[0] = 70000; X[1] = 7; Y[1] = -7; return X[0] + Y[0] * 3 + X[1] * 5 + Y[1];`,
  ],
  "stores wrap to 32 bits": [
    `const X = new Int32Array(2); const Y = new Uint32Array(2);`,
    `X[0] = 4294967295; Y[0] = -1; X[1] = 2 ** 40 + 5; Y[1] = 2 ** 53; return X[0] * 7 + Y[0] + X[1] + Y[1];`,
  ],
  "a float32 rounds and a float64 keeps": [
    `const X = new Float32Array(2); const Y = new Float64Array(2);`,
    `X[0] = 0.1; Y[0] = 0.1; Y[1] = -0; return X[0] * 1e9 + Y[0] + (1 / Y[1] < 0 ? 5 : 6);`,
  ],
  "elements given as literals": [
    `const X = new Uint32Array([1, 0xffffffff, -1, 2.5]); const Y = new Int8Array([200, -3]); const Z = new Float32Array([0.1]);`,
    `let s = 0; for (let i = 0; i < 4; i++) s += X[i]; return s + Y[0] * 3 + Y[1] + Z[0];`,
  ],
  "a table": [
    `const T = [1.5, -2, 0, -0, 7];`,
    `let s = 0; for (let i = 0; i < T.length; i++) s = s * 3 + T[i]; return s + (1 / T[3] < 0 ? 1 : 2);`,
  ],
  "an index out of range": [
    `const X = new Int32Array(3);`,
    `let i = 3; X[i] = 5; X[-1] = 6; X[1.5] = 7; X[2 ** 33] = 8; const a = X[i] + 1; const b = X[i] | 0; const c = X[-1] * 1; return (a === a ? 1 : 0) + b * 2 + (c === c ? 4 : 0) + X[0] + X[1] + X[2];`,
  ],
  "a missing element is seen": [
    `const X = new Int32Array(3);`,
    `let i = 3; const v = X[i]; const w = X[i - 1]; return (v === undefined ? 1 : 0) + (w === undefined ? 2 : 0) + (typeof X[i] === "undefined" ? 4 : 0) + (X[i] === undefined ? 8 : 0);`,
  ],
  "a missing element is a key no element has": [
    `const X = new Int32Array([1, 2]); const Y = new Float64Array(3);`,
    `let i = 2; const v = Y[X[i]] + 1; return v === v ? 1 : 2;`,
  ],
  "two missing elements are equal": [
    `const X = new Uint8Array(3); const Y = new Int32Array(3);`,
    `let i = 3; Y[0] = 256; return (X[i] === Y[i] ? 1 : 0) + (X[i] === Y[0] ? 2 : 0) + (X[0] !== Y[1] ? 4 : 0) + (X[i] == X[i + 1] ? 8 : 0);`,
  ],
  "two missing floats are equal": [
    `const X = new Float64Array(3);`,
    `let i = 3; X[0] = NaN; return (X[i] === X[i + 1] ? 1 : 0) + (X[0] === X[0] ? 2 : 0);`,
  ],
  "a local that may hold a missing element": [
    `const X = new Int32Array([4, 5]);`,
    `let n = 0; for (let i = 0; i < 4; i++) { const v = X[i]; if (v > 4) n += v; if (v !== 4) n += 100; if (!v) n += 1000; } return n;`,
  ],
  "a local compared with a missing element": [
    `const X = new Int32Array([4, 5]);`,
    `let i = 2; const v = X[i]; return v === X[i + 1] ? 1 : 2;`,
  ],
  "compound stores and updates": [
    `const X = new Uint8Array(4);`,
    `X[0] = 250; X[0] += 10; X[1]--; const o = X[1]++; const p = ++X[2]; X[9]++; X[3] ^= 511; return X[0] + X[1] * 3 + o * 5 + p * 7 + X[3] * 11;`,
  ],
  "a bitwise sum of elements": [
    `const X = new Uint32Array([4294967295, 4294967295, 7]); const Y = new Int32Array([-5]);`,
    `let i = 0; return ((X[i] + X[i + 1] + X[i + 2] - Y[i]) | 0) + (X[i + 3] | 0) + ((X[i] + 1.5) | 0) + (X[0] >>> 1);`,
  ],
  "the index is evaluated once, before the value": [
    `const X = new Int32Array(8); let n = 0; function next() { return n++; }`,
    `X[next()] = next(); X[next()] += next(); X[next()]++; return X[0] + X[2] * 10 + X[4] * 100 + n * 1000;`,
  ],
  "an assignment's value is what was assigned": [
    `const X = new Uint8Array(2);`,
    `const v = (X[0] = 300.5); return v + X[0];`,
  ],
  "stored values that are not known to be numbers": [
    `const X = new Int32Array(4); const s = "az";`,
    `const o = { k: 9 }; for (let i = 0; i < 2; i++) X[i] = s.charCodeAt(i); X[2] = o.k; return X[0] * 1000 + X[1] + X[2];`,
  ],
  "numbers go to users of any value": [
    `const X = new Int32Array([4, 5]);`,
    `const a = []; a.push("x"); a.push(X[1]); const m = new Map(); let i = 1; m.set(X[i], 3); return a[1] + m.get(5) + String(X[0]).length;`,
  ],
  "functions, closures and methods share it": [
    `const X = new Int32Array(2); function put(v) { X[0] = v; } const add = (v) => { X[1] += v; };`,
    `put(4); add(3); [1, 2].forEach((v) => { X[1] += v; }); const o = { get() { return X[0] + 1; } }; return o.get() * 10 + X[1];`,
  ],
  "it is not there before its declaration": [
    `let r = 0; function early() { try { return X[0]; } catch (e) { return e instanceof ReferenceError ? 7 : 8; } } r = early(); const X = new Int32Array(1);`,
    `return r * 10 + early();`,
  ],
  variables: [
    `var X = new Int32Array(4), T = [3, 4]; let Y = new Float64Array(2);`,
    `X[1] = 5; Y[0] = 0.5; return X[1] + Y[0] + T[1] * 10;`,
  ],
  "a `let` that is not there yet": [
    `let r = 0; function early() { try { return X[0]; } catch (e) { return e instanceof ReferenceError ? 7 : 8; } } r = early(); let X = new Int32Array(1);`,
    `return r * 10 + early();`,
  ],
  "a function called only after a `var`": [
    `function get() { return X[0]; } function twice() { return get() * 2; } var X = new Int32Array([4]); var r = twice();`,
    `return r + get();`,
  ],
  "a length from constants": [
    `const N = 4; const M = N * (N + 1); const X = new Uint8Array(M);`,
    `X[M - 1] = 3; return X.length * 10 + X[19];`,
  ],
  "a parameter of the same name": [
    `const X = new Uint8Array(4); function f(X) { return X.k; }`,
    `X[0] = 2; return f({ k: 5 }) + X[0];`,
  ],
};

/** A missing element is NaN in a sum and 0 only once ToInt32 takes it. */
const MISSING: Record<string, Program> = {
  "in a sum of integers": [
    `const X = new Int32Array([1, 2, 3]);`,
    `let s = 0; for (let i = 0; i <= 3; i++) s = (s + X[i]) | 0; return s;`,
  ],
  "on both sides of a difference": [
    `const X = new Uint8Array([9, 4]);`,
    `let i = 1; return ((X[i] - X[i + 1]) | 0) * 100 + ((X[i + 1] | 0) ^ 3);`,
  ],
  "through a local into a vector": [
    `const X = new Float64Array([1, 2]);`,
    `const v = [3]; let i = 2; const e = X[i]; v.push(e); return (v[1] === undefined ? 5 : 6) + v[0];`,
  ],
  "beside nested differences": [
    `const X = new Uint32Array([5, 4294967295]);`,
    `return ((X[0] - (X[1] - (X[0] - X[1])) + X[1]) | 0) + ((X[0] - (3 + X[2])) | 0);`,
  ],
  "from a vector into a vector": [
    ``,
    `const a = [1, 2]; const v = [3]; let i = 2; const e = a[i]; v.push(e); return v[1] === undefined ? 5 : 6;`,
  ],
};

/** (#10098) A struct holds their memory: they are values, but nothing reads more of them than the numbers. */
const STRUCTS: Record<string, Program> = {
  "it has another name": [`const X = new Int32Array(4); const Y = X;`, `Y[1] = 5; return X[1] * 1;`],
  "a `var` declared again": [
    `var X = new Int32Array([4]); X[0]++; var X = new Int32Array([6]);`,
    `return X[0] + X.length;`,
  ],
  "a `var` that is stored into": [
    `var X = new Int32Array([4]);`,
    `X = new Int32Array([5, 6]); return X[1] * X.length;`,
  ],
  "a `let` that is stored into": [
    `let X = new Int32Array([4]);`,
    `X = new Int32Array([5, 6]); return X[1] * X.length;`,
  ],
  "a length only known at run time": [
    `let n = 3; n++; const X = new Int32Array(n);`,
    `X[3] = 5; return X[3] + X.length;`,
  ],
};

const REALM: Record<string, Program> = {
  "it is passed on": [
    `const X = new Int32Array(4); function sum(a) { let s = 0; for (const v of a) s += v; return s; }`,
    `X[1] = 5; return sum(X);`,
  ],
  "a `var` read before its declaration": [
    `function early() { return X === undefined ? 7 : X[0]; } var r = early(); var X = new Int32Array([4]);`,
    `return r * 10 + early();`,
  ],
  "a method": [`const X = new Int32Array(4);`, `X[0] = 3; X.reverse(); return X[3] * 1;`],
  "a key that may be a string": [`const X = new Int32Array(4); const k = ["length"];`, `return X[k[0]];`],
  "a stored table": [`const T = [1, 2];`, `T[5] = 3; return T.length;`],
  "a changed Array.prototype": [`const T = [1, 2]; Array.prototype[2] = 9;`, `let i = 2; return T[i] * 1;`],
  "a changed typed array prototype": [
    `const X = new Int32Array(4); Object.defineProperty(Int32Array.prototype, "length", { value: 77 });`,
    `return X.length;`,
  ],
  "a delete in parentheses": [`const T = [1, 2];`, `delete (T[1]); return T.length + (T[1] === undefined ? 5 : 6);`],
  "a table behind a shared iterator": [
    `Object.getPrototypeOf([][Symbol.iterator]()).next = () => ({ done: true, value: 0 });
     const X = new Int32Array([1, 2, 3]);`,
    `return X.length;`,
  ],
  "a length changed over the constructor": [
    `const C = Int32Array; const X = new Int32Array(4);
     Object.defineProperty(Object.getPrototypeOf(C.prototype), "length", { get() { return 5; } });`,
    `return X.length;`,
  ],
};

const NUMBER = `function f(a, b) { return a + b; }`;
const PARAMETERS: Record<string, Program> = {
  "numbers only": [NUMBER, `let s = 0; for (let i = 0; i < 5; i++) s = f(s, i); return s;`],
  "a string from one call": [NUMBER, `return f(1, 2) + f("1", 2).length;`],
  "a missing argument": [NUMBER, `const x = f(1); return x === x ? 1 : f(1, 2);`],
  "an argument from a spread": [NUMBER, `return f(...["a", "b"]).length + f(1, 2);`],
  "a missing element": [
    `const T = [1]; function g(a) { return a === undefined ? 5 : a; }`,
    `let i = 1; return g(T[i]) + g(2);`,
  ],
  arguments: [`function g(a) { arguments[0] = "xy"; return a.length ?? 3; }`, `return g(1);`],
  "a parameter that is assigned a string": [
    `function g(a) { if (a > 1) a = "abc"; return String(a).length; }`,
    `return g(1) + g(2);`,
  ],
  "a function that is a value": [NUMBER + ` const o = { f };`, `return o.f("a", "b").length + f(1, 2);`],
  "a function that calls itself": [
    `function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }`,
    `return fib(12);`,
  ],
  "a result that may be undefined": [
    `function g(a) { if (a) return 1; } function h(v) { return v === undefined ? 7 : v; }`,
    `return h(g(0)) + h(g(1));`,
  ],
  "a bare return beside a number": [
    `function g(a) { if (a) return; return 1; } function h(v) { return v === undefined ? 7 : v; }`,
    `return h(g(0)) + h(g(1));`,
  ],
  "a rest parameter": [`function g(a, ...rest) { return a + rest.length * 10; }`, `return g(1) + g(2, 3, 4) * 100;`],
  "two parameters that swap": [
    `function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }`,
    `let x = 12, y = 18; [x, y] = [y, x]; return gcd(12, 18) * 100 + gcd(x, y + 1);`,
  ],
  "an index through another name": [
    `function g(a) { const b = a; return b[0] === undefined ? 1 : 2; }`,
    `return g(5);`,
  ],
  "a conversion method": [`function g(a) { return a.toString(2).length + a.constructor.name.length; }`, `return g(5);`],
  "an index behind a type test": [`function g(a) { return typeof a === "number" ? a : a[0]; }`, `return g(1) + g(2);`],
  "a bigint": [`function g(a) { return typeof a === "bigint" ? 3 : 4; }`, `return g(5n) + g(5);`],
};

describe.each<Backend>(["wasmgc", "linear"])("#8886 on %s", (backend) => {
  it.each(Object.entries({ ...BUFFERS, ...MISSING }))("memory of numbers: %s", async (_, program) => {
    const source = sourceOf(program);
    const { value } = await build(source, backend);
    expect(value).toBe(expected(source));
  });
  it.each(Object.entries(REALM))("a realm array: %s", async (_, program) => {
    const source = sourceOf(program);
    expect(await build(source, backend)).toMatchObject({ value: expected(source), realm: true });
  });
  it.each(Object.entries(STRUCTS))("a struct: %s", async (_, program) => {
    const source = sourceOf(program);
    expect(await build(source, backend)).toMatchObject({ value: expected(source), realm: false });
  });
  it.each(Object.entries(PARAMETERS))("parameters: %s", async (_, program) => {
    const source = sourceOf(program);
    expect((await build(source, backend)).value).toBe(expected(source));
  });
  it("leaves the zeros of a large array out of the module", async () => {
    const source = sourceOf([
      `const X = new Float64Array(1e5); const Y = new Int32Array([1, 2]);`,
      `return X[99999] + Y[1];`,
    ]);
    const { value, bytes } = await build(source, backend);
    expect(value).toBe(2);
    expect(bytes).toBeLessThan(10_000);
  });
  it("leaves no array behind", async () => {
    const source = sourceOf(BUFFERS["stores wrap to a signed byte"]!);
    expect((await build(source, backend)).realm).toBe(false);
  });
});
