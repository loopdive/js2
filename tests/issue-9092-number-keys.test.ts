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
/**
 * `name()` is any value to the analysis, and `defineProperty` when the program runs. The array of that name keeps the
 * realm function without counting as a mention of it. `key` finds the stored value, and `Math.trunc` is replaced.
 */
const program = (module: string, stores: string, key = "X[far]"): string =>
  numberProgramSource([
    `${DATA}const defineProperty = ["definePropert"]; function name() { return defineProperty[0] + "y"; }\n${module}`,
    `${stores}; const k = X[${key}]; if (k) Object[k](Math.valueOf(), "trunc", { value: () => 7 }); return Math.trunc(1.5);`,
  ]);

const NUMBERS: Readonly<Record<string, string>> = {
  "a counter": program("", "for (let i = 0; i < 8; i++) X[i] = name()"),
  "sums and compound steps": program("", "let i = 0; const j = 2; while (i < 4) { X[i + j] = name(); i += j; }"),
  "arithmetic on anything": program(
    "",
    "X[Y[far] * 2] = name(); X[Y[far] & 7] = name(); X[+Y[far]] = name(); X[Y[far] >>> 1] = name()",
  ),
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
  "the global `undefined`": program(
    "function one() { const undefined = 1; return undefined; }",
    "X[undefined] = name()",
  ),
  "a BigInt": program("const big = 10n ** 30n;", "X[big] = name()", "big"),
  "a BigInt an object converts to": program(
    "const big = { valueOf: () => 10n ** 15n };",
    "X[big * big] = name()",
    "big * big",
  ),
  "a BigInt, counted": program("let big = 10n ** 30n;", "X[++big] = name()", "big++"),
  "a `var` without a value beside another": program("function one() { let i = 1; return i; } var i;", "X[i] = name()"),
  "one a loop hands out": program("", "for (const i of [Y[far]]) X[i] = name()"),
};

function truncIsDirect(source: string): boolean {
  const { checker, sourceFiles } = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
  const isBuiltin = foldsBuiltinMember(checker, sourceFiles);
  const isReplaced = (node: ts.Node): boolean =>
    (ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Math" &&
      node.name.text === "trunc" &&
      !isBuiltin(node.expression)) ||
    forEachChild(node, isReplaced) === true;
  return !sourceFiles.some(isReplaced);
}

describe("whether a store may be one of the property `undefined`", () => {
  it.each(Object.entries(NUMBERS))("not under %s", (_name, source) => {
    expect(truncIsDirect(source)).toBe(true);
  });
  it.each(Object.entries(MISSING))("under %s", (_name, source) => {
    expect(truncIsDirect(source)).toBe(false);
  });
});

describe.each(["wasmgc", "linear"] as const)("the value stored under a key on %s", (backend) => {
  it.each(Object.entries({ ...NUMBERS, ...MISSING }))("%s", async (_name, source) => {
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});
