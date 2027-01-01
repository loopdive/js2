// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10847) A call that can run one closure only runs its code directly. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";
import { agreesWithNode, ENGINE_REFUSED_REGEXP } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

/** The one closure that `body` calls is called by its name. */
const DIRECT: Readonly<Record<string, NumberProgram>> = {
  "a closure that a function made": [
    "const adder = (a) => (b) => a + b; const add = adder(5);",
    "let s = 0; for (let i = 0; i < 9; i++) s = add(s) % 77; return s;",
  ],
  "one of two with the same code": [
    "const adder = (a) => (b) => a + b; const one = adder(1), ten = adder(10);",
    "return one(ten(3)) * 100 + ten(one(4));",
  ],
  "a shared variable": [
    "function counter() { let n = 0; return { up: (by) => { n += by; return n; }, read: () => n }; } const c = counter(), d = counter();",
    "c.up(2); c.up(3); d.up(40); return c.read() * 100 + d.read();",
  ],
  "a closure in an object": [
    "const shapes = { area: (w, h) => w * h };",
    "let s = 0; for (let i = 0; i < 5; i++) s += shapes.area(i, i + 1); return s;",
  ],
  "a value of any kind": [
    "const wrap = (k) => (v) => ({ v, k }); const box = wrap(4);",
    'return box("abc").v.length * 10 + box(7).k;',
  ],
  "a result that nobody reads": [
    "let seen = 0; const note = ((k) => (v) => { seen = seen * k + v; })(10);",
    "note(1); note(2); note(3); return seen;",
  ],
};

/** Whatever calls them. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "an inner function of a method that has several bodies": [
    `class Scale { constructor(k) { this.k = k; } make(x) { const k = this.k, y = x; return (v) => (typeof y === "string" ? y.length : y) * k + v; } }
     class Wide extends Scale { constructor(k, w) { super(k); this.w = w; } }
     const a = new Scale(2), b = new Wide(3, 4);`,
    `let s = 0; for (let i = 0; i < 4; i++) { const f = a.make(i); s += f(1); const g = b.make("xy"); s += g(i) * 10; } return s;`,
  ],
  "an inner function that holds the object of such a method": [
    `class Scale { constructor(k) { this.k = k; this.hits = 0; } make(x) { const self = this; return (v) => { self.hits++; return v * self.k + x; } } }
     const a = new Scale(2), b = new Scale(3);`,
    "let s = 0; for (let i = 0; i < 4; i++) { const f = (i & 1 ? a : b).make(i); s += f(started + i); } return s * 1000 + a.hits;",
  ],
  "a closure that is missing at first": [
    "let f; const set = () => { f = ((a) => (b) => a * b)(3); };",
    "let r = 0; try { r = f(1); } catch (e) { r = e instanceof TypeError ? 1 : 2; } set(); return r * 100 + f(4);",
  ],
  "a constant before its declaration": [
    "const early = () => f(2);",
    "let r = 0; const g = () => h(5); try { r = g(); } catch (e) { r = e instanceof ReferenceError ? 1 : 2; } const h = ((a) => (b) => a - b)(9); return r * 100 + g();\n} const f = ((a) => (b) => a + b)(1); function more() { return early();",
  ],
  "a closure that calls itself": [
    "const make = (k) => { const go = (n) => (n < 1 ? k : n + go(n - 1)); return go; }; const go = make(100);",
    "return go(20);",
  ],
  "a closure that throws": [
    "const check = ((most) => (v) => { if (v > most) throw new RangeError(String(v)); return v; })(3);",
    "let s = 0; for (let i = 0; i < 6; i++) try { s += check(i); } catch (e) { s += e.message.length * 100; } return s;",
  ],
  "calls around a yield": [
    "const mul = ((k) => (x, y) => x * k + y)(10); function* g() { yield mul(mul(1, 2), yield 3); return mul(4, 5); }",
    "const i = g(); let s = i.next().value; s += i.next(7).value * 10; return s + i.next().value;",
  ],
  "a closure of an async function": [
    "let log = 0; const add = ((k) => (v) => { log = log * 10 + k + v; return log; })(1); async function f() { add(1); await 0; add(2); }",
    "f(); return add(3);",
  ],
};

describe.each(["wasmgc", "linear"] as const)("calls of one closure only on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(built.value).toBe(expectedNumber(source));
    return built.wat!;
  };
  it.each(Object.entries(DIRECT))("%s", async (_name, program) => {
    expect(watFunction(await compare(program), "body")).not.toMatch(/call_ref|call_indirect/);
  });
  it.each(Object.entries(EITHER))("%s", async (_name, program) => void (await compare(program)));
});

it("a closure whose maker has code that the compiler refuses", () =>
  agreesWithNode(
    `function make(k) { var odd = ${ENGINE_REFUSED_REGEXP}; return (v) => k + v; }
     function use() { var add = make(5); return add(3) + add(4); }
     var out = typeof use; if (out.length > 20) use();`,
  ));
