// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { verifyIrBackendLegality } from "../src/ir/backend/legality.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { prepareIrRuntimeManifest } from "../src/ir/intrinsic-support.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../src/ir/lower.js";
import { forEachInstrDeep, irVal, irValSigned, type IrFunction, type IrInstrIntrinsic } from "../src/ir/nodes.js";
import { createEmptyModule, type FuncTypeDef, type WasmModule } from "../src/ir/types.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const identities = createTestIrFunctionIdentityFactory("issue-5136-ir-exact-touint32");
const F64 = irVal({ kind: "f64" });
const U32 = irValSigned({ kind: "i32" }, false);

function semanticToUint32(): IrFunction {
  const builder = new IrFunctionBuilder(identities.next("toUint32"), [U32], true);
  const value = builder.addParam("value", F64);
  builder.openBlock();
  const result = builder.emitIntrinsic("js.to_uint32", [value]);
  builder.terminate({ kind: "return", values: [result] });
  return builder.finish();
}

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

function resolverFor(module: WasmModule): IrLowerResolver {
  return {
    resolveFunc: () => 0,
    resolveGlobal: () => {
      throw new Error("resolveGlobal not used in this test");
    },
    resolveType: () => {
      throw new Error("resolveType not used in this test");
    },
    internFuncType: (type: FuncTypeDef) => {
      const index = module.types.length;
      module.types.push(type);
      return index;
    },
  };
}

describe("#5136 exact ToUint32 prerequisite", () => {
  it("freezes one dependency-free composite provider and rejects unsupported consumers", () => {
    const raw = semanticToUint32();
    const rawInstructions = intrinsicInstructions(raw);
    expect(rawInstructions).toEqual([expect.objectContaining({ id: "js.to_uint32", resultType: U32 })]);
    expect(rawInstructions[0]?.provider).toBeUndefined();
    expect(() => lowerIrFunctionToWasm(raw, resolverFor(createEmptyModule()))).toThrowError(
      /semantic intrinsic js\.to_uint32 has no frozen provider/,
    );

    for (const backend of ["wasmgc", "linear"] as const) {
      const prepared = prepareIrRuntimeManifest({
        functions: [raw],
        sourceFile: "issue-5136-semantic.ts",
        policy: { target: "standalone", backend },
      });
      if (!prepared) throw new Error("expected a non-empty runtime manifest");
      expect(prepared.manifest.intrinsicUses.map((use) => use.id)).toEqual(["js.to_uint32"]);
      expect(prepared.manifest.features).toEqual(["js.to_uint32"]);
      expect(prepared.manifest.hostCapabilities).toEqual([]);
      expect(prepared.manifest.providers).toEqual([
        expect.objectContaining({
          id: "backend.js.to_uint32",
          feature: "js.to_uint32",
          dependencies: [],
          hostCapabilities: [],
          implementation: { kind: "backend-composite", operation: "to-uint32" },
        }),
      ]);
      expect(intrinsicInstructions(prepared.functions[0]!)[0]?.provider).toEqual({
        kind: "backend-composite",
        operation: "to-uint32",
      });
      expect(verifyIrBackendLegality(prepared.functions[0]!, backend)).toEqual([]);
      expect(verifyIrBackendLegality(prepared.functions[0]!, "bytecode")[0]?.message).toContain(
        "bytecode backend does not support semantic intrinsic 'js.to_uint32'",
      );
      expect(verifyIrBackendLegality(prepared.functions[0]!, "porffor")[0]?.message).toContain(
        "porffor backend does not support semantic intrinsic 'js.to_uint32'",
      );
    }
  });
});

describe("#5136 exact ToUint32 prerequisite", () => {
  itAnswersAsNode([
    [
      "fixes the legacy Math.clz32/imul helper for large finite values",
      `export function clz(value: number): number { return Math.clz32(value); }
export function imul1(value: number): number { return Math.imul(value, 1); }
export function imul(left: number, right: number): number { return Math.imul(left, right); }`,
      [
        ["clz", NaN],
        ["imul1", NaN],
        ["clz", -Infinity],
        ["imul1", -Infinity],
        ["clz", Infinity],
        ["imul1", Infinity],
        ["clz", -0],
        ["imul1", -0],
        ["clz", 0],
        ["imul1", 0],
        ["clz", -5e-324],
        ["imul1", -5e-324],
        ["clz", 5e-324],
        ["imul1", 5e-324],
        ["clz", -0.999],
        ["imul1", -0.999],
        ["clz", 0.999],
        ["imul1", 0.999],
        ["clz", -3.9],
        ["imul1", -3.9],
        ["clz", 3.9],
        ["imul1", 3.9],
        ["clz", -1],
        ["imul1", -1],
        ["clz", 2147483647],
        ["imul1", 2147483647],
        ["clz", -2147483648],
        ["imul1", -2147483648],
        ["clz", 2147483648],
        ["imul1", 2147483648],
        ["clz", -2147483649],
        ["imul1", -2147483649],
        ["clz", 4294967295],
        ["imul1", 4294967295],
        ["clz", 4294967296],
        ["imul1", 4294967296],
        ["clz", 4294967297],
        ["imul1", 4294967297],
        ["clz", -4294967296],
        ["imul1", -4294967296],
        ["clz", -4294967297],
        ["imul1", -4294967297],
        ["clz", 9223372036854776000],
        ["imul1", 9223372036854776000],
        ["clz", 9223372036854778000],
        ["imul1", 9223372036854778000],
        ["clz", 18446744073709552000],
        ["imul1", 18446744073709552000],
        ["clz", 18446744073709556000],
        ["imul1", 18446744073709556000],
        ["clz", 36893488147419110000],
        ["imul1", 36893488147419110000],
        ["clz", -9223372036854778000],
        ["imul1", -9223372036854778000],
        ["clz", -18446744073709556000],
        ["imul1", -18446744073709556000],
        ["clz", -100000000000000000000],
        ["imul1", -100000000000000000000],
        ["clz", 100000000000000000000],
        ["imul1", 100000000000000000000],
        ["clz", -1.7976931348623157e308],
        ["imul1", -1.7976931348623157e308],
        ["clz", 1.7976931348623157e308],
        ["imul1", 1.7976931348623157e308],
        ["imul", 4294967295, 2],
        ["imul", 2147483648, 2],
        ["imul", 4294967295, 4294967295],
        ["imul", 4294967297, 4294967297],
        ["imul", 9223372036854778000, 3],
      ],
    ],
  ]);
});
