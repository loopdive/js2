// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { preparedCallPlan } from "../src/ir/analysis/prepared-call-plan.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irClosureMethodReference } from "../src/ir/core/closure-invocation-callables.js";
import { irVal, type IrValueId, type IrFunction } from "../src/ir/core/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("prepared-integer-contexts");
const f64 = irVal({ kind: "f64" }),
  i32 = irVal({ kind: "i32" }),
  ref = irVal({ kind: "externref" });
const lit = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, f64);
function finish(b: IrFunctionBuilder, v: IrValueId) {
  b.terminate({ kind: "return", values: [v] });
  return b.finish();
}
function increment() {
  const b = new IrFunctionBuilder(ids.next("inc"), [f64]);
  const input = b.addParam("x", f64);
  b.openBlock();
  return finish(b, b.emitBinary("f64.add", input, lit(b, 1), f64));
}
function edges(...functions: IrFunction[]) {
  return [...preparedCallPlan(functions).edges.values()].map((e) => e.integerContext);
}
it("keeps actual ranges and extra folds local to each Unit invocation", () => {
  const inc = increment();
  const forward = new IrFunctionBuilder(ids.next("forward"), [f64]);
  const x = forward.addParam("x", f64);
  forward.openBlock();
  const next = forward.emitCall(irUnitFuncRef(inc), [x], f64);
  forward.emitBinary("f64.lt", next, lit(forward, 267), i32);
  const target = finish(forward, next);
  const b = new IrFunctionBuilder(ids.next("caller"), [f64]);
  const input = b.addParam("input", f64);
  b.openBlock();
  const mask = b.emitBinary("js.bitand", input, lit(b, 255), f64);
  const plus = b.emitBinary("f64.add", mask, lit(b, 10), f64);
  const first = b.emitCall(irUnitFuncRef(target), [plus], f64);
  b.emitCall(irUnitFuncRef(target), [input], f64);
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [first], f64));
  const [known, unknown, after, generic] = edges(caller, target, inc);
  expect(known).toEqual({ args: [{ min: 10, max: 265 }], result: { min: 11, max: 266 }, extraFolds: 1 });
  expect(unknown?.result).toBeUndefined();
  expect(after?.result).toEqual({ min: 12, max: 267 });
  expect(generic?.result).toBeUndefined();
});
it.each([-0, NaN, Infinity, -Infinity, 0.5, Number.MAX_SAFE_INTEGER])("refuses unsafe results for %s", (value) => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("caller"), [f64]);
  b.openBlock();
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [lit(b, value)], f64));
  const [edge] = edges(caller, inc);
  expect(edge).toBeDefined();
  expect(edge?.result).toBeUndefined();
  if (value !== Number.MAX_SAFE_INTEGER) expect(edge?.args[0]).toBeUndefined();
});
it("rejects interior negative zero in products across a select", () => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("caller"), [f64]);
  const condition = b.addParam("test", i32);
  b.openBlock();
  const x = b.emitSelect(condition, lit(b, -1), lit(b, 1), f64);
  const product = b.emitBinary("f64.mul", x, lit(b, -2), f64);
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [product], f64));
  expect(edges(caller, inc)[0]?.args).toEqual([undefined]);
});
it.each([true, false])("joins loop-carried block arguments (growing=%s)", (growing) => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("loop"), [f64]);
  const cond = b.addParam("repeat", i32);
  b.openBlock();
  const head = b.reserveBlockId(),
    exit = b.reserveBlockId();
  b.terminate({ kind: "br", branch: { target: head, args: [lit(b, 2)] } });
  b.openReservedBlock(head, [f64]);
  const index = b.blockArg(0);
  const next = growing ? b.emitBinary("f64.add", index, lit(b, 1), f64) : lit(b, 5);
  b.terminate({
    kind: "br_if",
    condition: cond,
    ifTrue: { target: head, args: [next] },
    ifFalse: { target: exit, args: [] },
  });
  b.openReservedBlock(exit);
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [index], f64));
  expect(edges(caller, inc)[0]?.result).toEqual(growing ? undefined : { min: 3, max: 6 });
});
it.each([true, false])("joins loop-carried slot writes (growing=%s)", (growing) => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("loop"), [f64]);
  const slot = b.declareSlot("home", { kind: "f64" });
  const condValue = b.addParam("repeat", i32);
  b.openBlock();
  b.emitSlotWrite(slot, lit(b, 2));
  const body = b.collectBodyInstrs(() =>
    b.emitSlotWrite(slot, growing ? b.emitBinary("f64.add", b.emitSlotRead(slot), lit(b, 1), f64) : lit(b, 5)),
  );
  b.emitWhileLoop({ cond: [], condValue, body });
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [b.emitSlotRead(slot)], f64));
  expect(edges(caller, inc)[0]?.result).toEqual(growing ? undefined : { min: 3, max: 6 });
});
it("distinguishes signed i32 overflow and unsigned Number shift from saturation", () => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("caller"), [f64]);
  const input = b.addParam("input", f64);
  b.openBlock();
  const toF = (id: IrValueId) => b.emitUnary("f64.convert_i32_s", id, f64);
  const call = (value: IrValueId) => b.emitCall(irUnitFuncRef(inc), [value], f64);
  const zero = lit(b, 0);
  call(b.emitBinary("js.shr_u", input, zero, f64));
  call(toF(b.emitBinary("js.shr_u", input, zero, i32)));
  call(toF(b.emitUnary("i32.trunc_sat_f64_s", lit(b, 2 ** 32), i32)));
  const n = (value: number) => b.emitConst({ kind: "i32", value }, i32);
  const caller = finish(b, call(toF(b.emitBinary("i32.add", n(2147483647), n(1), i32))));
  const full = { min: -2147483648, max: 2147483647 };
  expect(edges(caller, inc).map((e) => e?.args[0])).toEqual([{ min: 0, max: 4294967295 }, full, full, full]);
});
it("passes an exact boxed payload into a method hit without trusting the miss", () => {
  const inc = increment(),
    m = new IrFunctionBuilder(ids.next("method"), [ref]);
  const signature = { params: [ref], returnType: ref };
  m.addParam("self", { kind: "closure", signature });
  const arg = m.addParam("value", ref);
  m.openBlock();
  const r = m.emitBinary("f64.add", m.emitIntrinsic("js.number.unbox", [arg]), lit(m, 1), f64);
  const target = finish(m, m.emitIntrinsic("js.number.box", [r]));
  const b = new IrFunctionBuilder(ids.next("caller"), [f64]);
  const recv = b.addParam("receiver", ref);
  b.openBlock();
  const prototypeMethod = "method:1";
  const closure = b.emitClosureNew(irUnitFuncRef(target), signature, [], [], { prototypeMethod });
  const value = b.emitIntrinsic("js.number.box", [lit(b, 42)]);
  const hit = b.emitCall(
    irClosureMethodReference(1),
    [recv, b.emitCoerceToExternref(closure), value],
    ref,
    prototypeMethod,
  );
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [b.emitIntrinsic("js.number.unbox", [hit])], f64));
  const [guard, after] = edges(caller, target, inc);
  expect(guard?.result).toEqual({ min: 43, max: 43 });
  expect(after?.args).toEqual([undefined]);
});

