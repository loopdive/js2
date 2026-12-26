// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irRuntimeFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { definitionsOf } from "../src/ir/analysis/value-ranges.js";
import { unwrapNumbers } from "../src/ir/passes/unwrap-numbers.js";
import { specializePreparedKindTests } from "../src/ir/program/dynamic-value-chains.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("prepared-path");
const ref = irVal({ kind: "externref" }),
  i32 = irVal({ kind: "i32" });
const bit = (value: number) => ({ kind: "const", value: { kind: "i32", value } });
function rewrite(fn: IrFunction, native = true, callees: IrFunction[] = []) {
  expect(verifyIrFunction(fn)).toEqual([]);
  const [after] = specializePreparedKindTests([fn, ...callees], native);
  expect(verifyIrFunction(after!)).toEqual([]);
  return definitionsOf(after!);
}

it("keeps an effectful identity call and uses only the authenticated result inside the taken arm", () => {
  const identity = new IrFunctionBuilder(ids.next("identity"), [ref]);
  const param = identity.addParam("x", ref);
  identity.openBlock();
  identity.emitCall(irRuntimeFuncRef("observe"), [param], ref);
  identity.terminate({ kind: "return", values: [param] });
  const relay = identity.finish();
  const b = new IrFunctionBuilder(ids.next("aliases"), [i32, i32]);
  const x = b.addParam("input", ref);
  b.openBlock();
  const guard = b.emitIntrinsic("js.value.is_function", [x]);
  const joined = b.emitIfElseValue(
    guard,
    () => {
      const y = b.emitCall(irUnitFuncRef(relay), [b.emitCoerceToExternref(x)], ref);
      b.emitIntrinsic("js.value.is_string", [y]);
      const fresh = b.emitCall(irRuntimeFuncRef("dynamic"), [x], ref, "identity");
      b.emitIntrinsic("js.value.is_function", [fresh]);
      return b.emitIntrinsic("js.value.to_boolean", [y]);
    },
    () => b.emitIntrinsic("js.value.is_function", [x]),
    i32,
  );
  const post = b.emitIntrinsic("js.value.is_function", [x]);
  b.terminate({ kind: "return", values: [joined, post] });
  const defs = rewrite(b.finish(), true, [relay]);
  expect(defs.get(joined)).toMatchObject({
    kind: "if",
    then: [
      { kind: "coerce.to_externref" },
      { kind: "call" },
      bit(0),
      { kind: "call" },
      { kind: "intrinsic", id: "js.value.is_function" },
      bit(1),
    ],
    else: [bit(0)],
  });
  expect(defs.get(post)).toMatchObject({ kind: "intrinsic" });
});

it("tracks negative probes, but never equates a slot reread to the earlier snapshot", () => {
  const b = new IrFunctionBuilder(ids.next("snapshot"), []);
  const x = b.addParam("x", ref),
    y = b.addParam("y", ref);
  const slot = b.declareSlot("v", { kind: "externref" });
  b.openBlock();
  b.emitSlotWrite(slot, x);
  const before = b.emitSlotRead(slot);
  const either = b.emitBinary(
    "i32.or",
    b.emitIntrinsic("js.value.is_number", [before]),
    b.emitIntrinsic("js.value.is_string", [before]),
    i32,
  );
  const neither = b.emitUnary("i32.eqz", either, i32);
  const probe = (x: IrValueId) => b.emitIntrinsic("js.value.is_string", [x]);
  let seen!: IrValueId, changed!: IrValueId, unknown!: IrValueId, equal!: IrValueId;
  b.emitIfStmt({
    cond: neither,
    then: b.collectBodyInstrs(() => {
      b.emitSlotWrite(slot, y);
      seen = probe(before);
      changed = probe(b.emitSlotRead(slot));
      equal = b.emitIntrinsic("js.value.strict_eq", [before, before]);
    }),
    else: b.collectBodyInstrs(() => {
      unknown = probe(before);
    }),
  });
  b.terminate({ kind: "return", values: [] });
  const defs = rewrite(b.finish());
  expect(defs.get(seen)).toMatchObject(bit(0));
  expect(defs.get(equal)).toMatchObject(bit(1));
  for (const id of [changed, unknown]) expect(defs.get(id)).toMatchObject({ kind: "intrinsic" });
});

