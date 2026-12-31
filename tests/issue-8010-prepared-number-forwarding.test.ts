// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { requireProgram, sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";
import { expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irVal, type IrValueId } from "../src/ir/nodes.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { sinkBoxedNumbers } from "../src/ir/passes/sink-boxed-numbers.js";
import { forwardBoxedNumbers } from "../src/ir/passes/forward-boxed-numbers.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("prepared-number-forwarding");
const f64 = irVal({ kind: "f64" });
const i32 = irVal({ kind: "i32" });
const ref = irVal({ kind: "externref" });

function roundTrip(b: IrFunctionBuilder, raw: IrValueId) {
  return b.emitIntrinsic("js.number.unbox", [b.emitIntrinsic("js.number.box", [raw])]);
}

function optimize(b: IrFunctionBuilder) {
  const before = b.finish();
  expect(verifyIrFunction(before)).toEqual([]);
  const forwarded = forwardBoxedNumbers(before);
  expect(verifyIrFunction(forwarded)).toEqual([]);
  const after = deadCode(forwarded);
  expect(verifyIrFunction(after)).toEqual([]);
  return after;
}

it.each([-0, 0.125, Infinity, -Infinity, NaN])("returns the original f64 through chained boxes for %s", (value) => {
  const b = new IrFunctionBuilder(ids.next("chain"), [f64]);
  b.openBlock();
  const raw = b.emitConst({ kind: "f64", value }, f64);
  b.terminate({ kind: "return", values: [roundTrip(b, roundTrip(b, raw))] });

  const block = optimize(b).blocks[0]!;
  expect(block.instrs).toMatchObject([{ kind: "const", result: raw, value: { kind: "f64", value } }]);
  expect(block.terminator).toEqual({ kind: "return", values: [raw] });
});

it("widens the boolean of a box in a loop, and keeps the box that is stored (#8941)", () => {
  const b = new IrFunctionBuilder(ids.next("boolean"), [f64]);
  const flag = b.addParam("flag", irVal({ kind: "i32", boolean: true }));
  const carrier = b.declareSlot("carrier", { kind: "externref" });
  const number = b.declareSlot("number", { kind: "f64" });
  b.openBlock();
  const boxed = b.emitIntrinsic("js.boolean.box", [flag]);
  b.emitSlotWrite(carrier, boxed);
  let unboxed!: IrValueId;
  const body = b.collectBodyInstrs(() => {
    unboxed = b.emitIntrinsic("js.number.unbox", [boxed]);
    b.emitSlotWrite(number, unboxed);
  });
  b.emitWhileLoop({ cond: [], condValue: flag, body });
  b.terminate({ kind: "return", values: [b.emitSlotRead(number)] });

  expect(optimize(b).blocks[0]!.instrs).toMatchObject([
    { id: "js.boolean.box", result: boxed },
    { kind: "slot.write", value: boxed },
    {
      kind: "while.loop",
      body: [
        { kind: "unary", op: "f64.convert_i32_s", rand: flag, result: unboxed },
        { kind: "slot.write", value: unboxed },
      ],
    },
    { kind: "slot.read" },
  ]);
});

it("forwards the correct operand on each branch without replacing the join parameter", () => {
  const b = new IrFunctionBuilder(ids.next("branch"), [f64]);
  const cond = b.addParam("cond", i32);
  const x = b.addParam("x", f64);
  const y = b.addParam("y", f64);
  b.openBlock();
  const target = b.reserveBlockId();
  b.terminate({
    kind: "br_if",
    condition: cond,
    ifTrue: { target, args: [roundTrip(b, x)] },
    ifFalse: { target, args: [roundTrip(b, y)] },
  });
  b.openReservedBlock(target, [f64]);
  const join = b.blockArg(0);
  b.terminate({ kind: "return", values: [join] });

  const { blocks } = optimize(b);
  expect(blocks[0]!.instrs).toEqual([]);
  expect(blocks[0]!.terminator).toMatchObject({ condition: cond, ifTrue: { args: [x] }, ifFalse: { args: [y] } });
  expect(blocks[1]!.terminator).toEqual({ kind: "return", values: [join] });
});

