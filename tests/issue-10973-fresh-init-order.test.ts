// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { definitionsOf } from "../src/ir/analysis/value-ranges.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { calledIntrinsic } from "../src/ir/core/node-questions.js";
import { asValueId, irDynamic, irVec, type IrValueId } from "../src/ir/nodes.js";
import { legalizeFreshOrdinaryRecordWrites } from "../src/ir/program/dynamic-fresh-ordinary-record.js";
import { CARRIER, F64 } from "../src/ir/program/dynamic-value-types.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { DISTINCT_RECORD_INITIALIZER } from "../src/shared/contracts/ordinary-record-layout.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("fresh-order");

// Keep the three original writes visible in the general arm of a failed initialization.
function writesWith(middle: (b: IrFunctionBuilder, count: IrValueId, value: IrValueId) => IrValueId) {
  const b = new IrFunctionBuilder(ids.next("write"), [], false, new AllocSiteRegistry());
  const receiver = b.addParam("receiver", irDynamic());
  const value = b.addParam("value", irDynamic());
  const count = b.addParam("count", F64);
  b.openBlock();
  const key = (name: string) => b.emitBox(b.emitStringConst(name), irDynamic());
  b.emitDynMemberSet(receiver, key("a"), value);
  b.emitDynMemberSet(receiver, key("b"), b.emitBox(middle(b, count, value), irDynamic()));
  b.emitDynMemberSet(receiver, key("c"), value);
  b.terminate({ kind: "return", values: [] });
  const fn = b.finish();
  expect(verifyIrFunction(fn)).toEqual([]);
  const input = fn.blocks[0]!.instrs;
  let next = fn.valueCount;
  const output = legalizeFreshOrdinaryRecordWrites(
    input,
    definitionsOf(fn),
    () => asValueId(next++),
    (run) => [...run],
  );
  return { input, output };
}

it("keeps the first write before a repetition that can throw for a negative count", () => {
  const { input, output } = writesWith((b, count) => b.emitStringRepeat(b.emitStringConst("x"), count, "ascii"));
  expect(output).toEqual(input);
});

it.each(["to_string", "object_tag", "json_stringify"] as const)("keeps dyn.%s after the first setter", (op) => {
  const { input, output } = writesWith((b, _count, value) => {
    if (op === "to_string") return b.emitDynToString(value);
    if (op === "object_tag") return b.emitDynObjectTag(value);
    return b.emitDynJsonStringify(value, { kind: "string" });
  });
  expect(output).toEqual(input);
});

it("leaves a fresh ordinary object after the preceding write", () => {
  const { input, output } = writesWith((b) => b.emitCall(irIntrinsicFuncRef("js.object.create-default"), [], CARRIER));
  expect(output).toEqual(input);
});

it("prepares a non-throwing fixed vector once and preserves the original writes on a miss", () => {
  const { input, output } = writesWith((b, count) => {
    b.emitVecNewFixed([count], F64, irVec(F64, false));
    return count;
  });
  const writes = input.filter((op) => op.kind === "dyn.member_set");
  expect(writes).toHaveLength(3);
  const calls = output.filter((op) => calledIntrinsic(op) === DISTINCT_RECORD_INITIALIZER);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  expect(call).toMatchObject({
    args: [writes[0]!.recv, ...writes.map((w) => w.key), ...writes.map((w) => w.value), expect.any(Number)],
  });
  expect(output.filter((op) => op.kind === "vec.new_fixed")).toHaveLength(1);
  expect(output.at(-1)).toMatchObject({ kind: "if.stmt", cond: call.result, then: [], else: writes });
});
