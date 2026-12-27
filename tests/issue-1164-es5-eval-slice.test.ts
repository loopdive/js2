// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #1164 — `eval(text);` and `(0, eval)(text);` as statements. */

import { describe, expect, it } from "vitest";
import { exactGlobalEvalStatement } from "../src/eval-call-shape.js";
import { compile, type CompileResult } from "../src/index.js";
import { ts } from "../src/ts-api.js";

function errorsOf(result: CompileResult): string {
  return result.errors.map((error) => error.message).join("\n");
}

async function compileTracked(source: string): Promise<CompileResult> {
  const result = await compile(source, {
    fileName: "issue-1164-es5-eval-slice.ts",
    skipSemanticDiagnostics: true,
  });
  expect(result.success, errorsOf(result)).toBe(true);
  return result;
}

function firstCall(source: string): ts.CallExpression {
  const sourceFile = ts.createSourceFile(
    "issue-1164-call-shape.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let found: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && ts.isCallExpression(node)) found = node;
    if (!found) ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  expect(found, source).toBeDefined();
  return found!;
}

describe("#1164 ES5 eval slice — statements", () => {
  it("recognizes only the canonical statement spelling", () => {
    expect(exactGlobalEvalStatement(firstCall("(0, eval)(source);"))?.direct).toBe(false);
    expect(exactGlobalEvalStatement(firstCall("((0), (eval))(source);"))?.direct).toBe(false);
    expect(exactGlobalEvalStatement(firstCall("(0, eval)?.(source);"))?.direct).toBe(false);
    // (#7106 A2c) the same statement shape also names a direct eval; the caller proves its scope.
    expect(exactGlobalEvalStatement(firstCall("eval(source);"))?.direct).toBe(true);

    for (const source of [
      "const result = (0, eval)(source);",
      "(1, eval)(source);",
      "(0, eval)();",
      "(0, eval)(source, source);",
      "(0, eval)(...sources);",
    ]) {
      expect(exactGlobalEvalStatement(firstCall(source)), source).toBeUndefined();
    }
  });

  it.each([
    ["direct eval", `export function probe(source: string): number { eval(source); return 1; }`],
    ["value-producing indirect eval", `export function probe(source: string): unknown { return (0, eval)(source); }`],
    ["non-string union", `export function probe(source: string | number): number { (0, eval)(source); return 1; }`],
    ["zero arguments", `export function probe(): number { (0, eval)(); return 1; }`],
    ["two arguments", `export function probe(source: string): number { (0, eval)(source, source); return 1; }`],
    ["spread argument", `export function probe(sources: string[]): number { (0, eval)(...sources); return 1; }`],
    ["nonzero comma lhs", `export function probe(source: string): number { (1, eval)(source); return 1; }`],
  ])("compiles %s", async (_label, source) => {
    await compileTracked(source);
  });

  it("calls no eval of the host", async () => {
    const result = await compileTracked(
      `export function probe(source: string): number { (0, eval)(source); return 1; }`,
    );
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  });
});
