// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9184: the report of the places that decide at run time names the line, the work, the reason and the loops around it.
import { describe, expect, it } from "vitest";
import { findSlowSpots } from "../scripts/annotate-ir.mts";
import { formatSlowSpots } from "../src/ir/text/slow-spots.js";

const LISTS = "lists the property names of an unknown object";
const PROGRAM = `function dot(a, b) { return a.x * b.x; }
function apply(f, n) { return f(n); }
var list = [{ x: 1 }, { x: 2, y: 1 }];
var total = 0;
for (var j = 0; j < 9; j++)
  for (var k = 0; k < 2; k++)
    total += dot(list[k], list[1]);
apply(function (n) { return n; }, total);
apply(String, "a");
console.log(total);
`;

describe("#9184 slow spots", () => {
  const spots = findSlowSpots("a.js", PROGRAM);
  const inFunction = (name: string) => spots.filter(({ functionName }) => functionName === name);

  it("names a lookup in a function that two loops of its caller run, and the parameter that causes it", () => {
    expect(inFunction("dot")).toContainEqual(
      expect.objectContaining({
        line: 1,
        work: "looks up a property by name",
        reason: "the type of the parameter `a` is not proven",
        runs: 100,
      }),
    );
  });

  it("names a call of an unknown function outside every loop", () => {
    expect(inFunction("apply")).toContainEqual(
      expect.objectContaining({ line: 2, work: "calls a function that is not known", runs: 1 }),
    );
  });

  /** The reasons of the spots with this work; code that was inlined into its caller has a row of its own there. */
  const reasonsOf = (source: string, work: string) =>
    findSlowSpots("w.js", source).flatMap((spot) => (spot.work === work ? [spot.reason] : []));
  const unproven = (name: string) => `the type of the parameter \`${name}\` is not proven`;

  it.each([
    ["function f(o, k) { return o[k]; } f({ a: 1 }, 'a'); f([1], 0);", "looks up a key of unknown type", "o"],
    ["function f(a, b) { return a + b; } f(1, 2); f('a', {});", "finds out whether + adds or joins text", "a"],
    ["function f(a, b) { return a < b; } f(1, 2); f('a', {});", "compares values of unknown type", "a"],
    ["function f(a, b) { return a === b; } f(1, 2); f('a', {});", "compares values of unknown type", "a"],
    ["function f(o, v) { o.x = v; } f({}, 1); f([], 'a');", "stores a property by name", "o"],
    ["function f(o) { delete o.x; } f({}); f([]);", "deletes a property by name", "o"],
    ["function f(o) { return new o(); } f(Object); f(Array);", "constructs with a function that is not known", "o"],
    ["function f(o) { var n = 0; for (var k in o) n++; return n; } f({}); f([]);", LISTS, "o"],
  ])("knows the work and its cause in %s", (source, work, parameter) => {
    expect(reasonsOf(source, work)).toContain(unproven(parameter));
  });

  it("does not blame the stored value for a store, and names what takes a box", () => {
    const source = "class P { constructor(q) { this.q = q; } } new P(1); new P('a');";
    expect(reasonsOf(source, "stores a property by name")).not.toContain(unproven("q"));
    expect(reasonsOf("var t = 'a'; for (var i = 0; i < 9; i++) t = i;", "puts a number in a box")).toContain(
      "`t` holds any value",
    );
  });

  it("lists the most costly first, and no helper of the compiler", () => {
    const costs = spots.map(({ runs, count }) => runs * count);
    expect(costs).toEqual([...costs].sort((a, b) => b - a));
    expect(spots.filter(({ functionName }) => functionName.startsWith("__"))).toEqual([]);
  });

  it("finds nothing in proven number code, and an end for a function that calls itself in a loop", () => {
    const numbers = "var s = 0; for (var i = 0; i < 9; i++) s += i * 2;";
    expect(formatSlowSpots("n.js", findSlowSpots("n.js", numbers))).toBe("n.js: nothing is decided at run time\n");
    const recursive = "function f(o, n) { for (var i = 0; i < n; i++) f(o[i], n - 1); }\nf([[[1]], 'a'], 2); f({}, 0);";
    expect(Math.max(...findSlowSpots("r.js", recursive).map(({ runs }) => runs))).toBe(1e6);
  });
});
