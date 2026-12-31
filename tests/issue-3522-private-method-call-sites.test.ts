// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3522 W1-B private-method call sites compile once", () => {
  itAnswersAsNode([
    [
      "called from sibling",
      `class Animal {
  #secret: number = 42;
  #doubled(): number { return this.#secret * 2; }
  reveal(): number { return this.#doubled(); }
}
export function run(): number { return new Animal().reveal(); }`,
      { run: [] },
    ],
    [
      "two private calls",
      `class Animal {
  #a: number = 1;
  #b: number = 2;
  #first(): number { return this.#a; }
  #second(): number { return this.#b; }
  reveal(): number { return this.#first() + this.#second(); }
}
export function run(): number { return new Animal().reveal(); }`,
      { run: [] },
    ],
    [
      "inherited shadow",
      `class A {
  m(): number { return 1; }
}
class B extends A {
  #m(): number { return 2; }
  f(): number { return this.#m(); }
}
export function run(): number { return new B().f(); }`,
      { run: [] },
    ],
    [
      "called from ctor",
      `class Animal {
  #secret: number = 42;
  seen: number = 0;
  constructor() { this.seen = this.#privateMethod(); }
  #privateMethod(): number { return this.#secret; }
}
export function run(): number { return new Animal().seen; }`,
      { run: [] },
    ],
    [
      "ctor calls public",
      `class Animal {
  secret: number = 42;
  seen: number = 0;
  constructor() { this.seen = this.publicMethod(); }
  publicMethod(): number { return this.secret; }
}
export function run(): number { return new Animal().seen; }`,
      { run: [] },
    ],
    [
      "arity mismatch",
      `class Animal {
  #a: number = 1;
  #m(): number { return this.#a; }
  reveal(): number { return this.#m(1); }
}
export function run(): number { return new Animal().reveal(); }`,
      { run: [] },
    ],
    [
      "static private call",
      `class Animal {
  #a: number = 1;
  static #make(): number { return 7; }
  static build(): number { return Animal.#make(); }
  reveal(): number { return this.#a; }
}
export function run(): number { return Animal.build() + new Animal().reveal(); }`,
      { run: [] },
    ],
    [
      "generator shadow",
      `class A {
  #m(): number { return 1; }
  a(): number { return this.#m(); }
}
class B extends A {
  *#m(): Generator<number> { yield 2; }
  f(): number { return this.#m().next().value as number; }
}
export function run(): number { return new B().f(); }`,
      { run: [] },
    ],
  ]);
});
