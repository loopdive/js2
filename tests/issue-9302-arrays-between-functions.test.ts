// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9302) An ordinary array of numbers that goes into a function or comes out of one stays memory of numbers. Each
 * program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const SUM = "function sum(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }\n";
const MAKE = "function make(n) { const a = []; for (let i = 0; i < n; i++) a.push(i * 1.5 - 3); return a; }\n";
const TOLD = "const told = (x) => (x !== x ? 7 : x);\n";

/** Every array stays memory of numbers. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "a filled array (#9377) as an argument and as a result": [
    `function make(n) { return Array(n).fill(2); }
     function total(a) { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }`,
    "const a = make(5); a[1] = 7; return total(a) + total(new Array(3).fill(4)) * 100;",
  ],
  "a parameter": [SUM, "const a = [1, 2.5]; a.push(4); return sum(a) + sum(a) * 10;"],
  "a literal as the argument": [SUM, "return sum([1, 2, 3]) + sum([]) * 10 + sum([0.5]);"],
  "a result": [MAKE, "const a = make(9); return a.length * 100 + a[8] + a[0];"],
  "a result as the argument": [SUM + MAKE, "return sum(make(5)) + sum(make(0));"],
  "a result that is dropped": [MAKE, "make(5); return make(3).length;"],
  "a result handed on": [
    `${MAKE}function twice(n) { return make(n * 2); }\nfunction same(a) { return a; }`,
    "const a = same(twice(3)); a[1] = 9; const b = same(a); return b[1] * 10 + a.length;",
  ],
  "a parameter of two callers": [
    `${SUM}function other(x) { const b = [x, x]; return sum(b); }`,
    "const a = [1]; return sum(a) + other(4) * 10;",
  ],
  "an array the function lengthens": [
    `${SUM}function grow(a, n) { for (let i = 0; i < n; i++) a.push(i + 0.5); }`,
    "const a = [1]; grow(a, 40); return sum(a) + a.length * 1000;",
  ],
  "an array the function stores into": [
    "function set(a) { for (let i = 0; i < a.length; i++) a[i] = a[i] * 2; return a; }",
    "const a = [1, 2, 3]; const b = set(a); b[0] = 50; return a[0] + a[1] * 100 + a[2] * 1000;",
  ],
  "one array as two arguments": [
    "function both(a, b) { let s = 0; for (let i = 0; i < a.length && i < 20; i++) { s += a[i]; b.push(a[i] + 1); } return s; }",
    "const a = [1, 2]; return both(a, a) + a.length * 1000;",
  ],
  recursion: [
    `${SUM}function down(a, n) { if (n > 0) { a.push(n); down(a, n - 1); } return a; }`,
    "const a = []; return sum(down(a, 6)) + down(a, 2).length * 100;",
  ],
  "a read past the end": [
    `function pick(a, i) { return a[i] * 2; }`,
    "const a = [1, 2]; const x = pick(a, 5); const y = pick(a, -1); return pick(a, 1) + (x === x ? 10 : 20) + (y === y ? 100 : 200);",
  ],
  "a callback": [
    "function add(a) { let s = 0; a.forEach((x) => { s += x; }); return s; }\nfunction next(a) { return a.map((x) => x + 1); }",
    "const a = [1, 2, 4]; return add(next(a)) * 10 + add(a);",
  ],
  "one of two arrays": [
    `${SUM}function make(n) { const a = [n]; if (n > 2) return a; return [n, n]; }`,
    "return sum(make(1)) + sum(make(5)) * 10;",
  ],
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "an array that a function lengthens beyond another one": [
    `${TOLD}function grow(a) { for (let i = 0; i < 9; i++) a.push(i); }`,
    "const a = [1, 2]; const b = [3, 4]; grow(a); let s = 0; for (let i = 0; i < a.length; i++) s += b[i]; return told(s);",
  ],
  "an array lengthened under its other name": [
    `${TOLD}function same(a) { return a; }`,
    "const a = [1, 2]; const b = [3, 4]; const c = same(a); c.push(5); c[3] = 6; let s = 0; for (let i = 0; i < a.length; i++) s += b[i]; return told(s);",
  ],
  "a gap made in the function": [
    `${TOLD + SUM}function gap(a) { a[a.length + 2] = 1; }\nfunction holes(a) { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] === undefined) c++; return c; }`,
    "const a = [1, 2]; const before = sum(a); gap(a); return before + holes(a) * 10 + told(sum(a)) * 100;",
  ],
  "a gap made by the caller": [
    `${TOLD + SUM}function empty(a, i) { const x = a[i]; return x === undefined ? 7 : x; }`,
    "const a = [1]; let s = empty(a, 0); a[3] = 5; s += empty(a, 1) * 10 + empty(a, 9) * 100; return s + told(sum(a));",
  ],
  "a callback that lengthens the other parameter": [
    "function run2(a, b) { let s = 0; a.forEach((x) => { s += x; if (b.length < 40) b.push(x); }); return s; }",
    "const a = [1, 2]; return run2(a, a) + a.length * 100;",
  ],
  "a callback that calls what lengthens it": [
    "function add(b, x) { b.push(x); }\nfunction run2(a, b) { let s = 0; a.forEach((x) => { s += x; if (b.length < 40) add(b, x); }); return s; }",
    "const a = [1, 2]; return run2(a, a) + a.length * 100;",
  ],
  "a function that takes elements away": [
    `${SUM}function last(a) { return a.pop(); }`,
    "const a = [1, 2, 3]; const x = last(a); let s = 0; for (let i = 0; i < 3; i++) if (a[i] === undefined) s++; return x + s * 10 + sum(a) * 100;",
  ],
  "a parameter that also gets strings": [
    "function first(a) { return a[0] + a[1]; }",
    `const s = first(["1", "2"]); return s.length + first([3, 4]) * 10;`,
  ],
  "a parameter that also gets a string": [
    "function size(a) { return a.length; }",
    `return size("abc") + size([1]) * 10;`,
  ],
  "a parameter that also gets nothing": [
    "function size(a) { return a ? a.length : 9; }",
    "return size() + size([1]) * 10 + size(null) * 100;",
  ],
  "an argument that is missing": [
    "function size(a, b) { return b === undefined ? a.length : b.length * 10; }",
    "return size([1, 2]) + size([1], [1, 2, 3]);",
  ],
  "a string stored in the function": [
    "function put(a) { a[0] = 'x'; }",
    "const a = [1, 2]; put(a); return typeof a[0] === 'string' ? 1 : 2;",
  ],
  "a property of the array": [SUM, "const a = [1, 2]; a.extra = 5; return sum(a) + a.extra * 10;"],
  "a parameter that is written": [
    "function f(a) { if (a.length > 1) a = [9]; return a[0]; }",
    "return f([1, 2]) + f([3]) * 10;",
  ],
  "the arguments object": [
    "function f(a) { arguments[0] = [8, 8]; return a.length + arguments.length * 10; }",
    "return f([1, 2, 3]);",
  ],
  "a result that may be missing": [
    "function f(n) { if (n > 2) return [n]; }",
    "return (f(1) === undefined ? 1 : 2) + f(5)[0] * 10;",
  ],
  "a function used as a value": [SUM, "const f = sum; const a = [1, 2]; return f(a) + sum(a) * 10;"],
  "a spread call": [SUM, "const all = [[1, 2]]; return sum(...all) + sum([4]);"],
  "a new object of the function": [
    "function Box(a) { this.a = a; }",
    "const b = new Box([1, 2]); b.a.push(4); return b.a.length + b.a[2] * 10;",
  ],
  "an array kept by the function": [
    `let kept = [];\n${SUM}function keep(a) { kept = a; return a.length; }`,
    "const a = [1, 2]; keep(a); kept.push(5); return sum(a) + a.length * 10;",
  ],
  "an array captured by a closure": [
    "function later(a) { return () => a.length; }",
    "const a = [1, 2]; const f = later(a); a.push(3); return f();",
  ],
  "a generator": [
    "function* each(a) { for (let i = 0; i < a.length; i++) yield a[i]; }",
    "let s = 0; const a = [1, 2, 4]; for (const x of each(a)) { s += x; if (a.length < 6) a.push(1); } return s;",
  ],
  identity: [
    "function same(a, b) { return a === b; }",
    "const a = [1]; return (same(a, a) ? 1 : 2) + (same(a, [1]) ? 10 : 20);",
  ],
  "a default that is the array": [
    "function f(a, b = a) { return a.length + b[0]; }",
    "return f([1, 2]) + f([1], [8]) * 10;",
  ],
  "a default that shortens the array": [
    "function f(a, n = a.pop()) { return a.length; }",
    "const a = [1, 2]; f(a); const x = a[1]; return x === undefined ? 1 : 2;",
  ],
  "a default that opens a gap": [
    "function f(a, n = (a[3] = 1)) { let c = 0; for (let i = 0; i < a.length; i++) if (a[i] === undefined) c++; return c; }",
    "return f([5]);",
  ],
  "a default that makes an array of it": [
    "function f(a, b = a.slice(1)) { return a.length * 10 + b.length; }",
    "return f([1, 2]);",
  ],
  "a pattern whose default is the array": [
    "function f(a, { b = a } = {}) { b.push(1); return a.length; }",
    "return f([1, 2]);",
  ],
  "a call with a spread for the result": [
    `${SUM}function make(n) { return [n, 2]; }`,
    "const n = [4]; return sum(make(...n)) + sum(make(1)) * 10;",
  ],
  "a default": ["function f(a = [5, 6]) { return a[1]; }", "return f() + f([1, 2]) * 10;"],
  "a rest parameter": ["function f(...a) { return a.length + a[0]; }", "return f(4, 5, 6);"],
  "an inherited element": [
    "Object.prototype[5] = 3;\nfunction at(a, i) { return a[i]; }",
    "const x = at([1, 2], 5); delete Object.prototype[5]; return x;",
  ],
  "minus zero and infinities": [
    "function f(a) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.atan(1 / a[i]); return s; }",
    "return f([-0, 1 / 0, 0, -1 / 0, -0]);",
  ],
};

describe.each(["wasmgc", "linear"] as const)("arrays between functions on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };

  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, program) => void (await compare(program)));
});
