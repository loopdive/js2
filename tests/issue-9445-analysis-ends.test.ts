// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9445) The object flow comes to an end on what npm packages do, or gives up.
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { AnalysisWork } from "../src/ir/analysis/object-flow/analysis-work.js";
import { knownTypes, knownTypesWhile } from "../src/ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../src/ir/analysis/object-flow/known.js";

const analyzed = (text: string) => {
  const file = "./source.js";
  const { entryFile, checker } = analyzeMultiSource({ [file]: text }, file, undefined, { allowJs: true });
  return [entryFile, checker] as const;
};

describe("#9445", () => {
  it("ends where code outside gets what stands for all objects that it has", () => {
    const { outside } = knownTypes(...analyzed("1;"), { isScript: true }).flow;
    outside.handOut(outside.anyObject);
    const [any] = objectsOf(outside.anyObject);
    expect(any!.isHandedOut).toBe(true);
    expect(any!.names()).toEqual([]);
    expect(any!.iterated.types.size).toBe(0);
  });

  it("ends where a method that writes lastIndex is the setter that this write runs", () => {
    const text = "var o = {}; o.__defineSetter__(unknown(), RegExp.prototype.test); o.lastIndex = 1;";
    expect(knownTypes(...analyzed(text), { isScript: true })).toBeDefined();
  });

  it("discards an exhausted round without walking the remaining statements", () => {
    const program = analyzed("function one() { return 1; } one(); one(); one(); Math.abs(7);");
    const work = new AnalysisWork();
    const known = (mostCalls: number) =>
      knownTypesWhile(() => () => true, ...program, { isScript: true, mostCalls, work });
    const visitedLast = () => [...work.byExpression.keys()].some((at) => at.getText() === "Math.abs(7)");
    expect(known(2)).toBeUndefined();
    expect(visitedLast()).toBe(false);
    expect(known(100)).toBeDefined();
    expect(visitedLast()).toBe(true);
  });

  it.each([
    ["new DataView(buffer)", "getInt8"],
    ["new ArrayBuffer(8)", "slice"],
  ])("(#9849) calls each method once where hundreds of `%s` get into one variable", (made, method) => {
    const times = 300;
    const text = `const buffer = new ArrayBuffer(8); let made; ${`made = ${made}; made.${method}(0); `.repeat(times)}`;
    expect(
      knownTypesWhile(() => () => true, ...analyzed(text), { isScript: true, mostCalls: 10 * times }),
    ).toBeDefined();
  });
});
