// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8537) Loops over the places of a vector: i32 indices that need no check, since the loop itself bounds them. */
import type { IrFunctionBuilder } from "../builder.js";
import { irBool } from "../numeric/boolean-brand.js";
import { IN_BOUNDS, type IrLabelId, irVal, type IrType, type IrValueId } from "../nodes.js";

export const I32: IrType = irVal({ kind: "i32" });

export function i32(b: IrFunctionBuilder, value: number): IrValueId {
  return b.emitConst({ kind: "i32", value }, I32);
}

export function when(b: IrFunctionBuilder, cond: IrValueId, then: () => void, otherwise?: () => void): void {
  b.emitIfStmt({ cond, then: b.collectBodyInstrs(then), else: otherwise ? b.collectBodyInstrs(otherwise) : [] });
}

export function whileLoop(b: IrFunctionBuilder, cond: () => IrValueId, body: () => void, loopLabel?: IrLabelId): void {
  let condValue!: IrValueId;
  const condition = b.collectBodyInstrs(() => {
    condValue = cond();
  });
  b.emitWhileLoop({ cond: condition, condValue, body: b.collectBodyInstrs(body), loopLabel });
}

/** Runs `body` at each place in `[start, end)`. The loop's label and the slot of the place are for a body that leaves it. */
export function placeLoop(
  b: IrFunctionBuilder,
  start: IrValueId,
  end: IrValueId,
  body: (place: IrValueId, loop: IrLabelId) => void,
): number {
  const slot = declarePlace(b, "__place", start);
  const loopLabel = b.freshLoopLabel();
  let condValue!: IrValueId;
  const cond = b.collectBodyInstrs(() => {
    condValue = isBefore(b, slot, end);
  });
  b.emitForLoop({
    cond,
    condValue,
    body: b.collectBodyInstrs(() => body(b.emitSlotRead(slot), loopLabel)),
    update: b.collectBodyInstrs(() => advance(b, slot)),
    loopLabel,
  });
  return slot;
}

/**
 * (#9562) The parts of a loop over the numbers of `vector`. It asks for the length before each step, as the iterator of
 * an array does.
 */
export function numbersInTurn(b: IrFunctionBuilder, vector: IrValueId) {
  const place = declarePlace(b, "__forof_i", i32(b, 0));
  return {
    cond: () => isBefore(b, place, b.emitVecLenI32(vector)),
    element: () => b.emitVecGet(vector, b.emitSlotRead(place), irVal({ kind: "f64" }), IN_BOUNDS),
    update: () => advance(b, place),
  };
}

/** What a loop reads of an array: its length, and the element under an index below that. */
export interface ElementsByIndex {
  length(): IrValueId;
  at(index: IrValueId): IrValueId;
}

/** The parts of a loop over such elements, whose number may be any length of an array. */
export function elementsInTurn(b: IrFunctionBuilder, { length, at }: ElementsByIndex, start?: IrValueId) {
  const F64 = irVal({ kind: "f64" });
  const number = (value: number) => b.emitConst({ kind: "f64", value }, F64);
  const index = b.declareSlot("__forof_i", { kind: "f64" });
  b.emitSlotWrite(index, start ?? number(0));
  return {
    cond: () => b.emitBinary("f64.lt", b.emitSlotRead(index), length(), irBool()),
    element: () => at(b.emitSlotRead(index)),
    update: () => b.emitSlotWrite(index, b.emitBinary("f64.add", b.emitSlotRead(index), number(1), F64)),
  };
}

/** Runs `body` for each index from `start` on below `length`, or until it leaves the loop. */
export function indexLoop(
  b: IrFunctionBuilder,
  length: IrValueId,
  body: (index: IrValueId, leave: () => void) => void,
  start?: IrValueId,
): void {
  const { cond, element, update } = elementsInTurn(b, { length: () => length, at: (index) => index }, start);
  const loop = b.freshLoopLabel();
  const step = () => {
    body(element(), () => b.emitBrLabel(loop, "break"));
    update();
  };
  whileLoop(b, cond, step, loop);
}

/** An i32 slot that holds `start`. */
export function declarePlace(b: IrFunctionBuilder, name: string, start: IrValueId): number {
  const slot = b.declareSlot(name, { kind: "i32" });
  b.emitSlotWrite(slot, start);
  return slot;
}

export const isBefore = (b: IrFunctionBuilder, place: number, end: IrValueId): IrValueId =>
  b.emitBinary("i32.lt_s", b.emitSlotRead(place), end, I32);

export const advance = (b: IrFunctionBuilder, place: number): void =>
  b.emitSlotWrite(place, b.emitBinary("i32.add", b.emitSlotRead(place), i32(b, 1), I32));