it("keeps possible NaN equality and preserves the Boolean boundary policy through nested tests", () => {
  const b = new IrFunctionBuilder(ids.next("nested"), [i32]);
  const x = b.addParam("x", ref);
  b.openBlock();
  const joined = b.emitIfElseValue(
    b.emitIntrinsic("js.value.is_boolean", [x]),
    () => b.emitIntrinsic("js.value.to_boolean", [x]),
    () =>
      b.emitIfElseValue(
        b.emitIntrinsic("js.value.to_boolean", [x]),
        () => {
          b.emitIntrinsic("js.value.to_boolean", [x]);
          return b.emitIntrinsic("js.value.strict_eq", [x, x]);
        },
        () => {
          b.emitIntrinsic("js.value.to_boolean", [x]);
          return b.emitIntrinsic("js.value.strict_eq", [x, x]);
        },
        i32,
      ),
    i32,
  );
  b.terminate({ kind: "return", values: [joined] });
  const fn = b.finish();
  for (const native of [true, false]) {
    expect(rewrite(fn, native).get(joined)).toMatchObject({
      kind: "if",
      then: native
        ? [{ id: "js.boolean.unbox" }, { op: "i32.eqz" }, { op: "i32.eqz" }]
        : [{ id: "js.value.to_boolean" }],
      else: [
        { id: "js.value.to_boolean" },
        { kind: "if", then: [bit(1), bit(1)], else: [bit(0), { id: "js.value.strict_eq" }] },
      ],
    });
  }
});

it("keeps null distinct from the undefined sentinel", () => {
  const b = new IrFunctionBuilder(ids.next("sentinel"), [i32]);
  const x = b.addParam("x", ref);
  b.openBlock();
  const undef = b.emitIntrinsic("js.value.undefined", []);
  const joined = b.emitIfElseValue(
    b.emitUnary("ref.is_null", x, i32),
    () => {
      b.emitIntrinsic("js.value.to_boolean", [x]);
      return b.emitIntrinsic("js.value.strict_eq", [x, undef]);
    },
    () => b.emitUnary("ref.is_null", x, i32),
    i32,
  );
  b.terminate({ kind: "return", values: [joined] });
  expect(rewrite(b.finish()).get(joined)).toMatchObject({ kind: "if", then: [bit(0), bit(0)], else: [bit(0)] });
});

it("carries an exact strict-equality outcome across CFG edges and effectful identity calls", () => {
  const identity = new IrFunctionBuilder(ids.next("cfg-identity"), [ref]);
  const original = identity.addParam("x", ref);
  identity.openBlock();
  identity.emitCall(irRuntimeFuncRef("effect"), [original], ref);
  identity.terminate({ kind: "return", values: [original] });
  const relay = identity.finish();
  const b = new IrFunctionBuilder(ids.next("cfg-equal"), [i32, i32]);
  const x = b.addParam("x", ref),
    y = b.addParam("y", ref);
  b.openBlock();
  const yes = b.reserveBlockId(),
    no = b.reserveBlockId();
  const eq = (a: IrValueId, b2: IrValueId) => b.emitIntrinsic("js.value.strict_eq", [a, b2]);
  b.terminate({
    kind: "br_if",
    condition: eq(x, y),
    ifTrue: { target: yes, args: [x, y] },
    ifFalse: { target: no, args: [x, y] },
  });
  const results: IrValueId[][] = [];
  for (const id of [yes, no]) {
    b.openReservedBlock(id, [ref, ref]);
    const left = b.blockArg(0),
      right = b.blockArg(1);
    const alias = b.emitCall(irUnitFuncRef(relay), [left], ref);
    const fresh = b.emitCall(irRuntimeFuncRef("readAgain"), [right], ref);
    const values = [eq(right, alias), eq(right, fresh)];
    results.push(values);
    b.terminate({ kind: "return", values });
  }
  const defs = rewrite(b.finish(), false, [relay]);
  expect(defs.get(results[0]![0]!)).toMatchObject(bit(1));
  expect(defs.get(results[1]![0]!)).toMatchObject(bit(0));
  for (const [_, fresh] of results)
    expect(defs.get(fresh!)).toMatchObject({ kind: "intrinsic", id: "js.value.strict_eq" });
});

it("meets constrained block arguments at diamonds and discards a missing incoming fact", () => {
  const fixture = (checkRight: boolean) => {
    const b = new IrFunctionBuilder(ids.next("cfg-diamond"), [i32, i32]);
    const selector = b.addParam("flag", i32),
      x = b.addParam("x", ref),
      y = b.addParam("y", ref);
    b.openBlock();
    const left = b.reserveBlockId(),
      right = b.reserveBlockId(),
      fail = b.reserveBlockId(),
      merge = b.reserveBlockId();
    b.terminate({
      kind: "br_if",
      condition: selector,
      ifTrue: { target: left, args: [] },
      ifFalse: { target: right, args: [] },
    });
    const probe = (value: IrValueId) => b.emitIntrinsic("js.value.is_boolean", [value]);
    for (const [id, value] of [
      [left, x],
      [right, y],
    ] as const) {
      b.openReservedBlock(id, []);
      if (id === left || checkRight)
        b.terminate({
          kind: "br_if",
          condition: probe(value),
          ifTrue: { target: merge, args: [value] },
          ifFalse: { target: fail, args: [] },
        });
      else b.terminate({ kind: "br", branch: { target: merge, args: [value] } });
    }
    b.openReservedBlock(fail, []);
    b.terminate({ kind: "unreachable" });
    b.openReservedBlock(merge, [ref]);
    const values = [probe(b.blockArg(0)), b.emitIntrinsic("js.value.to_boolean", [b.blockArg(0)])];
    b.terminate({ kind: "return", values });
    const defs = rewrite(b.finish(), false);
    return values.map((value) => defs.get(value));
  };
  expect(fixture(true)).toMatchObject([bit(1), { kind: "intrinsic", id: "js.value.to_boolean" }]);
  expect(fixture(false)).toMatchObject([
    { kind: "intrinsic", id: "js.value.is_boolean" },
    { kind: "intrinsic", id: "js.value.to_boolean" },
  ]);
});

