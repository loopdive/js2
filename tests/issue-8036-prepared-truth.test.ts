// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { preparedPresentationPolicy } from "../src/compiler/prepared-provider-census.js";
import { slotSsaOf } from "../src/ir/analysis/slot-ssa.js";
import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { irUnitFuncRef, irRuntimeFuncRef } from "../src/ir/core/callable-bindings.js";
import { specializePreparedKindTests } from "../src/ir/program/dynamic-value-chains.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrValueId } from "../src/ir/nodes.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { projectTruth } from "../src/ir/passes/project-truth.js";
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
  const after = projectTruth(before);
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

function nativeTruth(b: IrFunctionBuilder) {
  const fn = b.finish();
  expect(verifyIrFunction(fn)).toEqual([]);
  const after = deadCode(projectTruth(fn, true));
  expect(verifyIrFunction(after)).toEqual([]);
  return after.blocks[0]!;
}

it("folds a projected short circuit's boxed condition only on its own edge", () => {
  const b = new IrFunctionBuilder(ids.next("project-box"), [i32]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  b.openBlock();
  const flag = b.emitUnary("i32.eqz", truth(b, x), i32);
  const boxed = b.emitIntrinsic("js.boolean.box", [flag]);
  const joined = b.emitIfElseValue(
    flag,
    () => y,
    () => boxed,
    ref,
  );
  b.terminate({ kind: "return", values: [truth(b, joined)] });
  const block = nativeTruth(b);
  expect(block.instrs).toMatchObject([
    { id: "js.value.to_boolean", args: [x] },
    { op: "i32.eqz" },
    {
      kind: "if",
      cond: flag,
      then: [{ id: "js.value.to_boolean", args: [y] }],
      else: [{ kind: "const", value: { kind: "i32", value: 0 } }],
    },
  ]);
  expect(block.terminator).toEqual({ kind: "return", values: [joined] });
});

it("keeps the original box for an escaping use, scopes both arms and normalizes an unknown bit after the join", () => {
  const b = new IrFunctionBuilder(ids.next("escaping-box"), [ref, i32, i32]);
  const flag = b.addParam("flag", irBool());
  b.openBlock();
  const boxed = b.emitIntrinsic("js.boolean.box", [flag]);
  const joined = b.emitIfElseValue(
    flag,
    () => truth(b, boxed),
    () => truth(b, boxed),
    i32,
  );
  const later = truth(b, boxed);
  b.terminate({ kind: "return", values: [boxed, joined, later] });
  const block = nativeTruth(b);
  expect(block.instrs).toMatchObject([
    { id: "js.boolean.box", result: boxed },
    { kind: "if", then: [{ kind: "const", value: { value: 1 } }], else: [{ kind: "const", value: { value: 0 } }] },
    { op: "i32.eqz", rand: flag },
    { op: "i32.eqz", rand: block.instrs[2]!.result, result: later },
  ]);
});

it("reuses the canonical bit from a comparison without emitting a fresh test", () => {
  const b = new IrFunctionBuilder(ids.next("canonical-box"), [i32]);
  const flag = b.addParam("flag", i32);
  b.openBlock();
  const bit = b.emitUnary("i32.eqz", flag, i32);
  const boxed = b.emitIntrinsic("js.boolean.box", [bit]);
  b.terminate({ kind: "return", values: [truth(b, boxed)] });
  const block = nativeTruth(b);
  expect(block.instrs).toMatchObject([{ op: "i32.eqz", result: bit }]);
  expect(block.terminator).toEqual({ kind: "return", values: [bit] });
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
  expect(projectTruth(invalid)).toEqual(invalid);
  expect(verifyIrFunction(invalid).length).toBeGreaterThan(0);

  const missing = fn.valueCount as IrValueId;
  const unknown = {
    ...fn,
    blocks: [{ ...block, instrs: block.instrs.map((i) => (i.kind === "intrinsic" ? { ...i, args: [missing] } : i)) }],
  };
  expect(projectTruth(unknown)).toEqual(unknown);
  expect(verifyIrFunction(unknown).length).toBeGreaterThan(0);
});

it("forwards Boolean boxes under the regular standalone presentation policy", () => {
  const { packet } = sourcePacket({ "./entry.ts": "export function main(x: boolean): boolean { return x; }" });
  const fn = packet.ir.functions[0]!;
  const b = new IrFunctionBuilder(fn, fn.resultTypes, fn.exported);
  const x = b.addParam("x", irBool());
  b.openBlock();
  const box = b.emitIntrinsic("js.boolean.box", [x]);
  b.terminate({ kind: "return", values: [truth(b, box)] });
  const input = { ...packet, ir: { ...packet.ir, functions: [b.finish()] } };
  const allocations = admitTypedIrProgramInput(input);
  const abi = preparedIrDraftAbiLookup(prepareIrProgramAbiEntries(input));
  const policy = preparedPresentationPolicy("wasmgc", "standalone");
  const { ir } = optimizePreparedIrProgramIr(
    { ...input, policy, abi },
    allocations,
    typedOptions.controls,
    createGvnCounters(),
    [policy],
  );
  expect(verifyIrFunction(ir.functions[0]!)).toEqual([]);
  expect(ir.functions[0]!.blocks[0]!.instrs).toMatchObject([{ op: "i32.eqz", rand: x }, { op: "i32.eqz" }]);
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

it("solves direct-call return facts across loop backedges and respects Boolean boundary policy", () => {
  function graph(unknownBackedge: boolean) {
    const source = new IrFunctionBuilder(ids.next("source"), [ref]);
    const flag = source.addParam("flag", i32);
    const unknown = source.addParam("unknown", ref);
    source.openBlock();
    const header = source.reserveBlockId();
    const exit = source.reserveBlockId();
    const entry = source.emitIntrinsic("js.boolean.box", [flag]);
    source.terminate({ kind: "br", branch: { target: header, args: [entry] } });
    source.openReservedBlock(header, [ref]);
    const current = source.blockArg(0);
    const next = source.emitIfElseValue(
      flag,
      () => current,
      () => (unknownBackedge ? unknown : entry),
      ref,
    );
    source.terminate({
      kind: "br_if",
      condition: flag,
      ifTrue: { target: exit, args: [current] },
      ifFalse: { target: header, args: [next] },
    });
    source.openReservedBlock(exit, [ref]);
    source.terminate({ kind: "return", values: [source.blockArg(0)] });
    const leaf = source.finish();

    const middle = new IrFunctionBuilder(ids.next("middle"), [ref]);
    const p = middle.addParam("flag", i32);
    const q = middle.addParam("unknown", ref);
    middle.openBlock();
    middle.terminate({ kind: "return", values: [middle.emitCall(irUnitFuncRef(leaf), [p, q], ref)] });
    const relay = middle.finish();

    const user = new IrFunctionBuilder(ids.next("test"), [i32, i32, i32]);
    const x = user.addParam("flag", i32);
    const y = user.addParam("unknown", ref);
    user.openBlock();
    const actual = user.emitCall(irUnitFuncRef(relay), [x, y], ref);
    const hinted = user.emitCall(irRuntimeFuncRef("dispatcher"), [y], ref, "some.prototype.candidate");
    user.terminate({
      kind: "return",
      values: [user.emitIntrinsic("js.value.is_boolean", [actual]), truth(user, actual), truth(user, hinted)],
    });
    return [user.finish(), relay, leaf];
  }

  for (const [unknown, native] of [
    [false, false],
    [false, true],
    [true, true],
  ] as const) {
    const functions = graph(unknown);
    for (const fn of functions) expect(verifyIrFunction(fn)).toEqual([]);
    const [consumer] = specializePreparedKindTests(functions, native);
    expect(verifyIrFunction(consumer!)).toEqual([]);
    const intrinsics = consumer!.blocks[0]!.instrs.flatMap((i) => (i.kind === "intrinsic" ? [i.id] : []));
    expect(intrinsics).toEqual(
      unknown
        ? ["js.value.is_boolean", "js.value.to_boolean", "js.value.to_boolean"]
        : [native ? "js.boolean.unbox" : "js.value.to_boolean", "js.value.to_boolean"],
    );
  }
});

it("propagates finite Number intervals through slot loop merges, exact calls, and early returns", () => {
  function graph(initial: number, backedge: number, early = backedge) {
    const f64 = irVal({ kind: "f64" });
    const leaf = new IrFunctionBuilder(ids.next("range-leaf"), [ref]);
    const flag = leaf.addParam("flag", i32);
    const slot = leaf.declareSlot("number", { kind: "externref" });
    const once = leaf.declareSlot("once", { kind: "i32" });
    leaf.openBlock();
    const box = (value: number) => leaf.emitIntrinsic("js.number.box", [leaf.emitConst({ kind: "f64", value }, f64)]);
    leaf.emitSlotWrite(slot, box(initial));
    leaf.emitSlotWrite(once, flag);
    let condValue!: IrValueId;
    const cond = leaf.collectBodyInstrs(() => {
      condValue = leaf.emitSlotRead(once);
    });
    const update = leaf.collectBodyInstrs(() => {
      leaf.emitSlotWrite(slot, box(backedge));
      leaf.emitSlotWrite(once, leaf.emitConst({ kind: "i32", value: 0 }, i32));
    });
    leaf.emitForLoop({ cond, condValue, body: [], update });
    const inspected = leaf.emitSlotRead(slot);
    const then = leaf.collectBodyInstrs(() => leaf.emitEarlyReturn(box(early)));
    leaf.emitIfStmt({ cond: flag, then, else: [] });
    leaf.terminate({ kind: "return", values: [inspected] });
    const source = leaf.finish();

    const user = new IrFunctionBuilder(ids.next("range-user"), [i32]);
    const p = user.addParam("flag", i32);
    user.openBlock();
    const checked = truth(user, user.emitCall(irUnitFuncRef(source), [p], ref));
    user.terminate({ kind: "return", values: [checked] });
    const functions = [user.finish(), source];
    for (const fn of functions) expect(verifyIrFunction(fn)).toEqual([]);
    const [rewritten] = specializePreparedKindTests(functions, false);
    expect(verifyIrFunction(rewritten!)).toEqual([]);
    return rewritten!.blocks[0]!.instrs.at(-1)!;
  }

  expect(graph(1, 2)).toMatchObject({ kind: "const", value: { kind: "i32", value: 1 } });
  expect(graph(-0, 0)).toMatchObject({ kind: "const", value: { kind: "i32", value: 0 } });
  expect(graph(0, 2)).toMatchObject({ kind: "intrinsic", id: "js.value.to_boolean" });
  expect(graph(1, 2, 0)).toMatchObject({ kind: "intrinsic", id: "js.value.to_boolean" });
  expect(graph(1, NaN)).toMatchObject({ kind: "intrinsic", id: "js.value.to_boolean" });
});

it("joins Prepared slot definitions across a CFG diamond without assuming an unwritten input", () => {
  function graph(writesBoth: boolean) {
    const b = new IrFunctionBuilder(ids.next("slot-diamond"), [i32]);
    const flag = b.addParam("flag", i32);
    const slot = b.declareSlot("number", { kind: "externref" });
    b.openBlock();
    const left = b.reserveBlockId();
    const right = b.reserveBlockId();
    const merge = b.reserveBlockId();
    b.terminate({
      kind: "br_if",
      condition: flag,
      ifTrue: { target: left, args: [] },
      ifFalse: { target: right, args: [] },
    });
    const write = (value: number) =>
      b.emitSlotWrite(
        slot,
        b.emitIntrinsic("js.number.box", [b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }))]),
      );
    b.openReservedBlock(left, []);
    write(3);
    b.terminate({ kind: "br", branch: { target: merge, args: [] } });
    b.openReservedBlock(right, []);
    if (writesBoth) write(7);
    b.terminate({ kind: "br", branch: { target: merge, args: [] } });
    b.openReservedBlock(merge, []);
    b.terminate({ kind: "return", values: [truth(b, b.emitSlotRead(slot))] });
    const source = b.finish();
    expect(verifyIrFunction(source)).toEqual([]);
    expect(slotSsaOf(source)).toBeUndefined();
    expect(slotSsaOf({ ...source, funcKind: "generator" }, { cfg: true })).toBeUndefined();
    const [rewritten] = specializePreparedKindTests([source], false);
    expect(verifyIrFunction(rewritten!)).toEqual([]);
    return rewritten!.blocks[merge]!.instrs.at(-1)!;
  }

  expect(graph(true)).toMatchObject({ kind: "const", value: { kind: "i32", value: 1 } });
  expect(graph(false)).toMatchObject({ kind: "intrinsic", id: "js.value.to_boolean" });
});

