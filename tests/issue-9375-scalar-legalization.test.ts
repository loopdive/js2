// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { irModuleGlobalRef } from "../src/ir/abi-bindings.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFuncRef, IrFunction } from "../src/ir/core/nodes.js";
import { irDynamic, irVal } from "../src/ir/core/types.js";
import { hasOnlyScalarOperations } from "../src/ir/program/dynamic-carrier-types.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import {
  foldsBuiltinMember,
  pristineBuiltinGlobal,
  replacesGlobalFunction,
} from "../src/ir/realm/builtin-global-binding.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { sourceInput, sourcePacket } from "./helpers/typed-program-fixtures.js";

const ids = createTestIrFunctionIdentityFactory("scalar-legalization");
const f64 = irVal({ kind: "f64" });
const callee = irUnitFuncRef(ids.next("helper"));
function body(call: IrFuncRef = callee): IrFunction {
  const builder = new IrFunctionBuilder(ids.next("read"), [f64]);
  const x = builder.addParam("x", f64);
  builder.openBlock();
  const home = irModuleGlobalRef(ids.sourceId, 0, "n");
  const sum = builder.emitBinary("f64.add", x, builder.emitGlobalGet(home, f64), f64);
  builder.emitGlobalSet(home, sum);
  builder.terminate({ kind: "return", values: [builder.emitCall(call, [sum], f64)] });
  return builder.finish();
}

it("admits direct scalar calls and source bindings, retaining checks for helpers with the same label", () => {
  expect(hasOnlyScalarOperations(body())).toBe(true);
  expect(hasOnlyScalarOperations(body(irIntrinsicFuncRef("helper")))).toBe(false);
  expect(hasOnlyScalarOperations(body(irRuntimeFuncRef("helper")))).toBe(false);
});

it("checks unused parameters, intermediate values, returns and frames", () => {
  const fn = body();
  const block = fn.blocks[0]!;
  const dynamic = irDynamic();
  expect(hasOnlyScalarOperations({ ...fn, params: [{ ...fn.params[0]!, type: dynamic }] })).toBe(false);
  expect(hasOnlyScalarOperations({ ...fn, resultTypes: [dynamic] })).toBe(false);
  expect(hasOnlyScalarOperations({ ...fn, funcKind: "generator" })).toBe(false);
  const instrs = block.instrs.map((i) => (i.kind === "global.get" ? { ...i, resultType: dynamic } : i));
  expect(hasOnlyScalarOperations({ ...fn, blocks: [{ ...block, instrs }] })).toBe(false);
});

it("keeps nested branches on the regular path", () => {
  const { packet } = sourcePacket({ "./entry.ts": "export function main(x:number){if(x) return x; return x+1}" });
  const fn = packet.ir.functions.find((f) => f.name === "main")!;
  expect(hasOnlyScalarOperations(fn)).toBe(false);
});

it("still visits values beneath imports, variable statements, blocks and returns", () => {
  const { checker, sourceFiles } = sourceInput({
    "./base.ts": "export const pattern = /a/;",
    "./entry.ts":
      'import {pattern} from "./base"; export function f(){let value=(pattern.exec); {return (value || Symbol.iterator);}}',
  });
  const facts = programObjects(sourceFiles, false, {
    isPristineGlobal: pristineBuiltinGlobal(checker, sourceFiles),
    replacesFunction: (name) => replacesGlobalFunction(checker, sourceFiles, name),
    foldsBuiltinMember: foldsBuiltinMember(checker, sourceFiles),
  });
  expect(facts.realmFamilies).toContain("regexp");
  expect(facts.methodValues).toContain("exec");
  expect(facts.symbolKeys).toContain("iterator");
});