it("normalizes the sign bit when a u32 bit pattern is consumed as signed", () => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("signed"), [f64]);
  b.openBlock();
  const bits = b.emitConst({ kind: "i32", value: 0xffffffff }, { kind: "val", val: { kind: "i32" }, signed: false });
  const call = (value: IrValueId) => b.emitCall(irUnitFuncRef(inc), [value], f64);
  const toF = (id: IrValueId) => b.emitUnary("f64.convert_i32_s", id, f64);
  call(toF(bits));
  const zero = lit(b, 0),
    lhs = lit(b, -1);
  call(b.emitBinary("js.shr_u", lhs, zero, f64));
  const caller = finish(b, call(toF(b.emitBinary("js.shr_u", lhs, zero, i32))));
  expect(edges(caller, inc).map((edge) => edge?.args[0])).toEqual([
    { min: -1, max: -1 },
    { min: 0xffffffff, max: 0xffffffff },
    { min: -1, max: -1 },
  ]);
});
it("forwards the Number payload across both i31 boundaries without truncating to i31", () => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("payload"), [f64]);
  b.openBlock();
  const values = [-(2 ** 30) - 1, -(2 ** 30), 2 ** 30 - 1, 2 ** 30];
  const calls = values.map((value) => {
    const box = b.emitIntrinsic("js.number.box", [lit(b, value)]);
    const payload = b.emitIntrinsic("js.number.unbox", [box]);
    return b.emitCall(irUnitFuncRef(inc), [payload], f64);
  });
  const caller = finish(b, calls[0]!);
  expect(edges(caller, inc).map((edge) => edge?.result)).toEqual(
    values.map((value) => ({ min: value + 1, max: value + 1 })),
  );
});
it("drops precision at context exhaustion without reusing an unrelated result", () => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("many"), [f64]);
  b.openBlock();
  const calls = Array.from({ length: 32 }, (_, i) => b.emitCall(irUnitFuncRef(inc), [lit(b, i)], f64));
  const facts = edges(finish(b, calls[0]!), inc);
  expect(facts.some((edge) => edge === undefined)).toBe(true);
  expect(facts[0]?.result).toEqual({ min: 1, max: 1 });
  facts.forEach((edge, i) => {
    if (edge) expect(edge.result).toEqual({ min: i + 1, max: i + 1 });
  });
});
it("never narrows a CFG join from just one known incoming value", () => {
  const inc = increment(),
    b = new IrFunctionBuilder(ids.next("join"), [f64]);
  const input = b.addParam("unknown", f64),
    cond = b.addParam("cond", i32);
  b.openBlock();
  const dest = b.reserveBlockId();
  b.terminate({
    kind: "br_if",
    condition: cond,
    ifTrue: { target: dest, args: [lit(b, 4)] },
    ifFalse: { target: dest, args: [input] },
  });
  b.openReservedBlock(dest, [f64]);
  const caller = finish(b, b.emitCall(irUnitFuncRef(inc), [b.blockArg(0)], f64));
  expect(edges(caller, inc)[0]?.args).toEqual([undefined]);
});
it.each([0, 1, -1, 2 ** 30])("counts Number tests but never assumes i31 layout for %s", (value) => {
  const test = new IrFunctionBuilder(ids.next("predicates"), [i32]);
  const arg = test.addParam("boxed", ref);
  test.openBlock();
  for (const id of [
    "js.value.is_number",
    "js.value.is_string",
    "js.value.is_boolean",
    "js.value.is_function",
    "js.extern.is_undefined",
  ] as const)
    test.emitIntrinsic(id, [arg]);
  test.emitUnary("ref.is_null", arg, i32);
  test.emitIntrinsic("js.value.try_i31_difference", [arg, arg]);
  const fn = finish(test, test.emitIntrinsic("js.value.to_boolean", [arg]));
  const b = new IrFunctionBuilder(ids.next("caller"), [i32]);
  b.openBlock();
  const box = b.emitIntrinsic("js.number.box", [lit(b, value)]);
  const caller = finish(b, b.emitCall(irUnitFuncRef(fn), [box], i32));
  expect(edges(caller, fn)[0]).toEqual({
    args: [{ min: value, max: value }],
    result: { min: +!!value, max: +!!value },
    extraFolds: 7,
  });
});

