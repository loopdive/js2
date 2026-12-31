// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3522: super.name of a getter and a setter.
import { describe, expect, it } from "vitest";
import { bothAnswers, js2Exports, nodeExports } from "./helpers/both-answers.js";

const PROGRAMS: Record<string, string> = {
  twin: `
    class Animal {
      static species: string = "generic";
      #secret: number = 42;
      legs: number = 0;
      name: string = "";
      constructor(name: string) { this.name = name; }
      get label(): string { return this.name; }
      set label(v: string) { this.name = v; }
      #privateMethod(): number { return this.#secret; }
      static make(n: string): Animal { return new Animal(n); }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); this.legs = 4; }
      speak(): string { return super.label + " barks"; }
      rename(v: string): void { super.label = v; }
    }
    export function run(): string { const d = new Dog("rex"); d.rename("max"); return d.speak(); }`,
  override: `
    class Animal {
      name: string = "";
      constructor(name: string) { this.name = name; }
      get label(): string { return this.name; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      get label(): string { return "dog"; }
      fromSuper(): string { return super.label; }
      fromThis(): string { return this.label; }
    }
    export function run(): string { const d = new Dog("rex"); return d.fromSuper() + "/" + d.fromThis(); }`,
  "non tail write": `
    class Animal {
      name: string = "";
      constructor(name: string) { this.name = name; }
      get label(): string { return this.name; }
      set label(v: string) { this.name = v; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      renameAndRead(v: string): string { super.label = v; return super.label; }
    }
    export function run(): string { const d = new Dog("rex"); return d.renameAndRead("max"); }`,
  "nested write": `
    class Animal {
      name: string = "";
      constructor(name: string) { this.name = name; }
      get label(): string { return this.name; }
      set label(v: string) { this.name = v; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      maybe(v: string, c: boolean): void { if (c) { super.label = v; } }
    }
    export function run(): string { const d = new Dog("rex"); d.maybe("max", true); return d.label; }`,
  "parent field": `
    class Animal {
      label: string = "cat";
      constructor(label: string) { this.label = label; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      fromSuper(): string { return super.label; }
    }
    export function run(): string { return new Dog("rex").fromSuper(); }`,
  compound: `
    class Animal {
      name: string = "";
      constructor(name: string) { this.name = name; }
      get label(): string { return this.name; }
      set label(v: string) { this.name = v; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      bang(): string { super.label += "!"; return this.name; }
    }
    export function run(): string { const d = new Dog("rex"); return d.bang(); }`,
  update: `
    class Animal {
      n: number = 0;
      constructor(n: number) { this.n = n; }
      get size(): number { return this.n; }
      set size(v: number) { this.n = v; }
    }
    class Dog extends Animal {
      constructor(n: number) { super(n); }
      grow(): number { super.size++; return this.n; }
    }
    export function run(): number { const d = new Dog(1); return d.grow(); }`,
  "extern parent": `
    class Boom extends Error {
      constructor(m: string) { super(m); }
      info(): string { return super.message; }
    }
    export function run(): string { return new Boom("x").info(); }`,
  "super.method() on the method slot": `
    class Animal {
      name: string = "";
      constructor(name: string) { this.name = name; }
      describe(): string { return this.name; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      describe(): string { return "dog:" + super.describe(); }
    }
    export function run(): string { return new Dog("rex").describe(); }`,
};

describe("#3522 accessors through super", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_title, source) => {
    const { js2, node } = await bothAnswers(source, "run");
    expect(js2).toEqual(node);
  });

  it("throws for a write to an accessor that only reads", async () => {
    const source = `
    class Animal {
      name: string = "";
      constructor(name: string) { this.name = name; }
      get label(): string { return this.name; }
    }
    class Dog extends Animal {
      constructor(name: string) { super(name); }
      rename(v: string): void { super.label = v; }
    }
    export function run(): string { const d = new Dog("rex"); d.rename("max"); return d.label; }`;
    expect(() => nodeExports(source).run!()).toThrow(TypeError);
    const js2 = await js2Exports(source);
    expect(() => js2.run!()).toThrow(TypeError);
  });
});