it("widens Prepared slot facts over CFG backedges while excluding disconnected predecessors", () => {
  function graph(unknownBackedge: boolean) {
    const b = new IrFunctionBuilder(ids.next("slot-cfg-loop"), [i32]);
    const flag = b.addParam("flag", i32);
    const unknown = b.addParam("unknown", ref);
    const slot = b.declareSlot("number", { kind: "externref" });
    b.openBlock();
    const header = b.reserveBlockId();
    const update = b.reserveBlockId();
    const exit = b.reserveBlockId();
    const dead = b.reserveBlockId();
    const box = (value: number) =>
      b.emitIntrinsic("js.number.box", [b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }))]);
    b.emitSlotWrite(slot, box(11));
    b.terminate({ kind: "br", branch: { target: header, args: [flag] } });
    b.openReservedBlock(header, [i32]);
    b.terminate({
      kind: "br_if",
      condition: b.blockArg(0),
      ifTrue: { target: update, args: [] },
      ifFalse: { target: exit, args: [] },
    });
    b.openReservedBlock(update, []);
    b.emitSlotWrite(slot, unknownBackedge ? unknown : box(29));
    const done = b.emitConst({ kind: "i32", value: 0 }, i32);
    b.terminate({ kind: "br", branch: { target: header, args: [done] } });
    b.openReservedBlock(exit, []);
    b.terminate({ kind: "return", values: [truth(b, b.emitSlotRead(slot))] });
    b.openReservedBlock(dead, []);
    b.emitSlotWrite(slot, unknown);
    b.terminate({ kind: "br", branch: { target: exit, args: [] } });
    const source = b.finish();
    expect(verifyIrFunction(source)).toEqual([]);
    const [rewritten] = specializePreparedKindTests([source], false);
    expect(verifyIrFunction(rewritten!)).toEqual([]);
    return rewritten!.blocks[exit]!.instrs.at(-1)!;
  }

  expect(graph(false)).toMatchObject({ kind: "const", value: { kind: "i32", value: 1 } });
  expect(graph(true)).toMatchObject({ kind: "intrinsic", id: "js.value.to_boolean" });
});