function specialize(caller: IrFunction, callees: IrFunction[], profile = false) {
  const functions = [caller, ...callees];
  const options = profile ? { hotCalls: preparedCallPlan(functions, () => 1000) } : { integerPredicates: true };
  const result = inlineSmall({ functions }, undefined, { cfg: true, ...options }).functions[0]!;
  expect(verifyIrFunction(result)).toEqual([]);
  return result.blocks[0]!.instrs;
}

it.each([false, true])("never folds through the miss helper of a shared call (profile=%s)", (profile) => {
  const b = new IrFunctionBuilder(ids.next("dispatch"), [ref]);
  b.addParam("receiver", ref);
  b.addParam("closure", ref);
  b.openBlock();
  const fallback = finish(b, b.emitIntrinsic("js.number.box", [lit(b, 5)]));
  const test = new IrFunctionBuilder(ids.next("check"), [i32]);
  const input = test.addParam("input", ref);
  test.openBlock();
  const predicate = finish(test, test.emitIntrinsic("js.value.is_number", [input]));
  const c = new IrFunctionBuilder(ids.next("caller"), [i32]);
  const recv = c.addParam("receiver", ref),
    fn = c.addParam("method", ref);
  c.openBlock();
  const value = c.emitCall(irUnitFuncRef(fallback), [recv, fn], ref, "method");
  const caller = finish(c, c.emitCall(irUnitFuncRef(predicate), [value], i32));
  const block = caller.blocks[0]!;
  const [first, ...rest] = block.instrs;
  if (first?.kind !== "call") throw new Error("Missing dispatch");
  const shared = { ...caller, blocks: [{ ...block, instrs: [{ ...first, sharedMethodArity: 0 }, ...rest] }] };
  const run = (fn: IrFunction) => specialize(fn, [fallback, predicate], profile).at(-1);
  expect(run(caller)).toMatchObject({ kind: "const", value: { value: true } });
  expect(run(shared)).toMatchObject({ kind: "intrinsic", id: "js.value.is_number" });
});

