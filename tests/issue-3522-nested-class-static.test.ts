// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 nested class static-member ownership", () => {
  itAnswersAsNode([
    [
      "static only",
      `export function run(): number {
  class Box {
    make(): number { return 0; }
    static base(): number { return 42; }
  }
  return Box.base();
}`,
      { run: [] },
    ],
    [
      "two statics",
      `export function run(): number {
  class Box {
    static a(): number { return 40; }
    static b(): number { return 2; }
  }
  return Box.a() + Box.b();
}`,
      { run: [] },
    ],
    [
      "static calls static",
      `export function run(): number {
  class Box {
    static a(): number { return Box.b() + 2; }
    static b(): number { return 40; }
  }
  return Box.a();
}`,
      { run: [] },
    ],
    [
      "static plus instance",
      `export function run(): number {
  class Box {
    static base(): number { return 40; }
    get(): number { return Box.base() + 2; }
  }
  return new Box().get();
}`,
      { run: [] },
    ],
    [
      "static field method",
      `export function run(): number {
  class Box {
    p: number = 40;
    static base(): number { return 2; }
    get(): number { return this.p + Box.base(); }
  }
  return new Box().get();
}`,
      { run: [] },
    ],
    [
      "static explicit ctor",
      `export function run(seed: number): number {
  class Box {
    p: number;
    constructor(v: number) { this.p = v; }
    static base(): number { return 40; }
    get(): number { return this.p + Box.base(); }
  }
  return new Box(seed).get();
}`,
      { run: [3] },
    ],
    [
      "prepares a MULTI-PARAMETER static in the lane",
      `export function run(): number {
  class Box { static add(a: number, b: number): number { return a + b; } }
  return Box.add(40, 2);
}`,
      { run: [] },
    ],
    [
      "prepares a STRING-returning static in the lane",
      `export function run(): number {
  class Box { static label(): string { return "abc"; } }
  return Box.label().length + 39;
}`,
      { run: [] },
    ],
    [
      "keeps the prepared static owner free of dynamic dispatch in the lane",
      `export function run(seed: number): number {
  class Box {
    make(): number { return 0; }
    static base(v: number): number { return v + 40; }
  }
  return Box.base(seed);
}`,
      { run: [3] },
    ],
    [
      "preserves static-call evaluation ORDER against the direct path",
      `export function run(): number {
  const log: number[] = [];
  class Box {
    static a(): number { log.push(1); return 10; }
    static b(): number { log.push(2); return 4; }
  }
  const v = Box.a() * Box.b();
  return v + log[0] * 100 + log[1];
}`,
      { run: [] },
    ],
    [
      "keeps a class with a STATIC FIELD direct",
      `export function run(): number {
  class Box { static k: number = 40; static base(): number { return 2; } }
  return Box.k + Box.base();
}`,
      { run: [] },
    ],
    [
      "keeps a class with a STATIC ACCESSOR direct",
      `export function run(): number {
  class Box { static get base(): number { return 42; } }
  return Box.base;
}`,
      { run: [] },
    ],
    [
      "keeps a static with a COMPUTED name direct",
      `export function run(): number {
  class Box { static ["k"](): number { return 42; } }
  return Box["k"]();
}`,
      { run: [] },
    ],
    [
      "keeps an ASYNC static direct",
      `export function run(): number {
  class Box { static async k(): Promise<number> { return 42; } get(): number { return 42; } }
  return new Box().get();
}`,
      { run: [] },
    ],
    [
      "keeps a GENERATOR static direct",
      `export function run(): number {
  class Box { static *k(): Generator<number> { yield 42; } get(): number { return 42; } }
  return new Box().get();
}`,
      { run: [] },
    ],
    [
      "keeps a static class with HERITAGE direct (no shadow-identity widening, #4448/#4575)",
      `export function run(): number {
  class Base { static b(): number { return 40; } }
  class Box extends Base { static k(): number { return 2; } }
  return Box.k() + Base.b();
}`,
      { run: [] },
    ],
    [
      "keeps a static that CAPTURES the enclosing frame direct",
      `export function run(): number {
  const seed = 40;
  class Box { static k(): number { return seed + 2; } }
  return Box.k();
}`,
      { run: [] },
    ],
    [
      "keeps a STATIC-ONLY class EXPRESSION direct (the residual of this slice)",
      `export function run(): number {
  const Box = class { static make(): number { return 42; } };
  return Box.make();
}`,
      { run: [] },
    ],
    [
      "withdraws BOTH owner and class when the class binding is used as a VALUE",
      `export function run(): number {
  class Box { static k(): number { return 42; } }
  const Alias = Box;
  return Alias.k();
}`,
      { run: [] },
    ],
    [
      "does not change name-shadowed static-class behaviour versus the direct path",
      `class Box { static k(): number { return 1; } }
export function run(): number {
  class Box { static k(): number { return 41; } }
  return Box.k() + outer();
}
function outer(): number { return Box.k(); }`,
      { run: [] },
    ],
  ]);
});
