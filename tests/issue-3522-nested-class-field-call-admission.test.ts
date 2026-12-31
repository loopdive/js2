// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3522: a field of a class in a function whose first value is a call.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const PROGRAMS: Record<string, string> = {
  implicit: `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      class Box {
        p: number = seed(40);
        get(): number { return this.p; }
      }
      return new Box().get();
    }`,
  "implicit unfoldable": `
    function seed(n: number): number { let s = 0; for (let i = 0; i < n; i++) { s += i; } return s + 6; }
    export function run(): number {
      class Box {
        p: number = seed(9);
        get(): number { return this.p; }
      }
      return new Box().get();
    }`,
  "explicit order": `
    function seed(v: number): number { return v + 2; }
    export function run(q: number): number {
      class Box {
        p: number = seed(98);
        q: number;
        constructor(q: number) { this.q = this.p * q; }
        get(): number { return this.q + this.p; }
      }
      return new Box(q).get();
    }`,
  expression: `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      const Box = class {
        p: number = seed(40);
        get(): number { return this.p; }
      };
      return new Box().get();
    }`,
  "two fields": `
    function first(v: number): number { return v + 1; }
    function second(v: number): number { return v * 2; }
    export function run(): number {
      class Box {
        a: number = first(9);
        b: number = second(1);
        get(): number { return this.a + this.b; }
      }
      return new Box().get();
    }`,
  "method call": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      class Box {
        get(): number { return seed(40); }
      }
      return new Box().get();
    }`,
  "top level field": `
    function seed(v: number): number { return v + 2; }
    class Box {
      p: number = seed(40);
      get(): number { return this.p; }
    }
    export function run(): number { return new Box().get(); }`,
  "the order of the fields": `
    function tag(v: number): number { return v; }
    export function run(): number {
      class Chain {
        a: number = tag(1);
        b: number = tag(2);
        c: number = 0;
        constructor() { this.c = this.a * 100 + this.b * 10 + 3; }
        get(): number { return this.c; }
      }
      return new Chain().get();
    }`,
  "a field of an array": `
    function* pump(): Generator<number> { yield 40; }
    function seed(v: number): number[] { return [pump().next().value! + v]; }
    export function run(): number {
      class Box {
        p: number[] = seed(0);
        get(): number { return this.p[0]! + 2; }
      }
      return new Box().get();
    }`,
  "member call": `
    export function run(): number {
      class Box { p: number = Math.floor(40.5); get(): number { return this.p + 2; } }
      return new Box().get();
    }`,
  construction: `
    class Other { v: number = 40; }
    export function run(): number {
      class Box { o: Other = new Other(); get(): number { return this.o.v + 2; } }
      return new Box().get();
    }`,
  "generic call": `
    function seed<T>(v: T): T { return v; }
    export function run(): number {
      class Box { p: number = seed<number>(42); get(): number { return this.p; } }
      return new Box().get();
    }`,
  "spread call": `
    function seed(v: number, w: number): number { return v + w; }
    export function run(): number {
      const args: [number, number] = [40, 2];
      class Box { p: number = seed(...args); get(): number { return this.p; } }
      return new Box().get();
    }`,
  "lexical shadowing": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      function inner(): number {
        function seed(v: number): number { return v + 100; }
        class Box { p: number = seed(40); get(): number { return this.p; } }
        return new Box().get();
      }
      return inner();
    }`,
  "enclosing-frame capture": `
    export function run(): number {
      const seed = (v: number): number => v + 2;
      class Box { p: number = seed(40); get(): number { return this.p; } }
      return new Box().get();
    }`,
  "overloaded target": `
    function seed(v: number): number;
    function seed(v: string): string;
    function seed(v: number | string): number | string { return typeof v === "number" ? v + 2 : v; }
    export function run(): number {
      class Box { p: number = seed(40); get(): number { return this.p; } }
      return new Box().get();
    }`,
  "static field": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      class Box { static s: number = 1; p: number = seed(40); get(): number { return this.p; } }
      return new Box().get();
    }`,
  heritage: `
    function seed(v: number): number { return v + 2; }
    class Base { b: number = 0; constructor() { this.b = 1; } }
    export function run(): number {
      class Box extends Base { p: number = seed(40); get(): number { return this.p; } }
      return new Box().get();
    }`,
  "dynamic computed field name": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      const key = "p";
      class Box { [key]: number = seed(40); get(): number { return (this as unknown as { p: number }).p; } }
      return new Box().get();
    }`,
  "mutable class-expression binding": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      let Box = class { p: number = seed(40); get(): number { return this.p; } };
      return new Box().get();
    }`,
  "instance accessor in the class": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      class Box { p: number = seed(40); get w(): number { return this.p; } }
      return new Box().w;
    }`,
  "getter/setter pair in the class": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      class Box {
        p: number = seed(40);
        get w(): number { return this.p; }
        set w(x: number) { this.p = x; }
      }
      return new Box().w;
    }`,
  "nested executable in a member": `
    function seed(v: number): number { return v + 2; }
    export function run(): number {
      class Box {
        p: number = seed(40);
        get(): number { const f = (): number => this.p; return f(); }
      }
      return new Box().get();
    }`,
  "a call of a generator": `
    function* gen(): Generator<number> { yield 40; }
    function seed(v: number): number { return gen().next().value! + v; }
    export function run(): number {
      class Box { p: number = seed(2); get(): number { return this.p; } }
      return new Box().get();
    }`,
  "a tagged-template field call": `
    function tag(parts: TemplateStringsArray): number { return parts.length + 41; }
    export function run(): number {
      class Box { p: number = tag\`x\`; get(): number { return this.p; } }
      return new Box().get();
    }`,
};

describe("#3522 a field that starts with a call", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_title, source) => {
    const { js2, node } = await bothAnswers(source, "run", [400]);
    expect(js2).toEqual(node);
  });
});
