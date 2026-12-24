// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrValueId } from "../src/ir/nodes.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { projectConversion } from "../src/ir/passes/project-conversion.js";
import {
  prepareIrProgramAbiEntries,
  preparedIrDraftAbiLookup,
} from "../src/ir/prepared-program/program-abi-contracts.js";
import { admitTypedIrProgramInput } from "../src/ir/program-input.js";
import { optimizePreparedIrProgramIr } from "../src/ir/prepared-program/program-middleend-ir.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";

const ids = createTestIrFunctionIdentityFactory("prepared-truth");
const i32 = irVal({ kind: "i32" });
const ref = irVal({ kind: "externref" });
const truth = (b: IrFunctionBuilder, x: IrValueId) => b.emitIntrinsic("js.value.to_boolean", [x]);

function project(b: IrFunctionBuilder) {
  const before = b.finish();
  expect(verifyIrFunction(before)).toEqual([]);
  const after = projectConversion(before, "js.value.to_boolean");
  expect(verifyIrFunction(after)).toEqual([]);
  return after.blocks[0]!;
}

it("projects nested joins and preserves the chosen arm's write before testing its result", () => {
  const b = new IrFunctionBuilder(ids.next("nested"), [i32]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const slot = b.declareSlot("effect", { kind: "externref" });
  b.openBlock();
  const bit = truth(b, x);
  const joined = b.emitIfElseValue(
    bit,
    () =>
      b.emitIfElseValue(
        truth(b, y),
        () => x,
        () => y,
        ref,
      ),
    () => {
      b.emitSlotWrite(slot, y);
      return y;
    },
    ref,
  );
  b.terminate({ kind: "return", values: [truth(b, joined)] });

  const block = project(b);
  expect(block.terminator).toEqual({ kind: "return", values: [joined] });
  expect(block.instrs).toMatchObject([
    { kind: "intrinsic", result: bit },
    {
      kind: "if",
      result: joined,
      resultType: i32,
      then: [
        { kind: "intrinsic", args: [y] },
        { kind: "if", resultType: i32, then: [], thenValue: bit, else: [] },
      ],
      else: [
        { kind: "slot.write", value: y },
        { kind: "intrinsic", args: [y] },
      ],
    },
  ]);
});

it("retains carrier identity for a join with a branch argument and a truth consumer", () => {
  const b = new IrFunctionBuilder(ids.next("mixed"), [ref, i32]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  b.openBlock();
  const join = b.emitIfElseValue(
    truth(b, x),
    () => x,
    () => y,
    ref,
  );
  const target = b.reserveBlockId();
  const bit = truth(b, join);
  b.terminate({
    kind: "br_if",
    condition: bit,
    ifTrue: { target, args: [join, bit] },
    ifFalse: { target, args: [join, truth(b, join)] },
  });
  b.openReservedBlock(target, [ref, i32]);
  b.terminate({ kind: "return", values: [b.blockArg(0), b.blockArg(1)] });
  const block = project(b);
  expect(block.instrs).toMatchObject([
    { kind: "intrinsic" },
    { kind: "if", resultType: ref, thenValue: x, elseValue: y },
    { kind: "intrinsic", args: [join], result: bit },
  ]);
  expect(block.terminator).toMatchObject({ ifTrue: { args: [join, bit] }, ifFalse: { args: [join, bit] } });
});

it("reuses a snapshot across writes but reads the live slot in every loop region", () => {
  const b = new IrFunctionBuilder(ids.next("loop"), [i32]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const value = b.declareSlot("value", { kind: "externref" });
  const seen = b.declareSlot("seen", { kind: "i32" });
  b.openBlock();
  b.emitSlotWrite(value, x);
  const snapshot = b.emitSlotRead(value);
  const first = truth(b, snapshot);
  let condValue!: IrValueId;
  const cond = b.collectBodyInstrs(() => {
    const current = b.emitSlotRead(value);
    b.emitSlotWrite(seen, truth(b, current));
    condValue = truth(b, current);
  });
  const body = b.collectBodyInstrs(() => {
    b.emitSlotWrite(value, y);
    b.emitSlotWrite(seen, truth(b, snapshot));
    b.emitSlotWrite(seen, truth(b, b.emitSlotRead(value)));
  });
  const update = b.collectBodyInstrs(() => b.emitSlotWrite(seen, truth(b, b.emitSlotRead(value))));
  b.emitForLoop({ cond, condValue, body, update });
  b.terminate({ kind: "return", values: [truth(b, snapshot)] });
  const block = project(b);
  const loop = block.instrs.at(-1)!;
  if (loop.kind !== "for.loop") throw new Error("Missing loop");
  expect(loop.condValue).toBe(loop.cond[1]!.result);
  expect(loop.cond).toMatchObject([{ kind: "slot.read" }, { kind: "intrinsic" }, { kind: "slot.write" }]);
  expect(loop.body).toMatchObject([
    { kind: "slot.write", value: y },
    { kind: "slot.write", value: first },
    { kind: "slot.read" },
    { kind: "intrinsic" },
    { kind: "slot.write" },
  ]);
  expect(loop.update).toMatchObject([{ kind: "slot.read" }, { kind: "intrinsic" }, { kind: "slot.write" }]);
  expect(block.terminator).toEqual({ kind: "return", values: [first] });
});

it("does not bypass native Boolean boxing for a branded parameter with an unknown physical bit", () => {
  const b = new IrFunctionBuilder(ids.next("brand"), [i32, i32]);
  const arg = b.addParam("flag", irBool());
  b.openBlock();
  const box = b.emitIntrinsic("js.boolean.box", [arg]);
  const bit = truth(b, box);
  b.terminate({ kind: "return", values: [bit, truth(b, box)] });
  const block = project(b);
  expect(block.terminator).toEqual({ kind: "return", values: [bit, bit] });
  expect(block.instrs).toMatchObject([
    { id: "js.boolean.box", result: box },
    { id: "js.value.to_boolean", args: [box], result: bit },
  ]);
});

it("leaves a malformed conversion visible even after an identical operand was tested", () => {
  const b = new IrFunctionBuilder(ids.next("invalid"), [i32]);
  const x = b.addParam("x", ref);
  b.openBlock();
  truth(b, x);
  b.terminate({ kind: "return", values: [truth(b, x)] });
  const fn = b.finish();
  const block = fn.blocks[0]!;
  const invalid = {
    ...fn,
    blocks: [{ ...block, instrs: [block.instrs[0]!, { ...block.instrs[1]!, resultType: ref }] }],
  };
  expect(projectConversion(invalid, "js.value.to_boolean")).toEqual(invalid);
  expect(verifyIrFunction(invalid).length).toBeGreaterThan(0);

  const missing = fn.valueCount as IrValueId;
  const unknown = {
    ...fn,
    blocks: [{ ...block, instrs: block.instrs.map((i) => (i.kind === "intrinsic" ? { ...i, args: [missing] } : i)) }],
  };
  expect(projectConversion(unknown, "js.value.to_boolean")).toEqual(unknown);
  expect(verifyIrFunction(unknown).length).toBeGreaterThan(0);
});

it("projects only for exclusive standalone WasmGC, before runtime provider selection", () => {
  const { packet } = sourcePacket({ "./entry.ts": "export function main(x: number): boolean { return x > 0; }" });
  const fn = packet.ir.functions[0]!;
  const b = new IrFunctionBuilder(fn, fn.resultTypes, fn.exported);
  const x = b.addParam("x", irVal({ kind: "f64" }));
  b.openBlock();
  const box = b.emitIntrinsic("js.number.box", [x]);
  const result = b.emitBinary("i32.eq", truth(b, box), truth(b, box), fn.resultTypes[0]!);
  b.terminate({ kind: "return", values: [result] });
  const replacement = { ...packet, ir: { ...packet.ir, functions: [b.finish()] } };
  // Host presentation does not provide js.value.to_boolean. Inspect the shared middle end directly.
  const count = (policies: typeof typedOptions.runtimePolicies) => {
    const allocations = admitTypedIrProgramInput(replacement);
    const abi = preparedIrDraftAbiLookup(prepareIrProgramAbiEntries(replacement));
    const { ir } = optimizePreparedIrProgramIr(
      { ...replacement, policy: policies[0]!, abi },
      allocations,
      typedOptions.controls,
      createGvnCounters(),
      policies,
    );
    return ir.functions[0]!.blocks[0]!.instrs.filter((i) => i.kind === "intrinsic" && i.id === "js.value.to_boolean")
      .length;
  };
  const standalone = typedOptions.policy;
  const host = { backend: "wasmgc", target: "host" } as const;
  expect(count([standalone])).toBe(1);
  expect(count([standalone, host])).toBe(2);
  expect(count([host])).toBe(2);
});

it.each(["break", "continue"] as const)("keeps %s as the final instruction of a conditional arm", (mode) => {
  const b = new IrFunctionBuilder(ids.next(mode), [i32]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const seen = b.declareSlot("seen", { kind: "i32" });
  b.openBlock();
  const loopLabel = b.freshLoopLabel();
  let condValue!: IrValueId;
  const cond = b.collectBodyInstrs(() => {
    condValue = truth(b, y);
  });
  const body = b.collectBodyInstrs(() => {
    const value = b.emitIfElseValue(
      truth(b, y),
      () => {
        b.emitBrLabel(loopLabel, mode);
        return x;
      },
      () => y,
      ref,
    );
    b.emitSlotWrite(seen, truth(b, value));
  });
  b.emitWhileLoop({ cond, condValue, body, loopLabel });
  b.terminate({ kind: "return", values: [b.emitSlotRead(seen)] });
  const loop = project(b).instrs[0]!;
  if (loop.kind !== "while.loop") throw new Error("Missing loop");
  expect(loop.body[1]).toMatchObject({ kind: "if", resultType: ref, then: [{ kind: "br.label", mode }] });
});

it("keeps a logical string arm behind its original carrier boundary", () => {
  const b = new IrFunctionBuilder(ids.next("string"), [i32]);
  const x = b.addParam("x", { kind: "string" });
  const y = b.addParam("y", ref);
  b.openBlock();
  const join = b.emitIfElseValue(
    truth(b, y),
    () => x,
    () => y,
    ref,
  );
  b.terminate({ kind: "return", values: [truth(b, join)] });
  expect(project(b).instrs[1]).toMatchObject({ kind: "if", resultType: ref, thenValue: x, elseValue: y });
});

it("counts both uses in a repeated arm and keeps a separate escaping value", () => {
  const b = new IrFunctionBuilder(ids.next("shared"), [i32, ref]);
  const x = b.addParam("x", ref),
    y = b.addParam("y", ref);
  b.openBlock();
  const cond = truth(b, x);
  const escaping = b.emitIfElseValue(
    cond,
    () => x,
    () => y,
    ref,
  );
  const inner = b.emitIfElseValue(
    cond,
    () => escaping,
    () => escaping,
    ref,
  );
  const outer = b.emitIfElseValue(
    cond,
    () => inner,
    () => inner,
    ref,
  );
  b.terminate({ kind: "return", values: [truth(b, outer), escaping] });
  const block = project(b);
  expect(block.instrs.slice(1)).toMatchObject([
    { kind: "if", resultType: ref, result: escaping },
    { kind: "if", resultType: i32, result: inner },
    { kind: "if", resultType: i32, thenValue: inner, elseValue: inner },
  ]);
  expect(block.terminator).toMatchObject({ values: [outer, escaping] });
});

it("keeps independent truth tests in try, catch and finally", () => {
  const b = new IrFunctionBuilder(ids.next("exceptions"), [i32]);
  const x = b.addParam("x", ref);
  const payloadSlot = b.declareSlot("exception", { kind: "externref" }),
    result = b.declareSlot("answer", { kind: "i32" });
  b.openBlock();
  const branch = () =>
    b.collectBodyInstrs(() => {
      b.emitSlotWrite(result, truth(b, x));
      b.emitSlotWrite(result, truth(b, x));
    });
  b.emitTry({ body: branch(), catchClause: { payloadSlot, body: branch() }, finallyBody: branch() });
  b.terminate({ kind: "return", values: [truth(b, x)] });
  const block = project(b);
  const branched = block.instrs[0]!;
  if (branched.kind !== "try") throw new Error("Missing try");
  for (const body of [branched.body, branched.catchClause!.body, branched.finallyBody!]) {
    expect(body).toMatchObject([
      { kind: "intrinsic", args: [x] },
      { kind: "slot.write", value: body[0]!.result },
      { kind: "slot.write", value: body[0]!.result },
    ]);
  }
  expect(block.instrs[1]).toMatchObject({ kind: "intrinsic", args: [x] });
});
