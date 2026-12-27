// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { TsCheckerOracle } from "../src/checker/oracle.js";
import {
  emptyArrayInferenceDiagnostic,
  inferEmptyArrayElementTypes,
  type EmptyArrayInferenceResult,
} from "../src/ir/arrays/array-element-inference.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { PorfforModuleAssembler } from "../src/experimental/porffor/assembler.js";
import { asBlockId, type IrFunction } from "../src/ir/nodes.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
const porfforIdentities = createTestIrFunctionIdentityFactory("issue-3501-porffor-bindings");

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

describe("#3501 shared planned-vector backend operations", () => {
  it("rejects non-f64 vector helper suffixes instead of mapping them to the f64 runtime", () => {
    const assembler = new PorfforModuleAssembler();
    expect(() => assembler.resolveFunc(irIntrinsicFuncRef("__vec_elem_set_1"))).toThrow(
      "porffor assembler: unsupported non-f64 vector helper '__vec_elem_set_1' (expected type index 0)",
    );
  });

  it("does not treat a builtin-looking source unit as an intrinsic", () => {
    const assembler = new PorfforModuleAssembler();
    const identity = porfforIdentities.next("__vec_elem_set_1");
    const func: IrFunction = {
      ...identity,
      params: [],
      resultTypes: [],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [],
          terminator: { kind: "return", values: [] },
        },
      ],
      exported: false,
      valueCount: 0,
    };

    const handle = assembler.declareIrFunction(func);

    expect(assembler.resolveFunc(irUnitFuncRef(identity))).toBe(handle);
    expect(() => assembler.resolveFunc(irIntrinsicFuncRef(identity.name))).toThrow(/unsupported non-f64 vector/);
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
