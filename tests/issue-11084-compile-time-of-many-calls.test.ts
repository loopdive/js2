// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11084) Octane's Mandreel calls a few functions tens of thousands of times each, in one file. */
import { expect, it } from "vitest";

import { analyzeMultiSource, withDiagnostics } from "../src/checker/index.js";
import { localOf } from "../src/ir/analysis/object-flow/locals.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { FixedParts } from "../src/ir/packed/fixed-parts.js";
import { countRealmSites } from "../src/ir/realm/realm-entry.js";
import { listUnder } from "../src/shared/contracts/list-under.js";
import { ts } from "../src/ts-api.js";

it("adds to a list in place", () => {
  const lists = new Map<string, number[]>();
  listUnder(lists, "a", 1);
  const first = lists.get("a");
  listUnder(lists, "a", 2);
  listUnder(lists, "b", 3);
  expect(lists.get("a")).toBe(first);
  expect([...lists]).toEqual([
    ["a", [1, 2]],
    ["b", [3]],
  ]);
});

it("counts the realms of a file in time that grows with its calls", () => {
  const timeFor = (calls: number): number => {
    const file = ts.createSourceFile("calls.js", "f();".repeat(calls), ts.ScriptTarget.Latest, true);
    const started = performance.now();
    expect(countRealmSites(file)).toBe(0);
    return performance.now() - started;
  };
  timeFor(10_000);
  // The list of 100,000 calls copied for each of them takes half a minute.
  expect(timeFor(100_000)).toBeLessThan(5_000);
}, 120_000);

it("changes the diagnostics of an analysis without asking for its types", () => {
  let asked = 0;
  const ast = analyzeMultiSource({ "a.ts": "export const a = 1;" }, "a.ts", undefined, {
    provenTypes: () => {
      asked++;
      return [];
    },
  });
  const changed = withDiagnostics(ast, { diagnostics: [] });
  expect(changed.sourceFiles).toBe(ast.sourceFiles);
  expect(asked).toBe(0);
  expect(changed.checker).toBe(ast.checker);
  expect(asked).toBe(1);
});

it("finds the uses of each of many variables with one name in time that grows with their number", () => {
  const timeFor = (functions: number): number => {
    const text = "function f() { var i; i = 1; return i; }\n"
      .repeat(functions)
      .replace(/f\(/g, () => `f${functions--}(`);
    const { checker, entryFile } = analyzeMultiSource({ "a.js": text }, "a.js", undefined, { allowJs: true });
    const variables: ts.Symbol[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node)) variables.push(checker.getSymbolAtLocation(node.name)!);
      ts.forEachChild(node, visit);
    };
    visit(entryFile);
    const started = performance.now();
    for (const variable of variables) expect(localOf(variable, entryFile, [], checker)?.uses.size).toBe(3);
    return performance.now() - started;
  };
  timeFor(100);
  // 3,000 functions that each go through the 9,000 uses of `i` take half a minute.
  expect(timeFor(3_000)).toBeLessThan(3_000);
}, 120_000);

it("remembers the numbers of more instructions than V8's WeakMap can tell apart", () => {
  const parts = new FixedParts();
  const resultType = { kind: "val", val: { kind: "f64" } };
  const first = { kind: "const", value: { kind: "f64", value: 1 }, resultType } as unknown as IrInstr;
  const number = parts.numberOf(first);
  const kept: IrInstr[] = [];
  const started = performance.now();
  for (let count = 0; count < 3_000_000; count++) {
    const instr = {} as IrInstr;
    kept.push(instr);
    parts.remember(instr, number);
  }
  // One map for all of them takes half a minute.
  expect(performance.now() - started).toBeLessThan(20_000);
  expect(parts.numberOf(first)).toBe(number);
}, 120_000);
