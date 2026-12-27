// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 nested class accessor ownership", () => {
  itAnswersAsNode([
    [
      "method and getter",
      `export function run(): number {
  class Box {
    get(): number { return 3; }
    get v(): number { return 39; }
  }
  const b = new Box();
  return b.get() + b.v;
}`,
      { run: [] },
    ],
    [
      "getter and setter",
      `export function run(): number {
  class Box {
    p: number;
    get v(): number { return this.p; }
    set v(x: number) { this.p = x; }
  }
  const b = new Box();
  b.v = 20;
  b.v = b.v + 22;
  return b.v;
}`,
      { run: [] },
    ],
    [
      "class expression",
      `export function run(): number {
  const Box = class {
    get(): number { return 2; }
    get v(): number { return 40; }
  };
  const b = new Box();
  return b.get() + b.v;
}`,
      { run: [] },
    ],
    [
      "prepares an EXPLICIT-constructor class whose getter reads a field in the lane",
      `export function run(p: number): number {
  class Box {
    p: number;
    constructor(p: number) { this.p = p; }
    get v(): number { return this.p * 2; }
  }
  return new Box(p).v;
}`,
      { run: [3] },
    ],
    [
      "prepares TWO sibling accessor classes as one component in the lane",
      `export function run(): number {
  class A { get(): number { return 2; } get a(): number { return 38; } }
  class B { get(): number { return 1; } get b(): number { return 1; } }
  const x = new A();
  const y = new B();
  return x.get() + x.a + y.get() + y.b;
}`,
      { run: [] },
    ],
    [
      "preserves setter evaluation ORDER against the direct path",
      `export function run(): number {
  class Acc {
    total: number;
    get v(): number { return this.total; }
    set v(x: number) { this.total = this.total * 2 + x; }
  }
  const a = new Acc();
  a.total = 1;
  a.v = 3;
  a.v = 4;
  return a.v;
}`,
      { run: [] },
    ],
    [
      "keeps a nested accessor class with HERITAGE direct (no shadow-identity widening, #4448/#4575)",
      `export function run(): number {
  class A { v: number; constructor(v: number) { this.v = v; } get a(): number { return this.v; } }
  class B extends A { get b(): number { return 2; } }
  return new B(40).a + new B(40).b;
}`,
      { run: [] },
    ],
    [
      "keeps a nested class with a STATIC accessor direct",
      `export function run(): number {
  class Box { get(): number { return 42; } static get k(): number { return 1; } }
  return new Box().get();
}`,
      { run: [] },
    ],
    [
      "keeps a nested class with a COMPUTED accessor name direct",
      `export function run(): number {
  class Box { get(): number { return 42; } get ["v"](): number { return 1; } }
  return new Box().get();
}`,
      { run: [] },
    ],
    [
      "keeps a nested accessor class whose field initializer CALLS a local function direct",
      `function seed(): number { return 42; }
export function run(): number {
  class Box { v: number = seed(); get w(): number { return this.v; } }
  return new Box().w;
}`,
      { run: [] },
    ],
    [
      "keeps a MUTABLE accessor class-expression binding direct",
      `export function run(): number {
  let Box = class { get(): number { return 3; } get v(): number { return 39; } };
  const b = new Box();
  return b.get() + b.v;
}`,
      { run: [] },
    ],
    [
      "keeps an accessor that CAPTURES the enclosing frame direct",
      `export function run(seed: number): number {
  class Box { get(): number { return 0; } get v(): number { return seed; } }
  return new Box().get() + new Box().v;
}`,
      { run: [3] },
    ],
    [
      "keeps the pre-existing accessor-only WRITEBACK family claiming unchanged",
      `export function run(): string {
  class Box { get v(): string { return "ok"; } }
  return new Box().v;
}`,
      { run: [] },
    ],
    [
      "gives an inner accessor class its OWN identity when it shadows an outer name",
      `class Box { constructor() {} get outer(): number { return 1; } }
export function run(): number {
  class Box { get(): number { return 0; } get inner(): number { return 42; } }
  const b = new Box();
  return b.get() + b.inner;
}
export function outerRun(): number { return new Box().outer; }`,
      { run: [], outerRun: [] },
    ],
    [
      "still reaches the direct class-body emitter for an unadmitted accessor class",
      `export function run(): number {
  class Box { static k: number = 1; get w(): number { return 42; } }
  return new Box().w;
}`,
      { run: [] },
    ],
  ]);
});
