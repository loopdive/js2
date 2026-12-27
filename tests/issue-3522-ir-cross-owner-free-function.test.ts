// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 prepared cross-owner retirement", () => {
  itAnswersAsNode([
    [
      "prepares a class method across a free-function boundary without a legacy body",
      `function increment(value: number): number { return value + 1; }
class Counter {
  value: number;
  constructor(value: number) { this.value = value; }
  next(): number { return increment(this.value); }
}
export function run(): number { return new Counter(4).next(); }`,
      { run: [] },
    ],
    [
      "prepares a plain implicit constructor before sealing its caller",
      `function increment(value: number): number { return value + 1; }
class Box { value(): number { return increment(41); } }
export function run(): number { return new Box().value(); }`,
      { run: [] },
    ],
    [
      "prepares an implicit local-user derived forwarding chain",
      `class Base {
  value: number;
  constructor(value: number) { this.value = value; }
}
class Mid extends Base {}
class Leaf extends Mid {}
export function run(): number { return new Leaf(7).value; }`,
      { run: [] },
    ],
    [
      "prepares source-ordered initialized fields through an implicit inheritance chain",
      `class Base { base: number = 1; }
class Mid extends Base { mid: number = this.base * 10 + 2; }
class Leaf extends Mid { leaf: number = this.mid * 10 + 3; }
export function run(): number {
  const value = new Leaf();
  return value.base * 10000 + value.mid * 100 + value.leaf;
}`,
      { run: [] },
    ],
    [
      "runs explicit base fields before the body and derived fields after super",
      `class Base {
  base: number = 1;
  order: number = this.base * 10 + 2;
  constructor() { this.order = this.order * 10 + 3; }
}
class Child extends Base {
  child: number = this.order * 10 + 4;
  constructor() { super(); this.child = this.child * 10 + 5; }
}
export function run(): number {
  const value = new Child();
  return value.base * 100000 + value.order * 100 + value.child;
}`,
      { run: [] },
    ],
    [
      "preserves direct-call inlining inside initialized fields",
      `function bump(value: number): number { return value + 1; }
class Box {
  first: number = bump(1);
  second: number = bump(this.first);
}
export function run(): number {
  const value = new Box();
  return value.first * 10 + value.second;
}`,
      { run: [] },
    ],
    [
      "withdraws an initialized-field constructor atomically when its local callee is not IR-preparable",
      `class Boom extends Error {}
function fail() { throw new Boom(); }
class C { value = fail(); }
export function run(): number {
  try { new C(); return 0; }
  catch { return 1; }
}`,
      { run: [] },
    ],
    [
      "prepares private and literal-computed fields without mixing static initialization",
      `class Box {
  static count: number = 9;
  #secret: number = 4;
  ["value"]: number = this.#secret + 1;
  read(): number { return this.value; }
}
export function runInstance(): number { return new Box().read(); }
export function readStatic(): number { return Box.count; }`,
      { runInstance: [], readStatic: [] },
    ],
    [
      "refuses a dynamic computed field name before prepared constructor emission",
      `const key: string = "value";
class DynamicField { [key]: number = 7; }
export function run(): number { new DynamicField(); return 1; }`,
      { run: [] },
    ],
    [
      "keeps a selector-rejected class dependency and its free owner on the direct route",
      `class UnsupportedConstructor {
  value: number;
  constructor(value: number = 7) { this.value = value; }
}
export function independent(): number { return 42; }
export function readUnsupported(): number { return new UnsupportedConstructor().value; }`,
      { independent: [], readUnsupported: [] },
    ],
    [
      "does not publish a mutable class layout for a component already blocked on dynamic super access",
      `class Parent {
  greet(): string { return "hello"; }
}
class Child extends Parent {
  greet(): string { return super["greet"]() + " world"; }
}
export function test(): string {
  const child = new Child();
  return child.greet();
}`,
      { test: [] },
    ],
  ]);
});