it("tracks boxed string literals and closure values through exact identity-returning calls", () => {
  const identity = new IrFunctionBuilder(ids.next("identity"), [ref]);
  const param = identity.addParam("param", ref);
  identity.openBlock();
  identity.terminate({ kind: "return", values: [param] });
  const relay = identity.finish();

  const code = new IrFunctionBuilder(ids.next("code"), []);
  code.openBlock();
  code.terminate({ kind: "return", values: [] });
  const target = code.finish();

  const b = new IrFunctionBuilder(ids.next("user"), [i32, i32, i32, i32, i32]);
  const unknown = b.addParam("unknown", ref);
  b.openBlock();
  const through = (value: IrValueId) => b.emitCall(irUnitFuncRef(relay), [value], ref);
  const empty = through(b.emitCoerceToExternref(b.emitStringConst("")));
  const text = through(b.emitCoerceToExternref(b.emitStringConst("😀")));
  const closure = through(
    b.emitCoerceToExternref(b.emitClosureNew(irUnitFuncRef(target), { params: [], returnType: null }, [], [])),
  );
  const opaque = through(unknown);
  const tests = [
    truth(b, empty),
    truth(b, text),
    truth(b, closure),
    b.emitIntrinsic("js.value.is_function", [closure]),
    truth(b, opaque),
  ];
  b.terminate({ kind: "return", values: tests });
  const functions = [b.finish(), relay, target];
  const [rewritten] = specializePreparedKindTests(functions, false);
  expect(rewritten!.blocks[0]!.instrs.slice(-5)).toMatchObject([
    { kind: "const", value: { kind: "i32", value: 0 } },
    { kind: "const", value: { kind: "i32", value: 1 } },
    { kind: "const", value: { kind: "i32", value: 1 } },
    { kind: "const", value: { kind: "i32", value: 1 } },
    { kind: "intrinsic", id: "js.value.to_boolean" },
  ]);
});