it("rewrites both a nested arm result and an arithmetic use inside the opposite arm", () => {
  const b = new IrFunctionBuilder(ids.next("arms"), [f64]);
  const cond = b.addParam("cond", i32);
  const x = b.addParam("x", f64);
  const y = b.addParam("y", f64);
  b.openBlock();
  const boxed = b.emitIntrinsic("js.number.box", [y]);
  const result = b.emitIfElseValue(
    cond,
    () => roundTrip(b, x),
    () => b.emitBinary("f64.sub", b.emitIntrinsic("js.number.unbox", [boxed]), x, f64),
    f64,
  );
  b.terminate({ kind: "return", values: [result] });

  // One more hygiene round drops boxes whose only use was in a now-dead nested unbox.
  const after = deadCode(optimize(b));
  expect(verifyIrFunction(after)).toEqual([]);
  expect(after.blocks[0]!.instrs).toMatchObject([
    { kind: "if", result, then: [], thenValue: x, else: [{ kind: "binary", op: "f64.sub", lhs: y, rhs: x }] },
  ]);
});

it("keeps a live box, reuses the pre-write snapshot and still unboxes a mutable carrier read", () => {
  const b = new IrFunctionBuilder(ids.next("snapshot"), [f64, f64]);
  const initial = b.addParam("initial", f64);
  const replacement = b.addParam("replacement", ref);
  const number = b.declareSlot("number", { kind: "f64" });
  const carrier = b.declareSlot("carrier", { kind: "externref" });
  b.openBlock();
  b.emitSlotWrite(number, initial);
  const snapshot = b.emitSlotRead(number);
  const boxed = b.emitIntrinsic("js.number.box", [snapshot]);
  b.emitSlotWrite(carrier, boxed);
  b.emitSlotWrite(number, b.emitConst({ kind: "f64", value: 42 }, f64));
  b.emitSlotWrite(carrier, replacement);
  const original = b.emitIntrinsic("js.number.unbox", [boxed]);
  const current = b.emitSlotRead(carrier);
  const dynamic = b.emitIntrinsic("js.number.unbox", [current]);
  b.terminate({ kind: "return", values: [original, dynamic] });

  const block = optimize(b).blocks[0]!;
  expect(block.terminator).toEqual({ kind: "return", values: [snapshot, dynamic] });
  expect(block.instrs.filter((i) => i.kind === "intrinsic")).toMatchObject([
    { id: "js.number.box", args: [snapshot], result: boxed },
    { id: "js.number.unbox", args: [current], result: dynamic },
  ]);
  expect(block.instrs.filter((i) => i.kind === "slot.read")).toMatchObject([
    { slotIndex: number, result: snapshot },
    { slotIndex: carrier, result: current },
  ]);
});

it.each(["while", "for"])("reaches the condition, body and update of a %s loop", (kind) => {
  const b = new IrFunctionBuilder(ids.next(kind), [f64]);
  const x = b.addParam("x", f64);
  const number = b.declareSlot("number", { kind: "f64" });
  b.openBlock();
  const outside = roundTrip(b, x);
  let condValue!: IrValueId;
  const cond = b.collectBodyInstrs(() => {
    condValue = b.emitBinary("f64.lt", roundTrip(b, b.emitSlotRead(number)), outside, i32);
  });
  const body = b.collectBodyInstrs(() => b.emitSlotWrite(number, roundTrip(b, x)));
  if (kind === "for") {
    const update = b.collectBodyInstrs(() => b.emitSlotWrite(number, roundTrip(b, b.emitSlotRead(number))));
    b.emitForLoop({ cond, condValue, body, update });
  } else b.emitWhileLoop({ cond, condValue, body });
  b.terminate({ kind: "return", values: [b.emitSlotRead(number)] });

  const after = deadCode(optimize(b));
  expect(verifyIrFunction(after)).toEqual([]);
  expect(after.blocks[0]!.instrs[0]).toMatchObject({
    kind: kind + ".loop",
    cond: [{ kind: "slot.read" }, { kind: "binary", rhs: x }],
    body: [{ kind: "slot.write", value: x }],
    ...(kind === "for" && { update: [{ kind: "slot.read" }, { kind: "slot.write" }] }),
  });
});

