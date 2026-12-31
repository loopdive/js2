// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9570: what an instance inherits can go away: a deleted property of Object.prototype, and another prototype in the
// middle of the chain. The struct of the instance must not answer with what was there when it was made.
import { describe, expect, it } from "vitest";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const SHOW = `function show(read) { try { return String(read()); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }`;

const agrees = async (source: string): Promise<void> => expect((await run(source)).answer).toBe(engineAnswerOf(source));

describe("#9570 inherited values that go", { timeout: 240_000 }, () => {
  it.each([
    ["a value", `Object.prototype.k = 5;`, `this.v = v;`, `new A(1).k`],
    ["a method", `Object.prototype.k = function () { return this.v; };`, `this.v = v;`, `new A(1).k()`],
    ["a value below a field", `Object.prototype.k = 5;`, `this.v = v; if (v > 1) this.k = v;`, `new A(1).k`],
  ])("sees that %s of Object.prototype is deleted", (_, given, body, read) =>
    agrees(`${SHOW} ${given} function A(v) { ${body} }
      function test() { const before = show(() => ${read}); delete Object.prototype.k; return before + "," + show(() => ${read}); }`),
  );

  it.each([
    ["a class", `class A { constructor(v) { this.v = v; if (v > 1) this.k = v; } } A.prototype.k = "old";`],
    [
      "a constructor function",
      `function A(v) { this.v = v; if (v > 1) this.k = v; } A.prototype = Object.create({ k: "old" });`,
    ],
  ])("sees another prototype above the one of %s", (_, given) =>
    agrees(`${SHOW} ${given}
      function test() { const a = new A(1), b = new A(2), before = a.k + b.k;
        Object.setPrototypeOf(A.prototype, {}); delete A.prototype.k;
        return before + "," + show(() => a.k) + show(() => b.k) + show(() => new A(1).k); }`),
  );

  it("sees another parent of a derived class", () =>
    agrees(`${SHOW} class A { constructor(v) { this.v = v; if (v > 1) this.k = v; } } A.prototype.k = "old";
      class B extends A { constructor(v) { super(v); this.w = 1; } }
      function test() { const b = new B(1), before = b.k; Object.setPrototypeOf(B.prototype, {}); return before + "," + show(() => b.k); }`));
});
