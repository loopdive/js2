// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10933: calls of functions that the analysis knew and the code trapped in. */
import { describe, expect, it } from "vitest";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const PROGRAMS: readonly (readonly [string, string])[] = [
  [
    "a function in a private field that is assigned again",
    `class Q { #f = (x) => x + 1; set(g) { this.#f = g; } run() { return this.#f(2); } }
     function test() { const q = new Q(); const a = q.run(); q.set((x) => x * 10); return a + "," + q.run(); }`,
  ],
  [
    "the same in a statement",
    `let n = 0; class Q { #f = (x) => { n += x; }; set(g) { this.#f = g; } run() { this.#f(2); } }
     function test() { const q = new Q(); q.run(); q.set((x) => { n += x * 10; }); q.run(); return n; }`,
  ],
  [
    "a function in a static private field",
    `class Q { static #f = (x) => x + 1; static set(g) { Q.#f = g; } static run() { return Q.#f(2); } }
     function test() { const a = Q.run(); Q.set((x) => x * 10); return a + "," + Q.run(); }`,
  ],
  [
    "a function that super reads",
    `class A {} A.prototype.f = (x) => x + 1; class B extends A { run() { return super.f(2); } }
     function test() { const a = new B().run(); A.prototype.f = (x) => x * 3; return a + "," + new B().run(); }`,
  ],
  [
    "the same mixin twice",
    `const Mix = (B) => class extends B { m() { return super.m() + "x"; } };
     class A { constructor() { this.v = 1; } m() { return "a" + this.v; } } const D = Mix(Mix(A));
     function test() { return new D().m(); }`,
  ],
  [
    "the same mixin three times, with a constructor",
    `const Mix = (B) => class extends B { constructor() { super(); this.n = (this.n || 0) + 1; } };
     class A { constructor() { this.v = 1; } } const D = Mix(Mix(Mix(A)));
     function test() { const d = new D(); return d.n + "," + d.v; }`,
  ],
  [
    "a class that extends itself in a loop",
    `let P = class { constructor() { this.a = 1; } }; for (let i = 0; i < 3; i++) P = class extends P {};
     function test() { return new P().a; }`,
  ],
  [
    "the same mixin twelve times, each time only if a test says so",
    `const Mix = (B) => class extends B { m() { return super.m() + "x"; } };
     const has = { a: 1, b: 0 }; function flip(n) { has[n] = has[n] ? 0 : 1; } flip("b");
     class A { constructor() { this.v = 1; } m() { return "a" + this.v; } } let D = A;
     ${"if (has.a) D = Mix(D);\n".repeat(12)}
     function test() { return new D().m(); }`,
  ],
  [
    "a parent that is a class or a proxy of it",
    `const has = { a: 1, b: 0 }; function flip(n) { has[n] = has[n] ? 0 : 1; } flip("b");
     class A { constructor() { this.v = 1; } } class P extends A {}
     const X = class extends (has.a ? P : new Proxy(P, {})) {}, Y = class extends (has.b ? new Proxy(P, {}) : P) {};
     function test() { return new X().v + "," + new Y().v; }`,
  ],
];

describe("#10933 calls of functions that the analysis knows", { timeout: 120_000 }, () => {
  describe.each(["standalone", "linear"] as const)("%s", (target) => {
    it.each(PROGRAMS)("%s", async (_, source) =>
      expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source)),
    );
  });
});
