// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9360) Calls of a function that its binding holds whatever the program does: a direct call of its code. Each program
 * runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const PROGRAMS: Readonly<Record<string, NumberProgram>> = {
  "functions that call each other": [
    `function make() { let n = 0; function even(k) { n++; return k === 0 ? 1 : odd(k - 1); } function odd(k) { return k === 0 ? 0 : even(k - 1); } return () => even(9) * 100 + even(10) * 10 + n; }`,
    `return make()();`,
  ],
  "used as a value too": [
    `function make() { function twice(x) { return x * 2; } return { twice, both: (a) => a.map(twice).length + twice(a[0]) }; }`,
    `const m = make(); return m.both([4, 5]) * 10 + m.twice(3);`,
  ],
  "missing arguments and defaults": [
    `function make() { function f(a, b = a + 1, c) { return a * 100 + b * 10 + (c === undefined ? 1 : c); } return () => f(1) + f(1, 5) + f(1, undefined, 7); }`,
    `return make()();`,
  ],
  "arguments too many, evaluated in order": [
    `function make() { let log = 0; const mark = (v) => ((log = log * 10 + v), v); function f(a) { return a; } return () => f(mark(1), mark(2), mark(3)) * 1000 + log; }`,
    `return make()();`,
  ],
  "a pattern as a parameter": [
    `function make() { function f({ a, b = 4 }, [c]) { return a * 100 + b * 10 + c; } return () => f({ a: 1 }, [2]); }`,
    `return make()();`,
  ],
  "a call before the declaration": [
    `function make() { const r = f(3); function f(x) { return x + 1; } return r; }`,
    `return make();`,
  ],
  "a call before a constant is ready": [
    `function make() { let r = 0; try { r = f(1); } catch (e) { r = e instanceof ReferenceError ? 1 : 2; } const f = (x) => x + 1; return r * 10 + f(3); }`,
    `return make();`,
  ],
  "an argument that throws, and a callee that does": [
    `function make() { function bad() { throw new RangeError("x"); } function f(a) { return a; } const t = (g) => { try { return g(); } catch (e) { return e.name.length; } }; return () => t(() => f(bad())) * 10 + t(() => f(null.x)); }`,
    `return make()();`,
  ],
  "a function that is written later": [
    `function make() { function f(x) { return x + 1; } const a = f(1); f = (x) => x * 10; return a * 100 + f(2); }`,
    `return make();`,
  ],
  "a variable of its name": [
    `function make() { var a = f(1); var f = (x) => x * 10; function f(x) { return x + 1; } return a * 100 + f(2); }`,
    `return make();`,
  ],
  "a variable of its name in a loop": [
    `function make() { const a = f(1); for (var f of [(x) => x * 10]); function f(x) { return x + 1; } return a * 100 + f(2); }`,
    `return make();`,
  ],
  "a parameter of its name": [
    `function make(f) { const a = f(1); function f(x) { return x + 1; } return a; }`,
    `return make(5);`,
  ],
  "a constant in parentheses, and a var of its name outside its block": [
    `function make() { let r; { const f = ((x) => x + 1); r = f(1); } var f = 7; return r * 10 + f; }`,
    `return make();`,
  ],
  "a namesake below another function": [
    `function make() { function f(x) { return x + 1; } function g() { function f(x) { return x * 5; } return f(3); } return f(1) * 100 + g(); }`,
    `return make();`,
  ],
  "a write in another function": [
    `function make() { function f(x) { return x + 1; } const set = () => { f = (x) => x * 9; }; const a = f(1); set(); return a * 100 + f(2); }`,
    `return make();`,
  ],
  "two functions of one name": [
    `function make() { const a = f(1); function f(x) { return x + 1; } function f(x) { return x * 7; } return a * 10 + f(2); }`,
    `return make();`,
  ],
  "a function of a block": [
    `function make(k) { let r = 0; if (k) { r = f(2); function f(x) { return x + 1; } } return r; }`,
    `return make(1) * 10 + make(0);`,
  ],
  "a shadowed name": [
    `function make() { function f(x) { return x + 1; } const g = (f) => f(1); return g((x) => x * 50) + f(1); }`,
    `return make();`,
  ],
  "arguments, this, rest and new.target": [
    `function make() { function n() { return arguments.length; } function t() { return this === undefined ? 1 : 2; } function r(...all) { return all.length; } function w() { return new.target === undefined ? 3 : 4; } return n(1, 2) * 1000 + t() * 100 + r(1, 2, 3) * 10 + w(); }`,
    `return make();`,
  ],
  "an arrow that reads the arguments of its function": [
    `function make() { const n = () => arguments.length; return n(1, 2, 3); }`,
    `return make(1);`,
  ],
  "spread arguments": [`function make() { function f(a, b) { return a - b; } return f(...[7, 2]); }`, `return make();`],
  "an optional call": [`function make() { function f(a) { return a + 1; } return f?.(7); }`, `return make();`],
  "a generator": [
    `function make() { function* g(n) { for (let i = 0; i < n; i++) yield f(i); } function f(x) { return x * 2; } let s = 0; for (const v of g(4)) s += v; return s; }`,
    `return make();`,
  ],
  "a closure of each round of a loop": [
    `function make() { let s = 0; for (let i = 0; i < 5; i++) { const f = (x) => x * i; s += f(2); } return s; }`,
    `return make();`,
  ],
  "a yield in an argument": [
    `function make() { function f(x, y) { return x * 10 + y; } return function* () { const s = f(4, yield 5); yield s; return f(s, 1); }; }`,
    `let t = 0; const it = make()(); for (const x of [0, 6, 7]) t = t * 7 + it.next(x).value; return t;`,
  ],
  "a deep recursion that counts what it captured": [
    `function make() { let calls = 0; function walk(n) { calls++; if (n > 0) { walk(n - 1); walk(n - 1); } } walk(9); return calls; }`,
    `return make();`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("calls of a function its binding holds for good on %s", (backend) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});

it("calls their code, not the dispatcher", async () => {
  const module = `function make() { function add(a, b) { return a + b; } let s = 0; for (let i = 0; i < 9; i++) s = add(s, i); return s; }`;
  const { wat } = await compileMulti({ "main.js": numberProgramSource([module, `return make();`]) }, "main.js", {
    ...laneOptions("wasmgc"),
    allowJs: true,
    skipSemanticDiagnostics: true,
    emitWat: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  const functions = wat.split(/\n {2}(?=\(func \$)/).slice(1);
  const indexOf = (name: string): number => functions.findIndex((text) => text.startsWith(`(func $${name} `));
  const called = [...functions[indexOf("make")]!.matchAll(/\bcall (\d+)/g)].map(([, index]) => Number(index));
  expect(called).toContain(indexOf("make__closure_0"));
  expect(called).not.toContain(indexOf("__call_fn_method_2"));
});