it("carries literal and NaN constraints only on their checked path", () => {
  const b = new IrFunctionBuilder(ids.next("cfg-literal"), [i32, i32]);
  const x = b.addParam("x", ref);
  b.openBlock();
  const empty = b.reserveBlockId(),
    nonempty = b.reserveBlockId(),
    nan = b.reserveBlockId(),
    other = b.reserveBlockId();
  const text = (value: string) => b.emitCoerceToExternref(b.emitStringConst(value));
  const eq = (a: IrValueId, b2: IrValueId) => b.emitIntrinsic("js.value.strict_eq", [a, b2]);
  const undef = b.emitIntrinsic("js.value.undefined", []);
  b.terminate({
    kind: "br_if",
    condition: eq(x, text("")),
    ifTrue: { target: empty, args: [] },
    ifFalse: { target: nonempty, args: [] },
  });
  b.openReservedBlock(empty, []);
  const emptyValues = [b.emitIntrinsic("js.value.to_boolean", [x]), eq(x, text(""))];
  b.terminate({ kind: "return", values: emptyValues });
  b.openReservedBlock(nonempty, []);
  b.terminate({
    kind: "br_if",
    condition: eq(x, x),
    ifTrue: { target: other, args: [] },
    ifFalse: { target: nan, args: [] },
  });
  b.openReservedBlock(nan, []);
  const nanValues = [eq(x, x), b.emitIntrinsic("js.value.is_number", [x])];
  b.terminate({ kind: "return", values: nanValues });
  b.openReservedBlock(other, []);
  const knownNotNan = eq(x, x),
    possiblyUndefined = eq(x, undef);
  b.terminate({ kind: "return", values: [knownNotNan, possiblyUndefined] });
  const defs = rewrite(b.finish(), false);
  expect(emptyValues.map((id) => defs.get(id))).toMatchObject([bit(0), bit(1)]);
  expect(nanValues.map((id) => defs.get(id))).toMatchObject([bit(0), bit(1)]);
  expect(defs.get(knownNotNan)).toMatchObject(bit(1));
  expect(defs.get(possiblyUndefined)).toMatchObject({ kind: "intrinsic" });
});

it("does not reuse initial slot or block-argument evidence across a loop backedge", () => {
  const b = new IrFunctionBuilder(ids.next("cfg-loop"), [i32, i32]);
  const x = b.addParam("x", ref),
    unknown = b.addParam("unknown", ref),
    more = b.addParam("more", i32);
  const slot = b.declareSlot("saved", { kind: "externref" });
  b.openBlock();
  const initial = b.reserveBlockId(),
    header = b.reserveBlockId(),
    back = b.reserveBlockId(),
    fail = b.reserveBlockId();
  const str = (v: IrValueId) => b.emitIntrinsic("js.value.is_string", [v]);
  b.emitSlotWrite(slot, x);
  const saved = b.emitSlotRead(slot);
  b.terminate({
    kind: "br_if",
    condition: str(saved),
    ifTrue: { target: initial, args: [] },
    ifFalse: { target: fail, args: [] },
  });
  b.openReservedBlock(initial, []);
  const known = str(saved);
  b.terminate({ kind: "br", branch: { target: header, args: [saved] } });
  b.openReservedBlock(header, [ref]);
  const current = [str(b.emitSlotRead(slot)), str(b.blockArg(0))];
  b.terminate({
    kind: "br_if",
    condition: more,
    ifTrue: { target: back, args: [] },
    ifFalse: { target: fail, args: [] },
  });
  b.openReservedBlock(back, []);
  b.emitSlotWrite(slot, unknown);
  b.terminate({ kind: "br", branch: { target: header, args: [unknown] } });
  b.openReservedBlock(fail, []);
  b.terminate({ kind: "unreachable" });
  const defs = rewrite(b.finish(), false);
  expect(defs.get(known)).toMatchObject(bit(1));
  for (const id of current) expect(defs.get(id)).toMatchObject({ kind: "intrinsic", id: "js.value.is_string" });
});

