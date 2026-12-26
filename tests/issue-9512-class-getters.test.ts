// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9512: reading a getter of a class whose instances are structs is a direct call. */
import { describe, expect, it } from "vitest";
import { check, checkModules, engineAnswerOf, run, textOf } from "./helpers/sealed-programs.js";

const ACCOUNT = `class Account { constructor(cents) { this.cents = cents; this.reads = 0; }
  get euros() { this.reads++; return this.cents / 100; } get self() { return this; } get nothing() {} }`;

const report = (...reads: string[]): string =>
  `function t(f) { try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
   function test() { return [${reads.map((read) => `t(function () { return ${read}; })`).join()}].join(); }`;

describe("#9512 getters of classes", { timeout: 120_000 }, () => {
  it("run directly, with their effects, once for each read", () =>
    check(
      `${ACCOUNT} var a = new Account(250);
       ${report("a.euros", "a.euros + a.euros", "a.reads", "a.self === a", "a.self.self.euros", "a.nothing", 'a["euros"]', "a.reads")}`,
      ["Account"],
    ));

  it("leave no generic read in the caller", async () => {
    const source = `${ACCOUNT} function total(a) { var sum = 0; for (var i = 0; i < 9; i++) sum += a.euros; return sum; }
      function test() { return String(total(new Account(200))); }`;
    expect(await run(source)).toEqual({ answer: "18", sealed: ["Account"] });
    expect(await textOf(source, "total")).not.toMatch(/member_get|get_with_property/);
  });

  it("are found on a parent, and replaced by those of a child", () =>
    check(
      `class A { constructor(n) { this.n = n; } get v() { return this.n; } get w() { return "w" + this.v; } }
       class B extends A { constructor(n) { super(n); this.m = 1; } get v() { return -this.n; } }
       class C extends A { constructor(n) { super(n); this.k = 2; } }
       var all = [new A(1), new B(2), new C(3)], out = [];
       function test() { for (var i = 0; i < 3; i++) out.push(all[i].v, all[i].w); return out.join(); }`,
      ["A", "B", "C"],
    ));

  it("leave the inherited methods of a derived class direct calls", async () => {
    const source = `class A { constructor(n) { this.n = n; } get v() { return this.n; } twice() { return this.v * 2; } }
      class B extends A { constructor(n) { super(n); this.m = 1; } }
      function sum(b) { return b.twice() + b.v; } function test() { return String(sum(new B(4))); }`;
    expect(await run(source)).toEqual({ answer: "12", sealed: ["B"] });
    expect(await textOf(source, "sum")).not.toMatch(/call_fn_method|get_with_property/);
  });

  it("stand beside fields, inherited values and other objects under the same key", () =>
    check(
      `class A { constructor() { this.a = 1; } get key() { return "getter"; } }
       class B { constructor() { this.key = "field"; } }
       class C { constructor() { this.c = 1; } key() { return "method"; } }
       function read(o) { return o.key; }
       ${report(
         "read(new A)",
         "read(new B)",
         "typeof read(new C)",
         "read({ key: 5 })",
         "read({})",
         "read(null)",
         "read(undefined)",
         'read("text")',
         "read([1])",
       )}`,
      ["A", "B", "C"],
    ));

  it("give a function that is called, and an object that is null", () =>
    check(
      `class A { constructor(f, next) { this.f = f; this.next = next; } get run() { return this.f; } get after() { return this.next; } }
       var a = new A(function (n) { return n + 1; }, new A(null, null));
       ${report("a.run(4)", "a.after.after === null", "a.after.run", "a.after.run(1)", "a?.after?.after?.after === undefined", "a.after.after.run")}`,
      ["A"],
    ));

  it("throw what their code throws", () =>
    check(
      `class A { constructor() { this.a = 1; } get bad() { throw new TypeError("no"); } } var a = new A;
       ${report("a.bad", "a.bad + 1", "a.a")}`,
      ["A"],
    ));

  it.each([
    ["a setter beside it", "set v(n) { this.n = n; }", "[(a.v = 5, a.v)]"],
    ["a store", "", "[t(function () { 'use strict'; a.v = 5; }), a.v]"],
    ["an update", "", "[t(function () { 'use strict'; a.v++; }), a.v]"],
    ["a deletion", "", "[delete a.v, a.v]"],
    [
      "a getter that code replaces",
      "",
      "[a.v, Object.defineProperty(A.prototype, 'v', { get() { return 9; } }) && a.v]",
    ],
    ["a value in its place", "", "[a.v, Object.defineProperty(A.prototype, 'v', { value: 8 }) && a.v]"],
    ["a getter that is deleted", "", "[a.v, delete A.prototype.v, a.v]"],
    ["another prototype", "", "[a.v, Object.setPrototypeOf(a, { v: 7 }).v]"],
    ["a getter of its own", "", "[Object.defineProperty(a, 'v', { get() { return 6; } }).v]"],
    ["code outside", "", "[JSON.stringify(a), Object.keys(a), A.prototype.v]"],
    ["a computed name", "get ['x' + 1]() { return 3; }", "[a.x1, a.v]"],
    ["a private name", "get #p() { return 4; } p() { return this.#p; }", "[a.p(), a.v]"],
  ])("answer as before with %s", async (_, member, reads) => {
    const source = `class A { constructor() { this.n = 1; } get v() { return this.n; } ${member} } var a = new A;
      function t(f) { try { return f(); } catch (e) { return e.name; } }
      function test() { return ${reads}.join(); }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("hide a variable of their module from another one", () =>
    checkModules(
      {
        "ledger.mjs": `let sum = 0; export function pay(n) { sum += n; }
          class Ledger { constructor() { this.name = "l"; } get total() { return sum; } } export const ledger = new Ledger();`,
        "main.mjs": `import { ledger, pay } from "./ledger.mjs";
          export function test() { pay(3); pay(4); return ledger.total + ledger.name; }`,
      },
      ["Ledger"],
    ));

  it.each([
    [
      "a computed key",
      "var key = 'n'; for (var i = 0; i < 1; i++) key += ''; return [a.v, { n: 4 }[key]].join();",
      "1,4",
    ],
    [
      "a key that names a built-in",
      "var key = 'constr'; key += 'uctor'; return [a.v, {}[key], [][key]].join();",
      "1,,",
    ],
    [
      "such a key from an enumeration",
      "var out = [a.v]; for (var k in { constructor: 1, n: 2 }) out.push(typeof { n: 3 }[k]); return out.join();",
      "1,undefined,number",
    ],
    [
      "a store under such a key",
      "var o = {}; for (var k in { constructor: 1 }) o[k] = 5; return [a.v, o.constructor].join();",
      "1,5",
    ],
  ])("run directly in a build that guards keys, beside %s", async (_, body, answer) => {
    const source = `class A { constructor() { this.n = 1; } get v() { return this.n; } } var a = new A; function test() { ${body} }`;
    for (const target of ["standalone", "linear"])
      expect(await run(source, "real", { guardKeys: true, target })).toEqual({ answer, sealed: ["A"] });
  });
});
