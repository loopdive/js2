// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9631: a method of Math is called directly where no code of the program can hold the object. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { engineAnswerOf, run, textOf } from "./helpers/sealed-programs.js";

/** `fill` stores under names that the file does not spell, so a look at the names alone rules out no member. */
const program = (before: string, answers: string): string =>
  `class V { constructor(x, y) { this.x = x; this.y = y; } length() { return Math.sqrt(this.x * this.x + this.y * this.y); }
     larger(o) { return Math.max(this.length(), o.length()); } }
   function fill(target, key, value) { target[key] = value; return target; }
   function t(f) { try { return String(f()); } catch (e) { return e.name; } }
   var o = fill({}, String(new Date(0).getTime()) + "k", 1), a = new V(3, 4), b = new V(6, 8); ${before}
   function test() { return [${answers}].join(); }`;

async function agrees(source: string): Promise<void> {
  expect(checkStructs(`${source}\nexport { test };`, "test();")).toMatchObject({ wrong: [], thrown: undefined });
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
}

const DIRECT = "a.length(), b.length(), a.larger(b), Math.sqrt(a.x + 1)";

describe("#9631 methods of Math", { timeout: 120_000 }, () => {
  it("run directly beside stores under unknown names, and give their number as it is", async () => {
    const source = program("", DIRECT);
    await agrees(source);
    const text = await textOf(source, "V_length__of_call_0");
    expect(text).toContain("f64.sqrt");
    expect(text).toMatch(/\(result f64\)/);
    expect(text).not.toMatch(/box|get_with_property|call_fn/);
  });

  it.each([
    ["a store by name", "Math.sqrt = function () { return 7; };"],
    ["a store under an unknown name", 'fill(Math, "sq" + "rt", function () { return 7; });'],
    ["a store through another name", "var m = Math; m.sqrt = function () { return 7; };"],
    ["a store that may not run", "if (a.x > 100) Math.sqrt = function () { return 7; };"],
    ["Object.assign", "Object.assign(Math, { sqrt() { return 7; } });"],
    ["a definition", 'Object.defineProperty(Math, "sqrt", { value() { return 7; } });'],
    ["a deleted method", "delete Math.sqrt;"],
    ["Object(Math)", "Object(Math).sqrt = function () { return 7; };"],
    ["a method that Math inherits", "Math.valueOf().sqrt = function () { return 7; };"],
    ["a proxy", "new Proxy(Math, {}).sqrt = function () { return 7; };"],
    [
      "a function that copies properties",
      "function extend(t) { var to = Object(t); for (var i = 1; i < arguments.length; i++) for (var k in arguments[i]) to[k] = arguments[i][k]; return to; } extend(Math, { sqrt() { return 7; } });",
    ],
    [
      "an accessor that Math inherits",
      "Object.defineProperty(Object.prototype, 'me', { get() { return this; } }); Math.me[['sq', 'rt'].join('')] = Math.abs;",
    ],
    [
      "a parent constructor that returns it",
      "class P { constructor() { return Math; } } class C extends P { sqrt = Math.abs; } new C();",
    ],
    ["a store after the first call", "var first = a.length(); Math.sqrt = Math.abs;"],
  ])("are looked up with %s", (_, before) =>
    agrees(
      program(
        before,
        "t(function () { return a.length(); }), t(function () { return Math.sqrt(16); }), typeof Math.max",
      ),
    ),
  );

  it("convert their arguments in order, with code of the program", () =>
    agrees(
      program(
        "var log = ''; function n(v) { return { valueOf() { log += v; return v; } }; }",
        "Math.max(n(1), n(3), n(2)), Math.sqrt(n(9)), Math.sqrt(), Math.sqrt('16'), Math.pow(n(2), n(5)), log, t(function () { return Math.sqrt(Symbol()); })",
      ),
    ));

  it("leave calls in tail position without a frame", async () => {
    const down = `class R { constructor(n) { this.n = n; }
      down() { if (this.n === 0) return Math.sqrt(4); this.n--; return this.down(); } }`;
    // The engine runs out of stack here.
    expect((await run(`"use strict"; ${program(down, "new R(100000).down()")}`)).answer).toBe("2");
  });

  it("are gone after a delete, those that arrays inherit too", () =>
    agrees(
      program("var list = [1]; delete Array.prototype.push;", "t(function () { return list.push(2); }), list.length"),
    ));

  it("stay direct beside a replaced static of Object", () =>
    agrees(
      program(
        "var keys = Object.keys({ q: 1 }).length; Object.values = function () { return 7; };",
        `keys, Object.values({}), ${DIRECT}`,
      ),
    ));

  it("are looked up in a with body", async () => {
    const source = program(
      "function within(o) { with (o) { return Math.sqrt(16); } }",
      `within({ Math: { sqrt() { return 7; } } }), within({}), ${DIRECT}`,
    );
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("are looked up where another realm's Math is read, as code may find the program's own the same way", async () => {
    const source = program(
      `var $262 = { createRealm() { return typeof __js2wasm_create_realm === "function" ? __js2wasm_create_realm() : undefined; } };
       var other = $262.createRealm(), found = { global() { return super.valueOf(); } }.global;
       found().Math.sqrt = function () { return 7; };`,
      "a.length(), Math.sqrt(16)",
    );
    expect((await run(source)).answer).toBe("7,7");
  });
});