it("removes a dynamic Number test across real Prepared source-unit returns", async () => {
  const result = await compileAfterRpc(
    `
    var count = 0; count++;
    function leaf(flag: any): any { if (flag > 0) return 7; return 0; }
    function relay(flag: any): any { return leaf(flag); }
    function nonzero(flag: any): any { if (flag > 0) return 7; return 3; }
    function nonempty(flag: any): any { if (flag > 0) return "a"; return "wide"; }
    export function always(n: number): number {
      var num: any = nonzero(n);
      var text: any = nonempty(n);
      return (num ? 1 : 0) + (text ? 2 : 0);
    }
    function maybe(flag: any): any { return flag > 0 ? leaf(flag) : "mixed"; }
    export function known(n: number): number {
      var value: any = relay(n);
      return (value ? 1 : 0) + (typeof value === "number" ? 2 : 0);
    }
    export function mixed(n: number): number {
      var value: any = maybe(n);
      return typeof value === "number" ? 1 : 0;
    }
  `,
    {
      target: "standalone",
      backend: "wasmgc",
      fileName: "main.ts",
      emitWat: true,
      sourceMap: false,
      optimize: false,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    },
  );
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const functions = result.wat!.split(/^ {2}\(func /m).slice(1);
  const numberTest = functions.findIndex((fn) => fn.startsWith("$__typeof_number "));
  const relay = functions.findIndex((fn) => fn.startsWith("$relay "));
  const known = functions.find((fn) => fn.startsWith("$known "))!;
  const mixed = functions.find((fn) => fn.startsWith("$mixed "))!;
  const always = functions.find((fn) => fn.startsWith("$always "))!;
  const truthTest = functions.findIndex((fn) => fn.startsWith("$__is_truthy "));
  const call = (index: number) => new RegExp(`call ${index}\\s*$`, "m");
  expect(numberTest).toBeGreaterThanOrEqual(0);
  expect(relay).toBeGreaterThanOrEqual(0);
  expect(known).toMatch(call(relay));
  expect(known).not.toMatch(call(numberTest));
  expect(mixed).toMatch(call(numberTest));
  expect(truthTest).toBeGreaterThanOrEqual(0);
  expect(known).toMatch(call(truthTest));
  expect(always).not.toMatch(call(truthTest));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
  (exports.__module_init as (() => void) | undefined)?.();
  expect((exports.known as (n: number) => number)(0)).toBe(2);
  expect((exports.known as (n: number) => number)(1)).toBe(3);
  expect((exports.always as (n: number) => number)(0)).toBe(3);
  expect((exports.always as (n: number) => number)(1)).toBe(3);
  expect((exports.mixed as (n: number) => number)(0)).toBe(0);
  expect((exports.mixed as (n: number) => number)(1)).toBe(1);
}, 60_000);
