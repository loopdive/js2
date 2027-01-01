// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9151: which arrays hold instances and other values and are used only as arrays, and that this holds as programs run. */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";

const folder = process.env.OCTANE_MODULES ?? ".tmp/octane";

const checked = (source: string) => {
  const result = checkArrays(source);
  expect(result.wrong, source).toEqual([]);
  expect(result.thrown, source).toBeUndefined();
  return result;
};

const CLASS = "function C(n) { this.n = n; } C.prototype.get = function () { return this.n; };";

describe("#9151 arrays of instances", () => {
  it.each([
    ["instances", `${CLASS} var a = [new C(1), new C(2)]; a[1].get();`],
    ["instances of two constructors", `${CLASS} function D() {} var a = [new C(1)]; a.push(new D()); a[0];`],
    ["null and holes", `${CLASS} var a = new Array(3); a[0] = null; a[1] = new C(1); a[1].n;`],
    ["strings", "var a = [1]; a[1] = 'x'; a[0];"],
    ["null beside numbers", "var a = [1]; a[1] = null; a[0];"],
    ["nothing", "var a = new Array(2); a[0];"],
    ["arrays", `${CLASS} var a = [[new C(1)], []]; a[1].push(a[0].pop()); a[1][0].n;`],
    [
      "a field that push and pop change",
      `${CLASS} function L() { this.e = []; } var l = new L(); l.e.push(new C(1)); l.e.pop().n;`,
    ],
    ["a length that is written", `${CLASS} var a = [new C(1)]; a.length = 0; a[0];`],
    ["a key that may be null", `${CLASS} var a = [new C(1)]; function f(i) { return a[i]; } f(null); f(0).n;`],
  ])("accepts %s", (_, source) => {
    const { makers, ofNumbers, accesses } = checked(source);
    expect(makers.length).toBeGreaterThan(0);
    expect(ofNumbers).toEqual([]);
    expect(accesses[0]).toBe(accesses[1]);
  });

  it.each([
    ["push and pop", "var a = [1]; a.push(2, 3); a.pop() + a[0];"],
    ["a length that is written", "var a = [1]; a.length = 0; a[0]; a.length;"],
    ["a key that may be null", "var a = [1]; function f(i) { return a[i]; } f(null); f(0);"],
  ])("takes arrays of numbers with %s", (_, source) => {
    expect(checked(source).ofNumbers).toContain("[1]");
  });

  it.each([
    ["a store under a key that may be null", "var k = null; if (!k) k = 0; var a = [1]; a[k] = 2; a[0];"],
    ["a store of what may be no length", "var a = [1]; a.length = '0'; a[0];"],
    ["an array spread into one that is used in other ways", "var a = [1]; [...a].toReversed(); a[0];"],
    ["a spread argument of push", "var a = [1]; a.push(...[2]); a[0];"],
    ["a push that is no call", "var a = [1]; var f = a.push; a[0];"],
    ["an array in a literal that is no such array", "var a = [1]; [a].toReversed(); a[0];"],
    ["an array in a pattern", "var a = [1], b; [[b]] = [a]; a[0];"],
    ["another method in its place", "Array.prototype.push = function () {}; var a = [1]; a.push(2); a[0];"],
    ["an array whose elements an unknown use reads", "var b = [1], a = [b]; b[0]; a[0][0]; JSON.stringify(a);"],
    ["an array in one that is sorted", "var b = [1], a = [b]; a.sort(); b[0];"],
    ["the name null on the prototype of arrays", "Array.prototype['null'] = 5; var a = [1]; a[null]; a[0];"],
  ])("refuses %s", (_, source) => {
    expect(checked(source).makers.filter((maker) => maker !== "[2]")).toEqual([]);
  });

  it.for([
    ["richards", 3],
    ["deltablue", 2],
    ["raytrace", 2],
    ["splay", 3],
  ] as const)("holds in Octane's %s", { timeout: 300_000 }, ([bench, makers], { skip }) => {
    const file = `${folder}/${bench}.module.js`;
    if (!existsSync(file)) skip(`${file} is missing`);
    const result = checkArrays(readFileSync(file, "utf8"), "octane_run(1); octane_teardown();");
    expect(result.thrown).toBeUndefined();
    expect(result.wrong).toEqual([]);
    expect(result.makers.length).toBeGreaterThanOrEqual(makers);
  });
});
