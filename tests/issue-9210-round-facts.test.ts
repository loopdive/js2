// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9210) What does not change between the rounds of the object flow is asked once, and answers as before.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { isIndexName } from "../src/ir/analysis/object-flow/objects.js";
import { freezePreparedIrValue } from "../src/ir/program/data.js";
import { ts } from "../src/ts-api.js";

describe("#9210", () => {
  it("does not ask the checker in each round for the symbol of a name that is read or written", () => {
    const file = "./source.js";
    // Each round moves the array one variable further to the front.
    const text =
      "var a, b, c, d, e, f, g; function step() { a = b; b = c; c = d; d = e; e = f; f = g; g = []; } step(); a;";
    const { entryFile, checker } = analyzeMultiSource({ [file]: text }, file, undefined, { allowJs: true });
    const asked = new Map<ts.Node, number>();
    const counting = new Proxy(checker, {
      get(target, key) {
        if (key !== "getSymbolAtLocation") return Reflect.get(target, key);
        return (node: ts.Node) => {
          // The name of a function is asked for where the function is made.
          if (!ts.isFunctionDeclaration(node.parent)) asked.set(node, (asked.get(node) ?? 0) + 1);
          return target.getSymbolAtLocation(node);
        };
      },
    });
    const { flow } = knownTypes(entryFile, counting);
    // `source-index.ts` and `names.ts` ask too, but none of them once per round.
    expect(flow.growth.round).toBeGreaterThan(6);
    expect(Math.max(...asked.values())).toBeLessThan(6);
  });

  it("takes a name for an index exactly where a number spells it", () => {
    const names = [
      "0",
      "7",
      "42",
      "-1",
      "1.5",
      "1e21",
      "NaN",
      "Infinity",
      "-Infinity",
      "",
      "01",
      "-0",
      "1e3",
      "x1",
      "I",
      " 1",
    ];
    expect(names.filter(isIndexName)).toEqual(names.filter((name) => String(Number(name)) === name));
  });

  it("copies prepared data under any key, locked and as visible as it was", () => {
    const given = Object.defineProperty({ b: [1], a: { c: 2 } }, "hidden", { value: 3, writable: true });
    Object.defineProperty(given, "__proto__", { value: 4, enumerable: true });
    const copy = freezePreparedIrValue(given) as object;
    expect(Object.getPrototypeOf(copy)).toBe(null);
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Reflect.ownKeys(copy)).toEqual(["b", "a", "hidden", "__proto__"]);
    expect(Object.keys(copy)).toEqual(["b", "a", "__proto__"]);
  });
});
