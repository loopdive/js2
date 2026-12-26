// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9173) Function literals whose every call is known: they are called directly and take numbers as numbers. Each
 * program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const PROGRAMS: Readonly<Record<string, NumberProgram>> = {
  "closures made of closures": [
    `const adder = (k) => (x) => (x + k) % 1003; const compose = (f, g) => (x) => g(f(x));`,
    `let f = adder(3); for (let i = 0; i < 20; i++) f = compose(f, adder(i)); let a = 0; for (let i = 0; i < 50; i++) a = f(a + i); return a;`,
  ],
  "a counter": [
    `function counter() { let c = 0; return () => { c++; return c; }; }`,
    `const a = counter(), b = counter(); a(); a(); return a() * 10 + b();`,
  ],
  "a string into one of two calls": [`const add = (a, b) => a + b;`, `return add(1, 2) + add("ab", 1).length;`],
  "a result that may be missing": [
    `const half = (x) => { if (x % 2 === 0) return x / 2; };`,
    `return half(4) + (half(3) === undefined ? 100 : 200);`,
  ],
  "a missing argument": [`const f = (a, b) => (b === undefined ? a : a + b);`, `return f(1) * 100 + f(1, 2);`],
  "an argument too many": [`let n = 0; const f = (a) => a + 1;`, `return f(1, (n = 5)) * 10 + n;`],
  "spread arguments": [`const f = (a, b) => a - b;`, `return f(...[7, 2]);`],
  "two functions at one call": [
    `const inc = (x) => x + 1; const twice = (x) => x * 2;`,
    `let s = 0; for (let i = 0; i < 9; i++) { const f = i & 1 ? inc : twice; s = f(s) + i; } return s;`,
  ],
  "functions of other parameters at one call": [
    `const one = (x) => x + 1; const two = (x, y) => (y === undefined ? x : y);`,
    `let s = 0; for (let i = 0; i < 9; i++) { const f = i & 1 ? one : two; s += f(i); } return s;`,
  ],
  "a declared function at the same call": [
    `const lit = (x) => x + 1; function decl(x) { return x * 3; }`,
    `let s = 0; for (let i = 0; i < 9; i++) { const f = i & 1 ? lit : decl; s += f(i); } return s;`,
  ],
  "a callback of a built-in, called too": [`const f = (x) => x * 2;`, `return [1, 2, 3].map(f).length * 10 + f(4);`],
  "a comparison function": [`const by = (a, b) => b - a;`, `return [3, 1, 2].sort(by)[0] * 10 + by(1, 5);`],
  "a bound function": [`const f = function (a, b) { return a * 10 + b; };`, `return f.bind(null, 5)(6) + f(7, 8);`],
  "called by Reflect.apply": [`const f = (a, b) => a * 10 + b;`, `return Reflect.apply(f, null, [1, 2]) + f(7, 8);`],
  "a constructor called too": [
    `const F = function (a) { return a; };`,
    `return typeof new F(1) === "object" ? F(3) : 0;`,
  ],
  this: [`const o = { k: 4, f: function (x) { return x * this.k; } };`, `return o.f(3);`],
  "the object of an arrow": [`const o = { k: 4, f: (x) => x * 2 };`, `return o.f(3) + o.k;`],
  arguments: [`const f = function (a) { return arguments.length * 10 + a; };`, `return f(1) + f(2);`],
  "an array of functions": [
    `const table = [(x) => x + 1, (x) => x * 2, (x) => x - 3];`,
    `let s = 5; for (let i = 0; i < 9; i++) s = table[i % 3](s); return s;`,
  ],
  "a hole in an array of functions": [
    `const table = [(x) => x + 1, , (x) => x - 3];`,
    `try { return table[started](1); } catch (e) { return e instanceof TypeError ? 7 : 8; }`,
  ],
  "a call of a call": [`const add = (a) => (b) => (c) => a * 100 + b * 10 + c;`, `return add(1)(2)(3);`],
  "a function not made yet": [
    `let f;`,
    `let r = 0; try { r = f(1); } catch (e) { r = e instanceof TypeError ? 1 : 2; } f = (x) => x + 1; return r * 10 + f(3);`,
  ],
  "a constant before its declaration": [
    ``,
    `const g = () => f(1); let r = 0; try { r = g(); } catch (e) { r = e instanceof ReferenceError ? 1 : 2; } const f = (x) => x + 1; return r * 10 + g();`,
  ],
  "order of the callee and its arguments": [
    `let log = 0; const a = (x) => { log = log * 10 + 3; return x; }; const pick = () => { log = log * 10 + 1; return a; }; const arg = () => { log = log * 10 + 2; return 5; };`,
    `return pick()(arg()) + log * 10;`,
  ],
  "a written parameter": [
    `const f = (x) => { x = x + 1; return x; }; const g = (x) => { x = "a" + x; return x; };`,
    `return f(1) * 10 + g(2).length;`,
  ],
  "an exception through it": [
    `const f = (x) => { if (x > 2) throw new RangeError("no"); return x; };`,
    `let s = 0; for (let i = 0; i < 5; i++) try { s += f(i); } catch (e) { s += 100; } return s;`,
  ],
  "a function that calls itself": [`const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));`, `return fib(15);`],
  "itself by its own name": [`const f = function g(n) { return n < 2 ? 1 : n * g(n - 1); };`, `return f(6);`],
  "what a function is": [
    `const f = (a, b) => a + b; const g = (x) => x;`,
    `return f(1, 2) + g(1) + f.length * 10 + f.name.length * 100 + String(f).length * 1000 + (typeof f === "function" ? 1e6 : 0) + (f === f ? 1e7 : 0);`,
  ],
  "a property of a function": [`const f = (x) => x + 1; f.k = 5;`, `return f(1) + f.k;`],
  "a Boolean, a string and an object": [
    `const not = (x) => !x; const name = (s) => s + "!"; const box = (v) => ({ v });`,
    `return (not(0) ? 1 : 0) + name("abc").length + box(7).v;`,
  ],
  "NaN and minus zero": [
    `const f = (x) => x * 1; const g = (x) => 1 / x;`,
    `return (Object.is(f(NaN), NaN) ? 1 : 0) + (g(f(-0)) === -Infinity ? 10 : 0);`,
  ],
  "a rest parameter and a default": [
    `const f = (...xs) => xs.length; const g = (a, b = 4) => a + b;`,
    `return f(1, 2, 3) * 10 + g(1);`,
  ],
  "a pattern": [`const f = ({ a, b }) => a * 10 + b;`, `return f({ a: 1, b: 2 });`],
  "a shared variable": [
    `function pair() { let v = 0; return { get: () => v, set: (x) => { v = x; } }; }`,
    `const p = pair(); p.set(5); const q = pair(); q.set(p.get() + 1); return p.get() * 10 + q.get();`,
  ],
  "an optional call": [`const f = (x) => x + 1; const o = { f };`, `return f?.(1) + o?.f(2) + o.f?.(3);`],
  "a generator and an async function": [
    `const g = function* (x) { yield x; yield x + 1; }; const a = async (x) => x;`,
    `let s = 0; for (const v of g(3)) s += v; return s + (typeof a(1).then === "function" ? 100 : 0);`,
  ],
  "a function stored in a Map": [`const m = new Map([["a", (x) => x + 1]]);`, `const f = m.get("a"); return f(2);`],
  "a getter that gives a function": [`const o = { get f() { return (x) => x + 1; } };`, `return o.f(2);`],
  "tail calls": [`const loop = (n, acc) => (n === 0 ? acc : loop(n - 1, acc + n));`, `return loop(100, 0);`],
  "another function in the variable of a declared function": [
    `let f = (a) => a + 1; function h() { return f(1); }`,
    `h(); f = (a) => a + "s"; return h().length * 10 + (typeof h() === "string");`,
  ],
  "an array as the second function's answer": [
    `let f = (a) => a + 1; function h() { return f(7); }`,
    `h(); f = (a) => [a, a]; return h().length;`,
  ],
  "no answer of the second function": [
    `let f = (a) => a + 1; function h() { return f(1); }`,
    `h(); f = (a) => {}; return h() === undefined ? 1 : 2;`,
  ],
  "a function as a default": [
    `function h(f = (a) => a + 1) { const v = f(1); return v + v; }`,
    `return h() * 100 + h((a) => a + "s").length;`,
  ],
  "a sum of answers of a default function": [
    `function h(f = (a) => a + 1) { let s = 0; for (let i = 0; i < 3; i++) s += f(i); return s; }`,
    `return h() + h((a) => a + "s").length;`,
  ],
  "a boolean and a number": [
    `let f = (a) => a > 1; function h(x) { return f(x); }`,
    `h(2); f = (a) => a; return +(h(1) === 1);`,
  ],
  "a call around a yield": [
    `const f = (x, y) => x * 10 + y; function* g() { yield f(f(1, 2), 3); const s = f(4, yield 5); yield s; return f(s, 1); }`,
    `let t = 0; const it = g(); for (const x of [0, 6, 7, 8]) t = t * 7 + it.next(x).value; return t;`,
  ],
  "a call around an await": [
    `let r = 0; const f = (x, y) => x * 10 + y; const g = async (x) => { r = f(r, await x); return f(r, 1); };`,
    `g(3); return r;`,
  ],
  "a branch in an argument": [
    `const f = (x, y) => x * 10 + (y ? y : 0);`,
    `return f(started && 2, started > 5 ? 1 : f(1, started && 3));`,
  ],
  "the callee read before its arguments": [
    `let f = (x) => x + 1;`,
    `return f(((f = (x) => x * 100), 5)) * 1000 + f(2);`,
  ],
  "a constructor called by super": [
    `let v = 0; const B = function (a) { v = a; }; class D extends B { constructor() { super(4); } }`,
    `B(1); new D(); return v;`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("closures with known calls on %s", (backend) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  // The dispatcher is what a call through a dynamic value needs. Its own name keeps the second function's calls unknown.
  it("needs no dispatcher for them", async () => {
    const bytesWith = async (fn: string): Promise<number> => {
      const body = `const g = started ? f : (a, b) => a * b; let s = 0; for (let i = 0; i < 9; i++) s = g(s, i); return s;`;
      return (await buildNumberProgram(numberProgramSource([`const f = ${fn};`, body]), backend)).bytes;
    };
    const [known, unknown] = [
      await bytesWith("(a, b) => a + b"),
      await bytesWith("function add(a, b) { return a + b; }"),
    ];
    expect(known).toBeLessThan(unknown * 0.6);
  });
});