it.each([false, true])(
  "folds only the bounded copy after an exact call and preserves its argument evaluation (profile=%s)",
  (profile) => {
    const inc = increment(),
      test = new IrFunctionBuilder(ids.next("check"), [i32]);
    const param = test.addParam("x", f64);
    test.openBlock();
    const next = test.emitCall(irUnitFuncRef(inc), [param], f64);
    const target = finish(test, test.emitBinary("f64.lt", next, lit(test, 267), i32));
    const b = new IrFunctionBuilder(ids.next("caller"), [i32]);
    const input = b.addParam("x", f64);
    b.openBlock();
    const mask = b.emitBinary("js.bitand", input, lit(b, 255), f64);
    const plus = b.emitBinary("f64.add", mask, lit(b, 10), f64);
    const known = b.emitCall(irUnitFuncRef(target), [plus], i32);
    const other = b.emitCall(irUnitFuncRef(target), [input], i32);
    const caller = finish(b, b.emitBinary("i32.and", known, other, i32));
    const ops = specialize(caller, [target, inc], profile);
    // Callees come first (#9110), so `inc` is in the copy already.
    expect(ops.some((i) => i.kind === "call")).toBe(false);
    const last = ops.at(-1);
    expect(ops.filter((i) => i.kind === "const" && i.value.kind === "i32").map((i) => i.result)).toEqual([
      last?.kind === "binary" ? last.lhs : -1,
    ]);
    expect(ops.find((i) => i.kind === "const" && i.value.kind === "i32")).toMatchObject({ value: { value: 1 } });
    expect(ops.filter((i) => i.kind === "binary" && i.op === "f64.lt")).toHaveLength(1);
    expect(target.blocks[0]!.instrs.at(-1)).toMatchObject({ kind: "binary", op: "f64.lt" });
  },
);

