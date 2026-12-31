// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10700) Where a value can be one of many arrays, the analysis follows their `concat` once and not once for each.
import type ts from "typescript";
import { expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../src/ir/analysis/object-flow/known.js";

const MANY = 60;

/** `list` is one of many arrays, each with an object of its own; the last statement is what they give. */
function analyzed(result: string, mostCalls?: number, before = "") {
  const arrays = Array.from({ length: MANY }, (_, index) => `if (globalThis.c${index}) list = [{ p${index}: 1 }];`);
  const text = `${before} let list = ["text"]; ${arrays.join("\n")} ${result};`;
  const { sourceFile, checker } = analyzeSource(text, "input.js", { allowJs: true });
  const types = knownTypes(sourceFile, checker, { isScript: true, mostCalls });
  const last = sourceFile.statements.at(-1) as ts.ExpressionStatement;
  return types?.expression(last.expression);
}

it("finds the elements of each array and of the argument", () => {
  const joined = analyzed("list.concat([1])[0]")!;
  expect(joined.open).toBeUndefined();
  expect(objectsOf(joined)).toHaveLength(MANY);
  expect([...joined.types].filter((type) => typeof type === "string").sort()).toEqual(["int32", "string", "undefined"]);
});

it("follows one call for all of them", () => {
  expect(analyzed("list.concat(list)", MANY - 1)).toBeDefined();
});

it("keeps an array with a constructor of its own apart from the others", () => {
  const own = "function Own() {} const made = [1]; made.constructor = Own;";
  const joined = analyzed("(globalThis.c ? list : made).concat([1])[0]", undefined, own)!;
  expect(joined.open).toBeDefined();
  expect(objectsOf(joined).length).toBeGreaterThanOrEqual(MANY);
});
