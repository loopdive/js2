// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#3144) `instanceof` with a local class, static methods, accessors through instances, and a ternary of strings. */
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

async function expectAnswer(source: string, expected: unknown): Promise<void> {
  expect(await bothAnswers(source, "main")).toEqual({ js2: expected, node: expected });
}

const HIERARCHY = `
class Animal {
  #name: string;
  constructor(name: string) { this.#name = name; }
  get name(): string { return this.#name; }
  set name(value: string) { this.#name = value; }
  speak(): string { return this.#name + " makes a sound"; }
  static kingdom(): string { return "Animalia"; }
}
class Dog extends Animal {
  #breed: string;
  constructor(name: string, breed: string) { super(name); this.#breed = breed; }
  get breed(): string { return this.#breed; }
  static kingdom(): string { return "Animalia (canine)"; }
}
class Rock {
  weight: number;
  constructor(weight: number) { this.weight = weight; }
}
`;

describe("#3144 A — instanceof on local classes", () => {
  it("subclass instance: instanceof own class and parent class are both true", async () => {
    await expectAnswer(
      HIERARCHY +
        `export function main(): number {
           const d = new Dog("Rex", "Lab");
           let n = 0;
           if (d instanceof Dog) n = n + 1;
           if (d instanceof Animal) n = n + 10;
           return n;
         }`,
      11,
    );
  });

  it("runtime tag check: Animal-typed binding holding a Dog vs a plain Animal", async () => {
    // The static type of `a` is Animal in both calls — only the runtime
    // `__tag` distinguishes them, so this pins the tag CHECK (not a fold).
    await expectAnswer(
      HIERARCHY +
        `function isDog(a: Animal): number {
           return a instanceof Dog ? 1 : 0;
         }
         export function main(): number {
           const plain = new Animal("Generic");
           const dog = new Dog("Rex", "Lab");
           return isDog(dog) * 10 + isDog(plain);
         }`,
      10,
    );
  });

  it("unrelated class instance is not an instanceof match", async () => {
    await expectAnswer(
      HIERARCHY +
        `export function main(): number {
           const r = new Rock(3);
           return r instanceof Animal ? 1 : 0;
         }`,
      0,
    );
  });

  it("primitive LHS folds to false (still evaluated)", async () => {
    await expectAnswer(
      HIERARCHY +
        `export function main(): number {
           const x = 42;
           return x instanceof Animal ? 1 : 0;
         }`,
      0,
    );
  });

  it("a local with the class's name", async () => {
    const src =
      HIERARCHY +
      `export function main(): number {
         const d = new Dog("Rex", "Lab");
         const Animal = 1;
         return d instanceof Dog ? Animal : 0;
       }`;
    await expectAnswer(src, 1);
  });
});

describe("#3144 B — static method calls", () => {
  it("static call on base and override on subclass dispatch by class name", async () => {
    await expectAnswer(
      HIERARCHY +
        `export function main(): string {
           return Animal.kingdom() + " | " + Dog.kingdom();
         }`,
      "Animalia | Animalia (canine)",
    );
  });

  it("static with args participates in expressions", async () => {
    await expectAnswer(
      `class MathBox { static double(x: number): number { return x * 2; } }
       export function main(): number {
         return MathBox.double(4) + MathBox.double(10);
       }`,
      28,
    );
  });
});

describe("#3144 C — accessor get/set through instances", () => {
  it("own getter, inherited getter, and setter write round-trip", async () => {
    await expectAnswer(
      HIERARCHY +
        `export function main(): string {
           const d = new Dog("Rex", "Lab");
           const before = d.name + "/" + d.breed;
           d.name = "Rex Jr.";
           return before + "/" + d.name;
         }`,
      "Rex/Lab/Rex Jr.",
    );
  });

  it("numeric getter composes with arithmetic", async () => {
    await expectAnswer(
      `class Counter {
         #n: number;
         constructor(n: number) { this.#n = n; }
         get value(): number { return this.#n; }
         set value(v: number) { this.#n = v; }
       }
       export function main(): number {
         const c = new Counter(5);
         c.value = c.value + 37;
         return c.value;
       }`,
      42,
    );
  });
});

describe("#3144 D — same-typed non-scalar ternary arms", () => {
  it("string arms of a ternary", async () => {
    await expectAnswer(
      `export function main(): string {
         const n = 3;
         return (n > 2 ? "big" : "small") + "/" + (n > 5 ? "huge" : "modest");
       }`,
      "big/modest",
    );
  });
});