it.each([5, 12])("folds a diamond only when all predecessors agree (second=%s)", (second) => {
  const test = new IrFunctionBuilder(ids.next("diamond"), [i32]);
  const cond = test.addParam("cond", i32),
    arg = test.addParam("arg", f64);
  test.openBlock();
  const left = test.reserveBlockId(),
    right = test.reserveBlockId(),
    join = test.reserveBlockId();
  test.terminate({
    kind: "br_if",
    condition: cond,
    ifTrue: { target: left, args: [] },
    ifFalse: { target: right, args: [] },
  });
  test.openReservedBlock(left, []);
  test.terminate({ kind: "br", branch: { target: join, args: [arg] } });
  test.openReservedBlock(right, []);
  test.terminate({ kind: "br", branch: { target: join, args: [lit(test, second)] } });
  test.openReservedBlock(join, [f64]);
  const target = finish(test, test.emitBinary("f64.gt", test.blockArg(0), lit(test, 10), i32));
  const b = new IrFunctionBuilder(ids.next("caller"), [i32]);
  const flag = b.addParam("flag", i32);
  b.openBlock();
  const caller = finish(b, b.emitCall(irUnitFuncRef(target), [flag, lit(b, 2)], i32));
  const ops = specialize(caller, [target]);
  expect(ops.some((i) => i.kind === "if")).toBe(true);
  expect(ops.at(-1)).toMatchObject(
    second === 5 ? { kind: "const", value: { kind: "i32", value: 0 } } : { kind: "binary", op: "f64.gt" },
  );
});

it("never substitutes a method hit into the guarded miss result", () => {
  const pred = new IrFunctionBuilder(ids.next("pred"), [i32]);
  const x = pred.addParam("x", ref);
  pred.openBlock();
  const test = finish(pred, pred.emitIntrinsic("js.value.is_number", [x]));
  const m = new IrFunctionBuilder(ids.next("method"), [ref]);
  const signature = { params: [], returnType: ref };
  m.addParam("self", { kind: "closure", signature });
  m.openBlock();
  const method = finish(m, m.emitIntrinsic("js.number.box", [lit(m, 7)]));
  const b = new IrFunctionBuilder(ids.next("caller"), [i32]);
  const receiver = b.addParam("receiver", ref);
  b.openBlock();
  const prototypeMethod = "method:1";
  const closure = b.emitClosureNew(irUnitFuncRef(method), signature, [], [], { prototypeMethod });
  const result = b.emitCall(
    irClosureMethodReference(0),
    [receiver, b.emitCoerceToExternref(closure)],
    ref,
    prototypeMethod,
  );
  const caller = finish(b, b.emitCall(irUnitFuncRef(test), [result], i32));
  const ops = specialize(caller, [test, method], true);
  expect(ops.at(-1)).toMatchObject({ kind: "intrinsic", id: "js.value.is_number" });
  expect(ops.filter((i) => i.kind === "call")).toHaveLength(1);
});

