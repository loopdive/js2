// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5300 — a call of an overloaded function calls its implementation.

import { describe, expect, it } from "vitest";
import { makeIrImportedFunctionResolver } from "../src/ir/modules/imported-functions.js";
import { ts } from "../src/ts-api.js";
import { allAnswers } from "./helpers/both-answers.js";

/** Resolve the `overloaded`/`f` callee identifier through the real resolver. */
function resolveCallee(source: string, calleeName: string): { targetName: string } | undefined {
  const fileName = "/repo/entry.ts";
  const host: ts.CompilerHost = {
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? source : undefined),
    getSourceFile: (name, languageVersion) =>
      name === fileName ? ts.createSourceFile(name, source, languageVersion, true, ts.ScriptKind.TS) : undefined,
    getDefaultLibFileName: () => "/repo/lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/repo",
    getDirectories: () => [],
    directoryExists: (directoryName) => directoryName === "/repo",
    realpath: (path) => path,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram([fileName], { noLib: true, strict: false, target: ts.ScriptTarget.ES2022 }, host);
  const sourceFile = program.getSourceFile(fileName)!;
  const resolver = makeIrImportedFunctionResolver(program.getTypeChecker(), [sourceFile]);

  let callee: ts.Identifier | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === calleeName) {
      callee = node.expression;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  expect(callee, `no call to ${calleeName} in the fixture`).toBeDefined();
  const target = resolver.resolveTopLevelFunctionValue(callee!);
  if (!target) return undefined;
  // The admitted declaration must be the bodied IMPLEMENTATION, never one of
  // the bodiless signatures — the IR emits one callable and that is the body.
  expect(target.declaration.body, "admitted an overload signature instead of the implementation").toBeDefined();
  return { targetName: target.targetName };
}

describe("#5300 direct call to an overloaded function", () => {
  const SAME_SIGNATURE = `
function overloaded(value: number): number;
function overloaded(value: number): number { return value * 2 + 1; }
export function run(value: number): number { return overloaded(value) + overloaded(value + 1); }
`;
  const DIVERGENT = `
function f(a: number): number;
function f(a: number, b: number): number;
function f(a: number, b?: number): number { return a + (b ?? 0); }
export function run(value: number): number { return f(value) * 100 + f(value, 2); }
`;

  it.each([
    ["one signature like the implementation's", SAME_SIGNATURE],
    ["signatures of different lengths", DIVERGENT],
    ["an ambient function beside it", `declare function ambient(value: number): number;${SAME_SIGNATURE}`],
  ])("answers as Node does with %s", async (_, source) => {
    for (const value of [0, 5, -3, 1_000_000]) {
      const { js2, node } = await allAnswers(source, value);
      expect(js2).toEqual(node);
    }
  });

  it("admits the implementation of a compatible overload set as a direct-call target", () => {
    expect(
      resolveCallee(
        `
function overloaded(value: number): number;
function overloaded(value: number): number { return value + 1; }
export function run(value: number): number { return overloaded(value); }
`,
        "overloaded",
      ),
    ).toEqual({ targetName: "overloaded" });
  });

  it("refuses an overload set whose signatures diverge", () => {
    expect(resolveCallee(DIVERGENT, "f")).toBeUndefined();
  });

  // (c) Ambient signatures stay outside the executable unit inventory.
  it("ignores an ambient signature that merges into the overload set", () => {
    expect(
      resolveCallee(
        `
declare function ambient(value: number): number;
function ambient(value: number): number { return value + 1; }
export function run(value: number): number { return ambient(value); }
`,
        "ambient",
      ),
    ).toBeUndefined();
  });
});
