// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { ProgramRanges } from "../src/ir/analysis/program-ranges.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

it("keeps call ranges across a rewrite without reusing the old body's local facts", () => {
  const ids = createTestIrFunctionIdentityFactory("range-lifetime");
  const callee = ids.next("increment");
  const caller = ids.next("caller");
  const type = irVal({ kind: "f64" });

  function increment(rewritten: boolean) {
    const b = new IrFunctionBuilder(callee, [type]);
    const arg = b.addParam("x", type);
    b.openBlock();
    const constant = (value: number) => b.emitConst({ kind: "f64", value }, type);
    const input = rewritten ? b.emitBinary("f64.add", arg, constant(0), type) : arg;
    const result = b.emitBinary("f64.add", input, constant(1), type);
    b.terminate({ kind: "return", values: [result] });
    return { fn: b.finish(), input, result };
  }

  const b = new IrFunctionBuilder(caller, [type]);
  b.openBlock();
  const arg = b.emitConst({ kind: "f64", value: 42 }, type);
  const call = b.emitCall(irUnitFuncRef(callee), [arg], type);
  b.terminate({ kind: "return", values: [call] });
  const root = b.finish();
  const original = increment(false);
  const program = new ProgramRanges([root, original.fn]);
  const originalRanges = program.rangesOf(original.fn);
  const input = { min: 42, max: 42 };
  const result = { min: 43, max: 43 };
  expect(originalRanges.rangeOf(original.result)).toEqual(result);
  expect(program.rangesOf(root).rangeOf(call)).toEqual(result);

  const changed = increment(true);
  expect(changed.input).toBe(original.result);
  const current = program.rangesOfNarrowed(changed.fn);
  expect(current.rangeOf(changed.input)).toEqual(input);
  expect(current.rangeOf(changed.result)).toEqual(result);
  expect(program.rangesOf(original.fn)).toBe(originalRanges);
  expect(program.callRangesOf(callee.unitId)).toEqual({ parameters: [input], result });
});
