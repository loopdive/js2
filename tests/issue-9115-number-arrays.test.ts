// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9115: which arrays hold only numbers and are used only as such, and that this holds while the programs run. */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { programsIn } from "./helpers/type-view-programs.js";

const folder = process.env.OCTANE_MODULES ?? ".tmp/octane";

const checked = (source: string) => {
  const result = checkArrays(source);
  expect(result.wrong, source).toEqual([]);
  expect(result.thrown, source).toBeUndefined();
  return result;
};

describe("#9115 arrays of numbers", () => {
  it.each([
    ["a literal", "var a = [1, 2.5, -0]; a[0] + a[1];"],
    ["a literal with holes", "var a = [1, , 3]; a[1];"],
    [
      "a length that is filled later",
      "(function () { var a = new Array(4); for (var i = 0; i < 4; i++) a[i] = i / 2; return a[2]; })();",
    ],
    ["an array that grows", "var a = []; a[0] = 1; a[a.length] = 2; a[1]++; a[0] += 3;"],
    ["a call of Array", "var a = Array(2); a[0] = 1; a[0];"],
    ["indices that are no elements", "var a = [1]; a[-1] = 2; a[0.5] = 3; a[NaN] = 4; a[-1] + a[0.5] + a[NaN] + a[7];"],
    ["a parameter and a result", "function f(a, i) { a[i] = 1; return a; } var a = [0]; f(a, 0)[0] + f([2], 3)[0];"],
    [
      "a field",
      "function C() { this.a = new Array(3); } C.prototype.set = function (i, v) { this.a[i] = v; }; var c = new C(); c.set(1, 2); c.a[1];",
    ],
    [
      "a captured variable",
      "function F() { var a = [0, 0]; this.get = function (i) { return a[i]; }; this.swap = function (b) { var t = a; a = b; b = t; }; } var f = new F(); f.swap([1, 2]); f.get(1);",
    ],
    ["null and undefined next to it", "var a = null, b; if (a == null) a = [1]; b = a; b && b[0]; b === a;"],
  ])("accepts %s", (_, source) => {
    const { makers, accesses } = checked(source);
    expect(makers.length).toBeGreaterThan(0);
    expect(accesses[0]).toBe(accesses[1]);
  });

  it.each([
    ["the characters of a text by a spread", "var a = [...'12']; a[0];"],
    ["a string key", "var a = [1]; a['0'];"],
    ["a key that can be text", "var a = [1]; for (var k in { 0: 1 }) a[k];"],
    ["another property", "var a = [1]; a.name = 2; a[0];"],
    ["another method", "var a = [1]; a.toReversed(); a[0];"],
    ["a deleted element", "var a = [1]; delete a[0]; a[0];"],
    ["a function in it that is called", "var a = [1]; try { a[0](); } catch (e) {}"],
    ["an iterator", "var a = [1]; a[Symbol.iterator](); a[0];"],
    ["an enumeration", "var a = [1]; for (var k in a); a[0];"],
    ["a spread argument", "var a = [1]; Math.max(...a); a[0];"],
    ["a conversion to text", "var a = [1]; '' + a; a[0];"],
    ["a comparison with a string", "var a = [1]; a == '1'; a[0];"],
    ["instanceof", "var a = [1]; a instanceof Array; a[0];"],
    ["in", "var a = [1]; 0 in a; a[0];"],
    ["a pattern with a default", "var a = [1]; var [b = 2] = a; a[0];"],
    ["a parameter's pattern with a rest", "function f([...b]) { return b; } var a = [1]; f(a); a[0];"],
    ["a built-in function that gets it", "var a = [1]; Object.keys(a); a[0];"],
    ["a call that binds it", "var a = [1]; (function () { return this[0]; }).call(a); a[0];"],
    ["arguments that hold it", "function f() { return arguments[0][0]; } var a = [1]; f(a); a[0];"],
    ["a thrown array", "var a = [1]; try { throw a; } catch (e) { e[0]; } a[0];"],
    ["an array as a prototype", "var a = [1]; var o = Object.create(a); o[0]; a[0];"],
    ["an array of another kind at the same access", "function f(a) { return a[0]; } f([1]); f(['x']);"],
    ["an index on the prototype of arrays", "Array.prototype[3] = 5; var a = [1]; a[3]; delete Array.prototype[3];"],
    ["another key of a number there", "Object.prototype.NaN = 5; var a = [1]; a[0 / 0]; delete Object.prototype.NaN;"],
    [
      "an index with a getter there",
      'Object.defineProperty(Array.prototype, "1", { get() { return 5; }, configurable: true }); var a = [1]; a[1];',
    ],
    ["an index on the prototype of objects", "Object.prototype[3] = 5; var a = [1]; a[3]; delete Object.prototype[3];"],
    ["a list of arguments for Array", "var a = new Array(...[1, 2]); a[0];"],
    ["another object named Array", "var Array = function () { this[0] = 1; }; var a = new Array(1); a[0];"],
  ])("refuses %s", (_, source) => {
    expect(checked(source).makers).toEqual([]);
  });

  it("a name that nothing declares gives no value to an element", () => {
    expect(checked("var a = [1]; function f() { a[0] = missing; } a[0];").makers).toHaveLength(1);
    expect(checked("var a = [1]; (0, eval)('var missing = 1'); function f() { a[0] = missing; } a[0];").makers).toEqual(
      [],
    );
  });

  it.each(["start-up", "methods", "properties", "layouts", "calls", "everyday", "numbers"])(
    "holds in the programs of %s.js",
    (file) => {
      for (const [name, source] of programsIn(file))
        if (!/\b(import|require|await)\b/.test(source)) expect(checkArrays(source).wrong, name).toEqual([]);
    },
  );

  it.for([
    ["navier-stokes", 7, 102],
    ["crypto", 8, 186],
    ["richards", 2, 13],
    ["raytrace", 1, 10],
  ] as const)("holds in Octane's %s", { timeout: 300_000 }, ([bench, makers, accesses], { skip }) => {
    const file = `${folder}/${bench}.module.js`;
    if (!existsSync(file)) skip(`${file} is missing`);
    const result = checkArrays(readFileSync(file, "utf8"), "octane_run(1); octane_teardown();");
    expect(result.thrown).toBeUndefined();
    expect(result.wrong).toEqual([]);
    expect(result.ofNumbers).toHaveLength(makers);
    expect(result.accesses[0]).toBe(accesses);
  });
});
