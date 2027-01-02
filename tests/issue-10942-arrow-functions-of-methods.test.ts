// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10942: an arrow function that reads the `this`, `arguments`, `super` or `new.target` of the code around it has none of
 * its own, so its calls are as direct as those of any other. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";
import { watFunction } from "./helpers/wat-functions.js";

/** `body` calls one closure only. */
const DIRECT: Readonly<Record<string, NumberProgram>> = {
  "`this` of a constructor": [
    "class Sum { constructor(n) { this.n = n; this.add = (v) => { this.n += v; return this.n; }; } } const sum = new Sum(3);",
    "let s = 0; for (let i = 0; i < 9; i++) s += sum.add(i); return s * 100 + sum.n;",
  ],
  "the arguments of a function": [
    "function counting() { return (v) => arguments.length * 10 + arguments[0] + v; } const count = counting(7, 8, 9);",
    "return count(1) * 100 + count(2);",
  ],
  "new.target": [
    "function Made() { this.is = () => (new.target === Made ? 1 : 2); } const made = new Made();",
    "return made.is() * 10 + made.is();",
  ],
};

/** Whatever calls them. */
const EITHER: Readonly<Record<string, NumberProgram>> = {
  "`this` of a method": [
    "class Scale { constructor(k) { this.k = k; } maker() { return (v) => v * this.k; } } const scale = new Scale(4), by = scale.maker();",
    "let s = by(1); scale.k = 10; return s * 100 + by(2);",
  ],
  "an arrow function in an arrow function": [
    "class Deep { constructor(k) { this.k = k; } maker() { return () => (v) => v * this.k; } } const deep = new Deep(4).maker()();",
    "return deep(3);",
  ],
  "a method of the parent": [
    `class Base { constructor(k) { this.k = k; } times(v) { return this.k * v; } }
     class More extends Base { times(v) { const up = (x) => super.times(x) + 1; return up(v) * 10; } } const more = new More(5);`,
    "return more.times(3);",
  ],
  "a constructor that calls its parent's in a closure": [
    `class Base { constructor(k) { this.k = k; } } class More extends Base { constructor(early) { const read = () => this.k; if (early) read(); const up = () => super(7); up(); this.r = read(); } }`,
    "let m = 0; try { new More(true); } catch (e) { m = e instanceof ReferenceError ? 1 : 2; } return m * 100 + new More(false).r;",
  ],
  "a receiver that the call changes": [
    "class Sum { constructor(n) { this.n = n; this.f = (v) => v + this.n; } } const a = new Sum(1), b = new Sum(20); b.f = a.f;",
    "return b.f(100) * 1000 + a.f.call(b, 200);",
  ],
  "two closures of one place": [
    "class Sum { constructor(n) { this.n = n; this.f = (v) => v + this.n; } } const all = [new Sum(1), new Sum(20), new Sum(300)];",
    "let s = 0; for (const one of all) s = s * 2 + one.f(1); return s;",
  ],
  "a closure that is replaced": [
    "class Sum { constructor(n) { this.n = n; this.f = (v) => v + this.n; } swap() { this.f = (v) => v * this.n; } } const sum = new Sum(5);",
    "const first = sum.f(3); sum.swap(); return first * 100 + sum.f(3);",
  ],
  "a missing and a spare argument": [
    "class Sum { constructor(n) { this.n = n; this.f = (v, w) => (w === undefined ? 1 : w) + this.n; } } const sum = new Sum(5);",
    "return sum.f(3) * 1000 + sum.f(3, 4) * 10 + sum.f(3, 7, 9);",
  ],
  "a sloppy `this`": [
    "function kind() { const f = () => (this === undefined ? 1 : typeof this === 'object' ? 2 : 3); return f(); }",
    "return kind() * 100 + kind.call({}) * 10 + kind.call(5);",
  ],
  "an async one": [
    "class Log { constructor() { this.n = 0; this.add = async (v) => { this.n = this.n * 10 + v; await 0; this.n = 9; }; } } const log = new Log();",
    "log.add(1); log.add(2); return log.n;",
  ],
  "the same arrow function for two classes": [
    `class Base { constructor(n) { this.n = n; this.f = (v) => v + this.n; } } class More extends Base { constructor(n) { super(n); this.extra = 1; } } const a = new Base(1), b = new More(20);`,
    "let s = 0; for (let i = 0; i < 4; i++) s = s * 3 + a.f(i) + b.f(i); return s + b.extra;",
  ],
};

describe.each(["wasmgc", "linear"] as const)("arrow functions that read from around them on %s", (backend) => {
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
