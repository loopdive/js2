// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9184: the report of the places that decide at run time names the line, the work, the reason and the loops around it.
import { describe, expect, it } from "vitest";
import { findSlowSpots } from "../scripts/annotate-ir.mts";
import { formatSlowSpots } from "../src/ir/text/slow-spots.js";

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
