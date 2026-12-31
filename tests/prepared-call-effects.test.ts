// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { preparedParameterEscapes, preparedReturnedArguments } from "../src/ir/analysis/prepared-call-effects.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irDynamic, irVal } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("prepared-call-effects");
const ref = irVal({ kind: "externref" });
const i32 = irVal({ kind: "i32" });
const cell = { kind: "boxed", inner: ref } as const;

it("maps an exact callee's return through reordered arguments", () => {
  const b = new IrFunctionBuilder(ids.next("leaf"), [cell]);
  const receiver = b.addParam("receiver", cell);
  const x = b.addParam("value", ref);
  b.openBlock();
  b.emitRefCellSet(receiver, x);
  b.terminate({ kind: "return", values: [receiver] });
  const leaf = b.finish();
  const c = new IrFunctionBuilder(ids.next("caller"), [cell]);
  const value = c.addParam("value", ref);
  const forwarded = c.addParam("forwarded", cell);
  c.openBlock();
  const result = c.emitCall(irUnitFuncRef(leaf), [forwarded, value], cell);
  c.emitRefCellSet(result, value);
  c.terminate({ kind: "return", values: [result] });
  const caller = c.finish();
  expect(preparedReturnedArguments([caller, leaf]).get(caller)).toBe(1);
  expect(preparedReturnedArguments([caller]).get(caller)).toBeUndefined();
});

