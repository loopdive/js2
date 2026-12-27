// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { TsCheckerOracle } from "../src/checker/oracle.js";
import {
  emptyArrayInferenceDiagnostic,
  inferEmptyArrayElementTypes,
  type EmptyArrayInferenceResult,
} from "../src/ir/arrays/array-element-inference.js";
import { ts } from "../src/ts-api.js";

describe("#3501 empty-array element inference", () => {
  it("closes aliases and control-flow joins before selecting the numeric vector type", () => {
    const result = inferenceFor(`
      function probe(flag) {
        const values = [];
        const alias = values;
        const joined = flag ? values : alias;
        joined[0] = 1;
        return joined[0];
      }
    `);

    expect(result).toEqual({
      kind: "resolved",
      elementKind: "number",
      elementValType: { kind: "f64" },
      aliases: ["values", "alias", "joined"],
      evidence: ["number"],
      int32Narrowed: false,
    });
  });

  it("rejects mixed, escaping, and unresolved groups with stable diagnostics", () => {
    const mixed = inferenceFor(`
      function probe() {
        const values = [];
        values[0] = 1;
        values[1] = "x";
        return 0;
      }
    `);
    const escaping = inferenceFor(`
      function probe() {
        const values = [];
        const alias = values;
        alias[0] = 1;
        consume(alias);
        return 0;
      }
    `);
    const unresolved = inferenceFor(`
      function probe() {
        const values = [];
        return values.length;
      }
    `);

    expect(mixed).toMatchObject({ kind: "rejected", reason: "mixed", evidence: ["number", "string"] });
    expect(escaping).toMatchObject({ kind: "rejected", reason: "escaping", aliases: ["values", "alias"] });
    expect(unresolved).toMatchObject({ kind: "rejected", reason: "unresolved", evidence: [] });
    expect(emptyArrayInferenceDiagnostic(mixed, "probe")).toBe(
      "ir/from-ast: empty array 'values' has mixed element evidence [number, string] (probe)",
    );
    expect(emptyArrayInferenceDiagnostic(escaping, "probe")).toBe(
      "ir/from-ast: empty array 'values' escapes before its element type is closed (probe)",
    );
    expect(emptyArrayInferenceDiagnostic(unresolved, "probe")).toBe(
      "ir/from-ast: empty array 'values' has unresolved supported element evidence (probe)",
    );
  });
});

function inferenceFor(source: string): EmptyArrayInferenceResult {
  const { sourceFile, checker } = analyzeSource(source, "issue-3501-inference.js");
  const fn = sourceFile.statements.find(ts.isFunctionDeclaration);
  if (!fn) throw new Error("inference fixture has no function declaration");
  let literal: ts.ArrayLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isArrayLiteralExpression(node) && node.elements.length === 0) literal ??= node;
    ts.forEachChild(node, visit);
  };
  visit(fn);
  if (!literal) throw new Error("inference fixture has no empty array literal");
  const result = inferEmptyArrayElementTypes(fn, new TsCheckerOracle(checker)).resultForLiteral(literal);
  if (!result) throw new Error("empty array inference produced no result");
  return result;
}
