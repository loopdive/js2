// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The instructions a legalized built-in loop is written with: f64 constants, slot reads and writes, a statement `if`,
 * and the append of a text to a string accumulated in a slot (`Array.prototype.join`, (#7709) the console's line).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import { closureCall } from "./dynamic-function-methods.js";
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

/**
 * `body` on each element of the built-in caller's argument `vector` (`count` of them), in order, the index in the f64
 * slot `slot`: `body` gets the element and its index.
 */
export function forEachArgument(
  b: ChainBuilders,
  vector: IrValueId,
  count: IrValueId,
  slot: number,
  body: (argument: IrValueId, index: IrValueId) => IrInstr[],
): IrInstr[] {
  const [zero, one, checkIndex, inRange, index, argument] = Array.from({ length: 6 }, b.fresh);
  const each = body(argument, index);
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
        closureCall(IR_CLOSURE_ARGUMENT, [vector, index], argument),
        ...each,
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        write(slot, next),
      ],
      ...statement,
    },
  ];
}
