// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The instructions a legalized built-in writes over the function's slots: f64 constants, slot reads and writes, a
 * statement `if`, a counted loop over an f64 index slot, and a string accumulated in a carrier slot
 * (`Array.prototype.join`, `String.fromCharCode`, (#7709) the console's line).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";

export const statement = { result: null, resultType: null };
export const number = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result,
  resultType: F64,
});
export const read = (slotIndex: number, result: IrValueId, resultType = F64): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result,
  resultType,
});
export const write = (slotIndex: number, value: IrValueId): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value,
  ...statement,
});
export const when = (cond: IrValueId, then: IrInstr[], otherwise: IrInstr[] = []): IrInstr => ({
  kind: "if.stmt",
  cond,
  then,
  else: otherwise,
  ...statement,
});

/** The f64 constants 0 and 1 a counted loop holds, for its body's tests. */
export interface LoopConstants {
  readonly zero: IrValueId;
  readonly one: IrValueId;
}
/** `body` for each index from 0 below `count`, in order, the index in the f64 slot `slot`. */
export function countedLoop(
  b: ChainBuilders,
  count: IrValueId,
  slot: number,
  body: (index: IrValueId, constants: LoopConstants) => IrInstr[],
): IrInstr[] {
  const [zero, one, checkIndex, inRange, index] = Array.from({ length: 5 }, b.fresh);
  const each = body(index, { zero, one });
  const next = b.fresh();
  return [
    number(0, zero),
    number(1, one),
    write(slot, zero),
    {
      kind: "while.loop",
      cond: [
        read(slot, checkIndex),
        { kind: "binary", op: "f64.lt", lhs: checkIndex, rhs: count, result: inRange, resultType: BOOLEAN },
      ],
      condValue: inRange,
      body: [
        read(slot, index),
        ...each,
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        write(slot, next),
      ],
      ...statement,
    },
  ];
}
/** Start the string the carrier slot `output` accumulates as the empty string. */
export function emptyText(b: ChainBuilders, output: number): IrInstr[] {
  const [empty, initial] = [b.fresh(), b.fresh()];
  return [b.text("", empty), carried(empty, initial), write(output, initial)];
}
/** Append `text` to the string the carrier slot `output` holds. */
export function appendText(b: ChainBuilders, instr: IrInstr, output: number, text: IrValueId): IrInstr[] {
  const [stored, previous, joined, carrier] = Array.from({ length: 4 }, b.fresh);
  return [
    read(output, stored, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [stored], previous),
    b.concat(previous, text, joined),
    carried(joined, carrier),
    write(output, carrier),
  ];
}
