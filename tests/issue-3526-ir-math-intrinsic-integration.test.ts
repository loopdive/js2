// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { PURE_MATH_INTRINSIC_IDS, type IntrinsicId } from "../src/ir/intrinsics.js";
import { forEachInstrDeep, irVal, type IrFunction, type IrInstrIntrinsic } from "../src/ir/nodes.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { ts } from "../src/ts-api.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-3526-ir-math-intrinsic-integration");
const F64 = irVal({ kind: "f64" });
const BACKEND_OP_INTRINSICS = new Set<IntrinsicId>(["math.abs", "math.sqrt", "math.floor", "math.ceil", "math.trunc"]);
const BACKEND_SEQUENCE_INTRINSICS = new Set<IntrinsicId>(["math.fround"]);
const BACKEND_COMPOSITE_INTRINSICS = new Set<IntrinsicId>(["math.clz32", "math.imul", "math.max", "math.min"]);

function intrinsicInstructions(fn: IrFunction): IrInstrIntrinsic[] {
  const instructions: IrInstrIntrinsic[] = [];
  for (const block of fn.blocks) {
    for (const root of block.instrs) {
      forEachInstrDeep(root, (instr) => {
        if (instr.kind === "intrinsic") instructions.push(instr);
      });
    }
  }
  return instructions;
}

function minimalResolver(): IrLowerResolver {
  let nextType = 0;
  return {
    resolveFunc: () => 0,
    resolveGlobal: () => {
      throw new Error("resolveGlobal not used in this test");
    },
    resolveType: () => {
      throw new Error("resolveType not used in this test");
    },
    internFuncType: () => nextType++,
  };
}

describe("#3526 M1 semantic Math intrinsic integration", () => {
  it("keeps source meaning provider-free until the frozen manifest attaches exact providers", () => {
    const analysis = analyzeSource(`
      export function allMath(x: number, y: number): number {
        return Math.abs(x) + Math.sqrt(x) + Math.floor(x) + Math.ceil(x) + Math.clz32(x) + Math.trunc(x)
          + Math.asin(x) + Math.acos(x) + Math.atan(x) + Math.sin(x) + Math.cos(x) + Math.tan(x)
          + Math.asinh(x) + Math.acosh(x) + Math.atanh(x)
          + Math.sinh(x) + Math.cosh(x) + Math.tanh(x)
          + Math.cbrt(x) + Math.fround(x) + Math.round(x) + Math.sign(x)
          + Math.imul(x, y) + Math.max(x, y) + Math.min(x, y)
          + Math.exp(x) + Math.expm1(x) + Math.log(x) + Math.log10(x) + Math.log1p(x) + Math.log2(x)
          + Math.pow(x, y) + Math.atan2(x, y);
      }
    `);
    const declaration = analysis.sourceFile.statements.find(ts.isFunctionDeclaration);
    if (!declaration) throw new Error("missing allMath declaration");
    const lowered = lowerFunctionAstToIr(declaration, {
      ownerUnitId: identities.next("allMath").unitId,
      exported: true,
    }).main;
    const semantic = intrinsicInstructions(lowered);

    expect(semantic.map((instr) => instr.id).sort()).toEqual([...PURE_MATH_INTRINSIC_IDS].sort());
    expect(semantic.every((instr) => instr.provider === undefined)).toBe(true);
    expect(lowered.blocks.flatMap((block) => block.instrs).filter((instr) => instr.kind === "call")).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ target: { name: expect.stringMatching(/^Math_/) } })]),
    );
    expect(() => lowerIrFunctionToWasm(lowered, minimalResolver())).toThrowError(
      /semantic intrinsic math\.abs has no frozen provider/,
    );

    const prepared = prepareIrRuntimeManifest({
      functions: [lowered],
      sourceFile: analysis.sourceFile.fileName,
      policy: { target: "host", backend: "wasmgc" },
    });
    if (!prepared) throw new Error("expected a non-empty runtime manifest");
    const instructions = intrinsicInstructions(prepared.functions[0]!);

    expect(prepared.manifest.intrinsicUses.map((use) => use.id).sort()).toEqual([...PURE_MATH_INTRINSIC_IDS].sort());
    for (const instr of instructions) {
      if (BACKEND_OP_INTRINSICS.has(instr.id)) {
        expect(instr.provider).toMatchObject({ kind: "backend-op" });
      } else if (BACKEND_SEQUENCE_INTRINSICS.has(instr.id)) {
        expect(instr.provider).toEqual({ kind: "backend-sequence", sequence: "f64.fround" });
      } else if (BACKEND_COMPOSITE_INTRINSICS.has(instr.id)) {
        expect(instr.provider).toEqual({ kind: "backend-composite", operation: instr.id });
      } else {
        expect(instr.provider).toMatchObject({
          kind: "callable",
          target: { binding: { kind: "intrinsic", symbol: instr.id }, name: `Math_${instr.id.slice(5)}` },
        });
      }
    }
    expect(verifyIrFunction(prepared.functions[0]!)).toEqual([]);
    expect(() => lowerIrFunctionToWasm(prepared.functions[0]!, minimalResolver())).not.toThrow();
  });

  it("keeps the builder closed over the versioned semantic signatures", () => {
    const builder = new IrFunctionBuilder(identities.next("wrongArity"), [F64]);
    builder.openBlock();
    const x = builder.emitConst({ kind: "f64", value: 1 }, F64);
    expect(() => builder.emitIntrinsic("math.pow", [x])).toThrowError(/expects 2 argument/);
    builder.terminate({ kind: "return", values: [x] });
    builder.finish();
  });
});
