// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9479: which loops get a copy for their usual turns. A turn that has stored something can no longer be given up. */
import { expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import type { IrNumberBuffer } from "../src/ir/core/number-buffers.js";
import { type IrFunction, type IrValueId, asLabelId, forEachInstrDeep, irVal } from "../src/ir/nodes.js";
import { separateUsualCases } from "../src/ir/passes/usual-copies.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("usual-turns");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });
const NUMBERS: IrNumberBuffer = {
  id: "numbers",
  name: "numbers",
  element: "float64",
  length: 9,
};

const f64 = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, F64);
const i32 = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "i32", value }, I32);
const store = (b: IrFunctionBuilder, value: IrValueId) => b.emitBufferSet(NUMBERS, i32(b, 0), value);

type Place = "in the usual arm" | "behind the last test" | "nowhere";
interface Turn {
  readonly stores: Place;
  /** The element is stored too, so more than its low bits count, and the copy does not test it. */
  readonly keepsElement?: boolean;
  /** The answer of the condition is read behind the loop. */
  readonly readsCondition?: boolean;
}

/** `while (n > 0) { s = (n < 9 ? a[0] : NaN) + c; c = (s >> 2) * 5; n = n - 1; } return c;` with a store. */
function carrying({ stores, keepsElement, readsCondition }: Turn): IrFunction {
  const b = new IrFunctionBuilder(ids.next("f"), [F64]);
  const start = b.addParam("start", F64);
  b.openBlock();
  const [c, n] = [b.declareSlot("c", { kind: "f64" }), b.declareSlot("n", { kind: "f64" })];
  b.emitSlotWrite(c, start);
  b.emitSlotWrite(n, start);
  const storeWhere = (place: Place): void => {
    if (stores === place) store(b, b.emitSlotRead(n));
  };
  let condValue!: IrValueId;
  const cond = b.collectBodyInstrs(() => {
    condValue = b.emitBinary("f64.gt", b.emitSlotRead(n), f64(b, 0), I32);
  });
  const body = b.collectBodyInstrs(() => {
    const element = b.emitIfElseValue(
      b.emitBinary("f64.lt", b.emitSlotRead(n), f64(b, 9), I32),
      () => {
        storeWhere("in the usual arm");
        return b.emitBufferGet(NUMBERS, i32(b, 0));
      },
      () => f64(b, Number.NaN),
      F64,
      "else",
    );
    const sum = b.emitBinary("f64.add", element, b.emitSlotRead(c), F64);
    const shifted = b.emitBinary("js.shr_s", sum, f64(b, 2), F64);
    b.emitSlotWrite(c, b.emitBinary("f64.mul", shifted, f64(b, 5), F64));
    b.emitSlotWrite(n, b.emitBinary("f64.sub", b.emitSlotRead(n), f64(b, 1), F64));
    b.emitLabeledBlock({ label: asLabelId(1), body: [] });
    storeWhere("behind the last test");
    if (keepsElement) store(b, element);
  });
  b.emitWhileLoop({ cond, condValue, body, loopLabel: asLabelId(0) });
  const last = b.emitSlotRead(c);
  const answer = readsCondition ? b.emitUnary("f64.convert_i32_s", condValue, F64) : last;
  b.terminate({ kind: "return", values: [answer] });
  return b.finish();
}

function copied(fn: IrFunction): IrFunction | undefined {
  const after = separateUsualCases(fn);
  expect([...verifyIrFunction(fn), ...verifyIrFunction(after)]).toEqual([]);
  return after === fn ? undefined : after;
}

it.each<[string, boolean, Turn]>([
  ["a turn without a store", true, { stores: "nowhere" }],
  ["a store behind the last test", true, { stores: "behind the last test" }],
  ["a store in front of the test of an element", false, { stores: "in the usual arm" }],
  ["a store in front of an element without a test", true, { stores: "in the usual arm", keepsElement: true }],
])("%s", (_name, isCopied, turn) => {
  expect(copied(carrying(turn)) !== undefined).toBe(isCopied);
});

it("gives the copy labels of its own", () => {
  const labels: number[] = [];
  for (const { instrs } of copied(carrying({ stores: "nowhere" }))!.blocks)
    for (const instr of instrs)
      forEachInstrDeep(instr, (nested) => {
        if (nested.kind === "labeled.block") labels.push(nested.label);
        if (nested.kind === "while.loop" && nested.loopLabel !== undefined) labels.push(nested.loopLabel);
      });
  expect(labels.length).toBeGreaterThan(3);
  expect(new Set(labels).size).toBe(labels.length);
});

it.each<[string, boolean, Turn]>([
  ["goes past the loop where the copy ends", true, { stores: "nowhere" }],
  ["runs the loop where code behind it reads its condition", false, { stores: "nowhere", readsCondition: true }],
])("%s", (_name, isPassed, turn) => {
  const { instrs } = copied(carrying(turn))!.blocks[0]!;
  expect(instrs.some(({ kind }) => kind === "while.loop")).toBe(!isPassed);
});
