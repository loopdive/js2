// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3522: a class in a function, without a constructor of its own.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const PROGRAMS: Record<string, string> = {
  declaration: `
    export function run(): number {
      class Box {
        get(): number { return 42; }
      }
      return new Box().get();
    }`,
  expression: `
    export function run(): number {
      const Box = class {
        get(): number { return 42; }
      };
      return new Box().get();
    }`,
  "a class whose sibling has an explicit constructor": `
    export function run(): number {
      class A { v: number; constructor(v: number) { this.v = v; } a(): number { return this.v; } }
      class B { b(): number { return 2; } }
      return new A(40).a() + new B().b();
    }`,
  "a nested class with heritage": `
    export function run(): number {
      class A { v: number; constructor(v: number) { this.v = v; } a(): number { return this.v; } }
      class B extends A { b(): number { return 2; } }
      return new B(40).a() + new B(40).b();
    }`,
  "a nested class that SHADOWS an outer class name": `
    class Box { outer(): number { return 1; } }
    export function run(): number {
      class Box { inner(): number { return 42; } }
      return new Box().inner();
    }
    export function outerRun(): number { return new Box().outer(); }`,
  "a nested class with a static ACCESSOR": `
    export function run(): number {
      class Box { get(): number { return 42; } static get k(): number { return 1; } }
      return new Box().get();
    }`,
  "a nested class whose field initializer calls a MEMBER expression": `
    export function run(): number {
      class Box { v: number = Math.floor(42.5); get(): number { return this.v; } }
      return new Box().get();
    }`,
  "a nested class with no method": `
    export function run(): number {
      class Box { v: number; }
      const b = new Box(); b.v = 42; return b.v;
    }`,
  "a MUTABLE class-expression binding": `
    export function run(): number {
      let Box = class { get(): number { return 42; } };
      return new Box().get();
    }`,
  "a nested implicit-constructor class whose method captures the enclosing frame": `
    export function run(seed: number): number {
      class Box { get(): number { return seed; } }
      return new Box().get();
    }`,
};

describe("#3522 a class in a function without a constructor", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_title, source) => {
    const { js2, node } = await bothAnswers(source, "run", [42]);
    expect(js2).toEqual(node);
  });
});