it("uses strict null and undefined guards without conflating them", () => {
  const b = new IrFunctionBuilder(ids.next("cfg-nullish"), [i32, i32]);
  const x = b.addParam("x", ref);
  b.openBlock();
  const missing = b.reserveBlockId(),
    live = b.reserveBlockId();
  const undef = b.emitIntrinsic("js.value.undefined", []);
  const nil = b.emitConst({ kind: "null", ty: ref }, ref);
  const eq = (a: IrValueId, b2: IrValueId) => b.emitIntrinsic("js.value.strict_eq", [a, b2]);
  b.terminate({
    kind: "br_if",
    condition: eq(x, undef),
    ifTrue: { target: missing, args: [] },
    ifFalse: { target: live, args: [] },
  });
  b.openReservedBlock(missing, []);
  const absentValues = [eq(x, nil), b.emitIntrinsic("js.value.to_boolean", [x])];
  b.terminate({ kind: "return", values: absentValues });
  b.openReservedBlock(live, []);
  const liveValues = [eq(x, undef), b.emitUnary("ref.is_null", x, i32)];
  b.terminate({ kind: "return", values: liveValues });
  const defs = rewrite(b.finish(), false);
  expect(absentValues.map((id) => defs.get(id))).toMatchObject([bit(0), bit(0)]);
  expect(liveValues.map((id) => defs.get(id))).toMatchObject([bit(0), { kind: "unary", op: "ref.is_null" }]);
});

it("folds a boolean and unwraps only numeric joins and slots from the same facts", () => {
  for (const mixed of [false, true]) {
    const b = new IrFunctionBuilder(ids.next("number-join"), [ref, i32]);
    const flag = b.addParam("flag", i32);
    const unknown = b.addParam("unknown", ref);
    const slot = b.declareSlot("joined", { kind: "externref" });
    b.openBlock();
    const boxed = b.emitIntrinsic("js.boolean.box", [flag]);
    const test = b.emitIntrinsic("js.value.to_boolean", [boxed]);
    const number = (value: number) =>
      b.emitIntrinsic("js.number.box", [b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }))]);
    const join = b.emitIfElseValue(
      test,
      () => number(-0),
      () => (mixed ? unknown : number(2)),
      ref,
    );
    b.emitSlotWrite(slot, join);
    const read = b.emitSlotRead(slot);
    const probe = b.emitIntrinsic("js.value.is_number", [read]);
    b.terminate({ kind: "return", values: [read, probe] });
    const fn = b.finish();
    expect(verifyIrFunction(fn)).toEqual([]);
    const [after] = specializePreparedKindTests([fn], true, unwrapNumbers);
    expect(verifyIrFunction(after!)).toEqual([]);
    const defs = definitionsOf(after!);
    expect(defs.get(test)).toMatchObject({ kind: "unary", op: "i32.eqz" });
    expect(defs.get(join)?.kind).toBe(mixed ? "if" : "intrinsic");
    expect(after!.slots![slot]!.type.kind).toBe(mixed ? "externref" : "f64");
    expect(defs.get(probe)).toMatchObject(mixed ? { id: "js.value.is_number" } : bit(1));
  }
});

it("retains a number proof at a slot write when folding erases the selecting probe", () => {
  for (const same of [true, false]) {
    const b = new IrFunctionBuilder(ids.next("folded-slot"), [ref]);
    const x = b.addParam("x", ref);
    const y = b.addParam("y", ref);
    const slot = b.declareSlot("result", { kind: "externref" });
    b.openBlock();
    const initial = b.emitIntrinsic("js.number.box", [b.emitConst({ kind: "f64", value: 0 }, irVal({ kind: "f64" }))]);
    b.emitSlotWrite(slot, initial);
    const test = () => b.emitIntrinsic("js.value.is_number", [x]);
    let inner!: IrValueId;
    b.emitIfStmt({
      cond: test(),
      then: b.collectBodyInstrs(() => {
        inner = test();
        b.emitSlotWrite(
          slot,
          b.emitIfElseValue(
            inner,
            () => (same ? x : y),
            () => initial,
            ref,
          ),
        );
      }),
      else: [],
    });
    b.terminate({ kind: "return", values: [b.emitSlotRead(slot)] });
    const fn = b.finish();
    expect(verifyIrFunction(fn)).toEqual([]);
    const [after] = specializePreparedKindTests([fn], true, unwrapNumbers);
    expect(verifyIrFunction(after!)).toEqual([]);
    expect(definitionsOf(after!).get(inner)).toMatchObject(bit(1));
    expect(after!.slots![slot]!.type.kind).toBe(same ? "f64" : "externref");
  }
});