it("updates both uses of a forwarded argument when a callee changes", () => {
  const id = ids.next("choose");
  const choose = (first: boolean) => {
    const b = new IrFunctionBuilder(id, [ref]);
    const x = b.addParam("x", ref);
    const y = b.addParam("y", ref);
    b.openBlock();
    b.terminate({ kind: "return", values: [first ? x : y] });
    return b.finish();
  };
  const b = new IrFunctionBuilder(ids.next("forward"), [ref]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  b.openBlock();
  const inner = b.emitCall(irUnitFuncRef(id), [x, y], ref);
  const outer = b.emitCall(irUnitFuncRef(id), [x, inner], ref);
  b.terminate({ kind: "return", values: [outer] });
  const caller = b.finish();
  for (const first of [true, false, true]) {
    expect(preparedReturnedArguments([caller, choose(first)]).get(caller)).toBe(first ? 0 : 1);
  }
});

it.each([true, false])("includes loop backedges and early returns (same argument %s)", (same) => {
  const b = new IrFunctionBuilder(ids.next("loop"), [ref]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const cond = b.addParam("cond", i32);
  b.openBlock();
  const head = b.reserveBlockId();
  const exit = b.reserveBlockId();
  b.terminate({ kind: "br", branch: { target: head, args: [x] } });
  b.openReservedBlock(head, [ref]);
  const carried = b.blockArg(0);
  b.emitIfStmt({ cond, then: b.collectBodyInstrs(() => b.emitEarlyReturn(carried)), else: [] });
  b.terminate({
    kind: "br_if",
    condition: cond,
    ifTrue: { target: exit, args: [] },
    ifFalse: { target: head, args: [same ? carried : y] },
  });
  b.openReservedBlock(exit, []);
  b.terminate({ kind: "return", values: [x] });
  const fn = b.finish();
  expect(preparedParameterEscapes([fn]).get(fn)).toEqual({
    escapes: new Set(),
    returned: new Set(same ? [0] : [0, 1]),
  });
  expect(preparedReturnedArguments([fn]).get(fn)).toBe(same ? 0 : undefined);
});

it("keeps the identity of a saved argument across a getter", () => {
  const b = new IrFunctionBuilder(ids.next("getter"), [irDynamic()]);
  const x = b.addParam("obj", irDynamic());
  const key = b.addParam("key", irDynamic());
  b.openBlock();
  b.emitDynMemberGet(x, key);
  b.terminate({ kind: "return", values: [x] });
  const getter = b.finish();
  expect(preparedParameterEscapes([getter]).get(getter)?.escapes).toEqual(new Set([0, 1]));
  expect(preparedReturnedArguments([getter]).get(getter)).toBe(0);
});

it("does not trust a hinted runtime call, raw control flow or an async body", () => {
  const b = new IrFunctionBuilder(ids.next("hinted"), [ref]);
  const x = b.addParam("x", ref);
  b.openBlock();
  const result = b.emitCall(irRuntimeFuncRef("source"), [x], ref, "some.prototype.source");
  b.terminate({ kind: "return", values: [result] });
  const fn = b.finish();
  const c = new IrFunctionBuilder(ids.next("raw"), [ref]);
  const y = c.addParam("y", ref);
  c.openBlock();
  c.emitRawWasm([], 0);
  c.terminate({ kind: "return", values: [y] });
  const raw = c.finish();
  const asyncBody = {
    ...raw,
    funcKind: "async" as const,
    blocks: raw.blocks.map((block) => ({ ...block, instrs: [] })),
  };
  for (const f of [fn, raw, asyncBody]) {
    expect(preparedParameterEscapes([f]).get(f)?.escapes).toEqual(new Set([0]));
    expect(preparedReturnedArguments([f]).get(f)).toBeUndefined();
  }
});

it("widens a recursive return through swapped parameters", () => {
  const id = ids.next("recursive");
  const b = new IrFunctionBuilder(id, [cell]);
  const x = b.addParam("x", cell);
  const y = b.addParam("y", cell);
  const cond = b.addParam("condition", i32);
  b.openBlock();
  const selected = b.emitIfElseValue(
    cond,
    () => x,
    () => b.emitCall(irUnitFuncRef(id), [y, x, cond], cell),
    cell,
  );
  b.terminate({ kind: "return", values: [selected] });
  const fn = b.finish();
  expect(preparedReturnedArguments([fn]).get(fn)).toBeUndefined();
});

it("propagates stores through a recursive permutation up to a fixed point", () => {
  const id = ids.next("recursive-store");
  const b = new IrFunctionBuilder(id, []);
  const target = b.addParam("target", cell);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const z = b.addParam("z", ref);
  b.openBlock();
  b.emitRefCellSet(target, x);
  b.emitCall(irUnitFuncRef(id), [target, y, z, x], null);
  b.terminate({ kind: "return", values: [] });
  const fn = b.finish();
  expect(preparedParameterEscapes([fn]).get(fn)).toEqual({ escapes: new Set([1, 2, 3]), returned: new Set() });
});

it("follows a direct call's possible return aliases only at sites retaining the result", () => {
  const b = new IrFunctionBuilder(ids.next("choose"), [ref]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const flag = b.addParam("flag", i32);
  b.openBlock();
  const choice = b.emitIfElseValue(
    flag,
    () => x,
    () => y,
    ref,
  );
  b.terminate({ kind: "return", values: [choice] });
  const choose = b.finish();

  const c = new IrFunctionBuilder(ids.next("use"), [ref]);
  const a = c.addParam("a", ref);
  const d = c.addParam("d", ref);
  const ignored = c.addParam("ignored", ref);
  const cond = c.addParam("cond", i32);
  const target = c.addParam("target", cell);
  c.openBlock();
  c.emitCall(irUnitFuncRef(choose), [ignored, ignored, cond], ref);
  const result = c.emitCall(irUnitFuncRef(choose), [a, d, cond], ref);
  c.emitRefCellSet(target, result);
  c.terminate({ kind: "return", values: [result] });
  const caller = c.finish();
  const summaries = preparedParameterEscapes([caller, choose]);
  expect(summaries.get(choose)).toEqual({ escapes: new Set(), returned: new Set([0, 1]) });
  expect(summaries.get(caller)).toEqual({ escapes: new Set([0, 1]), returned: new Set([0, 1]) });
  expect(preparedParameterEscapes([caller, choose, choose]).get(caller)?.escapes).toContain(2);
});

it("accounts for loop-carried local aliases and closure captures", () => {
  const b = new IrFunctionBuilder(ids.next("capture"), []);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  const flag = b.addParam("flag", i32);
  const slot = b.declareSlot("temp", { kind: "externref" });
  b.openBlock();
  b.emitSlotWrite(slot, x);
  const body = b.collectBodyInstrs(() => {
    b.emitClosureNew(irUnitFuncRef(ids.next("inner")), { params: [], returnType: null }, [ref], [b.emitSlotRead(slot)]);
    b.emitSlotWrite(slot, y);
  });
  b.emitWhileLoop({ cond: [], condValue: flag, body });
  b.terminate({ kind: "return", values: [] });
  const fn = b.finish();
  expect(preparedParameterEscapes([fn]).get(fn)).toEqual({ escapes: new Set([0, 1]), returned: new Set() });
});

it("keeps a host-capable probe opaque and allows a native truth test", () => {
  const b = new IrFunctionBuilder(ids.next("probe"), [i32]);
  const x = b.addParam("x", ref);
  const y = b.addParam("y", ref);
  b.openBlock();
  b.emitIntrinsic("js.extern.is_undefined", [x]);
  b.terminate({ kind: "return", values: [b.emitIntrinsic("js.value.to_boolean", [y])] });
  const fn = b.finish();
  expect(preparedParameterEscapes([fn]).get(fn)).toEqual({ escapes: new Set([0]), returned: new Set() });
});
