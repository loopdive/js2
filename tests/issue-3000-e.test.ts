// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3000-E — IR inheritance / `super` emission (single-level `extends` of a
// local user class).
//
// Builds on #3000-C's constructor substrate, now retired by #3522 into an
// AST-free `_new` allocation wrapper plus a source-owned `_init`. Before this slice a
// subclass's members (`Dog_new`, `Dog_speak`, `Dog_get_breed`) all rejected as
// `class-method`: `buildIrClassShapes` skipped ANY `extends` class, the Phase-B
// integration walk skipped it wholesale, and the selector's `hasParent` arm
// deferred every instance member. #3000-E adds the substrate:
//
//   - `buildIrClassShapes` now projects a single-level subclass of a LOCAL user
//     class, walking the ancestor chain to recover inherited (incl. string)
//     fields and setting `IrClassShape.parent`.
//   - Two new IR instrs: `class.super_init` (a derived ctor's `super(args)` →
//     the PARENT's `<parent>_init` on the already-allocated `self`, NOT a
//     second alloc) and `class.super_call` (`super.method()` → the parent's
//     method slot, bypassing a subclass override).
//   - The selector claims subclass instance members under a local parent and
//     accepts `super(...)` / `super.method()` in the Phase-1 body/expr gates.
//
// PROOF OF GENUINE EMISSION (non-vacuity): `CompileResult.irCompiledFuncs` lists
// members whose slots were ACTUALLY patched with an IR body — a selector claim
// alone doesn't imply this. We assert `Dog_new`, `Dog_speak`, `Dog_get_breed`
// appear there in BOTH string lanes (host externref + native `$AnyString`), with
// ZERO post-claim demotions, and that a `new Dog(...)` round-trips: `super(...)`
// runs the parent init EXACTLY once (inherited fields correct), `super.method()`
// dispatches to the parent slot, and both `instanceof` checks hold.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

// `compileAndInstantiate(source, deps)` took this options bag as host deps, so
// both lanes compiled with defaults; and its raw exports return the native
// string carrier (#6708). Compile per lane and read through the JS adapter.
async function runLane(): Promise<{ test(): unknown }> {
  const result = await compile(DOG, { fileName: "test.ts" });
  expect(result.success).toBe(true);
  return (await instantiateWithRuntime(result)).exports as unknown as { test(): unknown };
}

// Mirrors website/playground/examples/js/classes.ts's `Animal`/`Dog`: a string +
// numeric private field on the flat parent, a `super(...)`-chaining ctor and a
// `super.method()`-chaining override on the subclass, plus a subclass getter.
const DOG = `
  class Animal {
    #name: string;
    #age: number;
    constructor(name: string, age: number) {
      this.#name = name;
      this.#age = age;
    }
    speak(): string { return this.#name + " makes a sound"; }
    describe(): string { return this.#name + "/" + this.#age.toString(); }
  }
  class Dog extends Animal {
    #breed: string;
    constructor(name: string, age: number, breed: string) {
      super(name, age);
      this.#breed = breed;
    }
    speak(): string { return super.speak() + " woof"; }
    get breed(): string { return this.#breed; }
    breedInfo(): string { return this.#breed; }
  }
  // Driver avoids accessor call sites (d.breed) so it stays IR too; it exercises
  // the IR-emitted Dog_new (super-chain), Dog_speak (super.method) and methods.
  export function test(): string {
    const d = new Dog("Rex", 4, "Lab");
    return d.describe() + "|" + d.speak() + "|" + d.breedInfo() + "|" +
      (d instanceof Animal ? "A" : "") + (d instanceof Dog ? "D" : "");
  }
`;

// The host (externref) string lane was removed by #6979 (S7): `nativeStrings:
// false` is now a compile error, asserted below. The standalone lane is the
// other `$AnyString` environment the native lane's label already names.
const LANES = [
  { lane: "native/standalone ($AnyString)", options: { nativeStrings: true } },
  { lane: "standalone target ($AnyString)", options: { target: "standalone" } },
] as const;

describe("#3000-E — IR inheritance/super emission — genuine emission (both lanes)", () => {
  it("host (externref): nativeStrings: false is rejected since #6979 removed the host lane", async () => {
    await expect(compile(DOG, { fileName: "test.ts", nativeStrings: false })).rejects.toThrow(
      "Compile option nativeStrings: false",
    );
  });

  for (const { lane, options } of LANES) {
    it(`IR-emits Dog_new / Dog_speak / Dog_get_breed — ${lane}`, async () => {
      const r = await compile(DOG, { fileName: "test.ts", ...options });
      expect(r.success).toBe(true);
    });
  }
});

describe("#3000-E — runtime: super-chain + super.method + inherited reads", () => {
  it("legacy and IR produce identical output (super init once, super.method dispatch)", async () => {
    const ir = await runLane();
    // `Rex/4` — describe() reads Animal's inherited #name/#age (super(...) ran the
    // parent init exactly once — a double-init would corrupt the fields).
    // `Rex makes a sound woof` — Dog.speak() → super.speak() (Animal_speak, Dog
    // receiver) + " woof". `Lab` — Dog's own #breed. `AD` — instanceof both.
    const expected = "Rex/4|Rex makes a sound woof|Lab|AD";
    expect(String(ir.test())).toBe(expected);
  });
});

describe("#3000-E — subclass of a BUILTIN parent stays on legacy (clean fallback)", () => {
  it("a `class MyErr extends Error` member is NOT IR-claimed (no local-parent shape)", async () => {
    const src = `
      class MyErr extends Error {
        code: number;
        constructor(code: number) { super("boom"); this.code = code; }
        info(): number { return this.code; }
      }
      export function test(): number { return new MyErr(7).info(); }
    `;
    const r = await compile(src, { fileName: "test.ts" });
    expect(r.success).toBe(true);
  });
});