it.each([false, true])(
  "keeps Number proofs through identity calls only for all-numeric joins (profile=%s)",
  (profile) => {
    const id = new IrFunctionBuilder(ids.next("identity"), [ref]);
    const param = id.addParam("x", ref);
    id.openBlock();
    const identity = finish(id, param);
    const pred = new IrFunctionBuilder(ids.next("number"), [i32]);
    const x = pred.addParam("x", ref);
    pred.openBlock();
    const returned = pred.emitCall(irUnitFuncRef(identity), [x], ref);
    const target = finish(pred, pred.emitIntrinsic("js.value.is_number", [returned]));
    const b = new IrFunctionBuilder(ids.next("caller"), [i32]);
    const unknown = b.addParam("unknown", ref),
      cond = b.addParam("test", i32);
    b.openBlock();
    const box = (v: number) => b.emitIntrinsic("js.number.box", [lit(b, v)]);
    const n = box(7);
    const call = (other: IrValueId) => b.emitCall(irUnitFuncRef(target), [b.emitSelect(cond, n, other, ref)], i32);
    const positive = call(box(2 ** 30));
    call(b.emitConst({ kind: "null", ty: ref }, ref));
    call(b.emitIntrinsic("js.value.undefined", []));
    call(unknown);
    const ops = specialize(finish(b, positive), [target, identity], profile);
    expect(ops.filter((i) => i.kind === "intrinsic" && i.id === "js.value.is_number")).toHaveLength(3);
    expect(ops.some((i) => i.kind === "call")).toBe(false);
    expect(ops.filter((i) => i.kind === "const" && i.value.kind === "bool")).toMatchObject([
      { value: { value: true } },
    ]);
  },
);
it("never treats a generic carrier bitwise result as an authenticated Number", () => {
  const pred = new IrFunctionBuilder(ids.next("number"), [i32]);
  const x = pred.addParam("x", ref);
  pred.openBlock();
  const test = finish(pred, pred.emitIntrinsic("js.value.is_number", [x]));
  const b = new IrFunctionBuilder(ids.next("generic"), [i32]);
  const a = b.addParam("a", ref),
    c = b.addParam("b", ref);
  b.openBlock();
  const masked = b.emitBinary("js.bitand", a, c, ref);
  const caller = finish(b, b.emitCall(irUnitFuncRef(test), [masked], i32));
  expect(edges(caller, test)[0]?.args).toEqual([undefined]);
  expect(specialize(caller, [test]).at(-1)).toMatchObject({ kind: "intrinsic", id: "js.value.is_number" });
});
it("does not fold a predicate based on an unresolved recursive result", () => {
  const identity = ids.next("cycle");
  const rec = new IrFunctionBuilder(identity, [i32]);
  const value = rec.addParam("x", i32);
  rec.openBlock();
  const cycle = finish(rec, rec.emitCall(irUnitFuncRef(identity), [value], i32));
  const test = new IrFunctionBuilder(ids.next("isZero"), [i32]);
  const arg = test.addParam("x", i32);
  test.openBlock();
  const pred = finish(test, test.emitUnary("i32.eqz", arg, i32));
  const b = new IrFunctionBuilder(ids.next("caller"), [i32]);
  b.openBlock();
  const call = b.emitCall(irUnitFuncRef(cycle), [b.emitConst({ kind: "i32", value: 0 }, i32)], i32);
  const ops = specialize(finish(b, b.emitCall(irUnitFuncRef(pred), [call], i32)), [pred, cycle]);
  expect(ops.at(-1)).toMatchObject({ kind: "unary", op: "i32.eqz" });
  expect(ops.filter((i) => i.kind === "call")).toHaveLength(1);
});

it.each([false, true])(
  "tracks sparse SSA values and keeps unknown arguments distinct when folding (profile=%s)",
  (profile) => {
    const predicate = new IrFunctionBuilder(ids.next("below"), [i32]);
    const x = predicate.addParam("x", f64);
    predicate.openBlock();
    const below = finish(predicate, predicate.emitBinary("f64.lt", x, lit(predicate, 256), i32));
    const b = new IrFunctionBuilder(ids.next("sparse"), [i32]);
    const input = b.addParam("input", f64);
    b.openBlock();
    // Removed instructions leave holes between the parameter and the next live values.
    for (let i = 0; i < 128; i++) lit(b, i);
    const known = b.emitBinary("js.bitand", input, lit(b, 255), f64);
    const bounded = b.emitCall(irUnitFuncRef(below), [known], i32);
    const arbitrary = b.emitCall(irUnitFuncRef(below), [input], i32);
    const before = finish(b, b.emitBinary("i32.add", bounded, arbitrary, i32));
    const block = before.blocks[0]!;
    const caller = { ...before, blocks: [{ ...block, instrs: block.instrs.slice(128) }] };
    expect(verifyIrFunction(caller)).toEqual([]);
    const ops = specialize(caller, [below], profile);
    expect(ops.filter((op) => op.kind === "const" && op.value.kind === "i32")).toMatchObject([{ value: { value: 1 } }]);
    expect(ops.filter((op) => op.kind === "binary" && op.op === "f64.lt")).toHaveLength(1);
    expect(ops.some((op) => op.kind === "call")).toBe(false);
  },
);
