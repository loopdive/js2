// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The instructions a legalized built-in loop is written with: f64 constants, slot reads and writes, a statement `if`,
 * and the append of a text to a string accumulated in a slot (`Array.prototype.join`, (#7709) the console's line).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { CARRIER, F64, carried } from "./dynamic-value-types.js";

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
