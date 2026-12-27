// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#4243) `arguments.callee` as a REAL own property of the standalone arguments
// object (ES5 §10.6 step 13.a), continuing #4221's explicitly-deferred
// arguments-object model change.
//
// `callee` is the function itself, and a property that is not enumerable. In strict code it is an accessor that throws.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { expectScriptCompletes } from "./helpers/answers-as-node.js";

/** What `test()` of a module, so strict code, answers. */
async function runStandalone(source: string): Promise<number> {
  const result = await compile(source, {
    fileName: "issue-4229.ts",
    target: "standalone",
  });
  expect(result.success, result.errors.map((error) => `L${error.line}: ${error.message}`).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return (instance.exports as { test(): number }).test();
}

describe("#4243 arguments.callee is an own property (§10.6 step 13.a)", () => {
  it("is the function object itself for a declaration (S10.6_A4 #1)", () =>
    expectScriptCompletes(`
      function f1() { return arguments.callee; }
      if (f1() !== f1) throw new Error("another function");
    `));

  it("is the function object itself for a function expression (S10.6_A4 #2)", () =>
    expectScriptCompletes(`
      var f2 = function () { return arguments.callee; };
      if (f2() !== f2) throw new Error("another function");
    `));

  it("carries {writable: true, enumerable: false, configurable: true} (10.6-12-2)", () =>
    expectScriptCompletes(`
      function f1() { return Object.getOwnPropertyDescriptor(arguments, "callee"); }
      var d = f1();
      if (d.writable !== true) throw new Error("writable");
      if (d.enumerable !== false) throw new Error("enumerable");
      if (d.configurable !== true) throw new Error("configurable");
      if (d.hasOwnProperty("get") || d.hasOwnProperty("set")) throw new Error("accessor");
    `));

  it("answers hasOwnProperty and typeof (S10.6_A3_T1)", () =>
    expectScriptCompletes(`
      function f1() { return arguments; }
      if (!f1().hasOwnProperty("callee")) throw new Error("hasOwnProperty");
      if (typeof f1().callee !== "function") throw new Error("typeof");
    `));

  it("stays out of for-in (the non-enumerable bit, observed dynamically)", () =>
    expectScriptCompletes(`
      function f1(a, b) { for (var k in arguments) if (k === "callee") throw new Error("listed"); }
      f1(1, 2);
    `));

  it("does not disturb the elements or length it is installed alongside", async () => {
    expect(
      await runStandalone(`
        function f1(): number {
          var a: any = arguments;
          return a.length === 3 && a[0] === 7 && a[2] === 9 ? 1 : 0;
        }
        export function test(): number { return f1(7, 8, 9); }
      `),
    ).toBe(1);
  });

  it("is a %ThrowTypeError% ACCESSOR in a strict function (§10.6 step 14)", async () => {
    // (#4555) This assertion used to be `descriptor === undefined`, with the
    // note that #4243 gated the sloppy DATA property off but did not mint the
    // accessor step 14 specifies. That accessor now exists, so the strict
    // arguments object carries `{ get, set, enumerable: false,
    // configurable: false }` — the shape test262's `10.6-13-c-3-s` checks.
    expect(
      await runStandalone(`
        function f1(): number {
          "use strict";
          var d: any = Object.getOwnPropertyDescriptor(arguments as any, "callee");
          if (d === undefined) return 0;
          if (d.enumerable !== false || d.configurable !== false) return 0;
          if (!d.hasOwnProperty("get") || !d.hasOwnProperty("set")) return 0;
          if (d.hasOwnProperty("value") || d.hasOwnProperty("writable")) return 0;
          return 1;
        }
        export function test(): number { return f1(); }
      `),
    ).toBe(1);
  });

  it("makes a WRITE to strict arguments.callee throw TypeError (§10.6 step 14, 10.6-14-c-4-s)", async () => {
    // (#4555) The set half of the poison. `arguments-callee-poison.ts` covers
    // only a direct syntactic READ; a write — and a write through an escaped
    // arguments object — needs the real accessor.
    expect(
      await runStandalone(`
        function f1(): any { "use strict"; return arguments; }
        export function test(): number {
          var argObj: any = f1();
          try { argObj.callee = 1; return 1; } catch (e) { return e instanceof TypeError ? 2 : 3; }
        }
      `),
    ).toBe(2);
  });

  it("throws TypeError on a direct read in strict code (§10.6 step 14, 10.6-2gs)", async () => {
    expect(
      await runStandalone(`
        function f1(): any { "use strict"; return (arguments as any).callee; }
        export function test(): number {
          try { f1(); return 1; } catch (e) { return e instanceof TypeError ? 2 : 3; }
        }
      `),
    ).toBe(2);
  });

  it("throws for the computed form too (arguments['callee'])", async () => {
    expect(
      await runStandalone(`
        function f1(): any { "use strict"; return (arguments as any)["callee"]; }
        export function test(): number {
          try { f1(); return 1; } catch (e) { return e instanceof TypeError ? 2 : 3; }
        }
      `),
    ).toBe(2);
  });

  it("does NOT throw when the function declares its own `arguments`", async () => {
    // The load-bearing negative: the poison is keyed on the IMPLICIT binding.
    // A user-declared `arguments` is an ordinary object and `.callee` on it is
    // an ordinary (missing) property read, not a spec poison — turning that
    // into a throw would break working sloppy programs. `10.6-6-3`/`10.6-6-4`
    // in this same test262 directory use exactly this shape.
    expect(
      await runStandalone(`
        function f1(): number {
          "use strict";
          var args: any = { callee: 5 };
          return args.callee;
        }
        export function test(): number { return f1(); }
      `),
    ).toBe(5);
  });
});