it("leaves a malformed pair visible to the verifier", () => {
  const b = new IrFunctionBuilder(ids.next("invalid"), [f64]);
  const x = b.addParam("x", f64);
  b.openBlock();
  b.terminate({ kind: "return", values: [roundTrip(b, x)] });
  const fn = b.finish();
  const block = fn.blocks[0]!;
  const invalid = {
    ...fn,
    blocks: [{ ...block, instrs: [{ ...block.instrs[0]!, resultType: f64 }, block.instrs[1]!] }],
  };
  expect(forwardBoxedNumbers(invalid)).toBe(invalid);
  expect(verifyIrFunction(invalid).length).toBeGreaterThan(0);
});

it("forwards only when the prepared IR is exclusive to native standalone", () => {
  const { packet } = sourcePacket({ "./entry.ts": "export function main(x: number): number { return x; }" });
  const fn = packet.ir.functions[0]!;
  const b = new IrFunctionBuilder(fn, fn.resultTypes, fn.exported);
  const x = b.addParam("x", f64);
  b.openBlock();
  const result = roundTrip(b, x);
  b.terminate({ kind: "return", values: [result] });
  const input = { ...packet, ir: { ...packet.ir, functions: [b.finish()] } };
  const policy = { ...typedOptions.policy, numberBoundary: { box: "native", unbox: "native" } } as const;
  const host = { backend: "wasmgc", target: "host", numberBoundary: { box: "host", unbox: "host" } } as const;
  const prepare = (runtimePolicies: typeof typedOptions.runtimePolicies) =>
    requireProgram(prepareTypedIrProgram(input, { ...typedOptions, policy, runtimePolicies }));

  const native = prepare([policy]);
  expect(native.ir.functions[0]!.blocks[0]).toMatchObject({ instrs: [], terminator: { kind: "return", values: [x] } });

  const mixed = prepare([policy, host]);
  expect(mixed.ir.functions[0]!.blocks[0]).toMatchObject({
    instrs: [
      { kind: "intrinsic", id: "js.number.box", args: [x] },
      { kind: "intrinsic", id: "js.number.unbox", result },
    ],
    terminator: { kind: "return", values: [result] },
  });
  expect(mixed.runtime.map((projection) => projection.target)).toEqual(["standalone", "host"]);
});

it("keeps a number proof across identity copies without treating every externref as numeric", () => {
  const b = new IrFunctionBuilder(ids.next("copies"), [f64, f64]);
  const x = b.addParam("x", f64);
  const unknown = b.addParam("unknown", ref);
  b.openBlock();
  const box = b.emitIntrinsic("js.number.box", [x]);
  const copy = b.emitCoerceToExternref(b.emitCoerceToExternref(box));
  const exact = b.emitIntrinsic("js.number.unbox", [copy]);
  const other = b.emitIntrinsic("js.number.unbox", [b.emitCoerceToExternref(unknown)]);
  b.terminate({ kind: "return", values: [exact, other] });

  const block = optimize(b).blocks[0]!;
  expect(block.terminator).toEqual({ kind: "return", values: [x, other] });
  expect(block.instrs).toMatchObject([
    { kind: "coerce.to_externref", value: unknown },
    { kind: "intrinsic", id: "js.number.unbox", result: other },
  ]);
});

it("sinks a copied carrier into the only arm that needs the number box", () => {
  const b = new IrFunctionBuilder(ids.next("copiedCarrier"), [ref]);
  const cond = b.addParam("cond", i32);
  const x = b.addParam("x", f64);
  const other = b.addParam("other", ref);
  b.openBlock();
  const boxed = b.emitIntrinsic("js.number.box", [x]);
  const copy = b.emitCoerceToExternref(b.emitCoerceToExternref(boxed));
  const result = b.emitIfElseValue(
    cond,
    () => other,
    () => copy,
    ref,
  );
  b.terminate({ kind: "return", values: [result] });
  const moved = sinkBoxedNumbers(deadCode(optimize(b)));
  expect(verifyIrFunction(moved)).toEqual([]);
  expect(moved.blocks[0]!.instrs).toMatchObject([
    { kind: "if", then: [], thenValue: other, else: [{ id: "js.number.box", args: [x] }], elseValue: boxed },
  ]);
});
