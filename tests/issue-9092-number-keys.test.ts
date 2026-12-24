// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9092) A store under a key that is always a number makes no property "undefined" of a typed array, so what it stores
 * is no key a read may find there, and `Math` stays the built-in. The analysis is asked first, then the program runs
 * compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { foldsBuiltinMember } from "../src/ir/realm/builtin-global-binding.js";
import { forEachChild, ts } from "../src/ts-api.js";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const DATA = "const X = new Int32Array(8); const Y = new Int32Array(8); let far = 9; far += 0;\n";
/** `stores` store `name()`, which is any value to the analysis; a missing element then is the key `defineProperty`. */
const program = (module: string, stores: string): string =>
  numberProgramSource([
    `${DATA}const names = ["definePropert"]; function name() { return names[0] + "y"; }\n${module}`,
    `${stores}; const o = Object; const k = X[X[far]]; if (k) o[k](Math, "trunc", { value: () => 7 }); return Math.trunc(1.5);`,
  ]);

const NUMBERS: Readonly<Record<string, string>> = {
  "a counter": program("", "for (let i = 0; i < 8; i++) X[i] = name()"),
  "sums and compound steps": program("", "let i = 0; const j = 2; while (i < 4) { X[i + j] = name(); i += j; }"),
  "arithmetic on anything": program("", "X[Y[far] * 2] = name(); X[Y[far] & 7] = name(); X[-Y[far]] = name()"),
  "a number a condition chooses": program("", "let i = far > 3 ? 1 : 2; X[i || 3] = name(); X[(i = 4)] = name()"),
  "a parameter that every call passes a number": program("function put(i) { X[i] = name(); }", "put(1); put(2 * far)"),
};

const MISSING: Readonly<Record<string, string>> = {
  "a missing element": program("", "X[Y[far]] = name()"),
  "a variable that takes one": program("", "let i = 1; i = Y[far]; X[i] = name()"),
  "a chosen one": program("", "X[far > 3 ? Y[far] : 1] = name()"),
  "a sum of texts": program("", "const a = 'unde'; X[a + 'fined'] = name()"),
  "a parameter that one call passes one": program("function put(i) { X[i] = name(); }", "put(1); put(Y[far])"),
  "a `var` before its value": program("", "X[early] = name(); var early = 1"),
  "a variable without a value": program("", "let i; X[i] = name(); i = 1"),
  "a name that is a number elsewhere": program(
    "function one() { const i = 1; return i; }",
    "let i = Y[far]; X[i] = name()",
  ),
  "one a loop hands out": program("", "for (const i of [Y[far]]) X[i] = name()"),
};

function mathIsDirect(source: string): boolean {
  const { checker, sourceFiles } = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
  const isBuiltin = foldsBuiltinMember(checker, sourceFiles);
  const isReplaced = (node: ts.Node): boolean =>
    (ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Math" &&
      !isBuiltin(node.expression)) ||
    forEachChild(node, isReplaced) === true;
  return !sourceFiles.some(isReplaced);
}

describe("whether a store may be one of the property `undefined`", () => {
  it.each(Object.entries(NUMBERS))("not under %s", (_name, source) => {
    expect(mathIsDirect(source.replace('(Math, "trunc"', '({}, "trunc"'))).toBe(true);
  });
  it.each(Object.entries(MISSING))("under %s", (_name, source) => {
    expect(mathIsDirect(source.replace('(Math, "trunc"', '({}, "trunc"'))).toBe(false);
  });
});

describe.each(["wasmgc", "linear"] as const)("the value stored under a key on %s", (backend) => {
  // A realm function reached under an unspelled name aborts, before this change too, so the text spells it here.
  const spelled = Object.entries(MISSING).map(([name, source]) => [
    name,
    source.replace('names[0] + "y"', '"defineProperty"'),
  ]);
  it.each([...Object.entries(NUMBERS), ...spelled])("%s", async (_name, source) => {
    expect((await buildNumberProgram(source!, backend)).value).toBe(expectedNumber(source!));
  });
});
