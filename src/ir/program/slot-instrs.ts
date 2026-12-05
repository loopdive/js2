// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Accumulate native strings in a carrier slot for Array.prototype.join and the realm console. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** Start the string the carrier slot `output` accumulates as the empty string. */
export function emptyText(b: ChainBuilders, output: number): IrInstr[] {
  const [empty, initial] = [b.fresh(), b.fresh()];
  return [b.text("", empty), carried(empty, initial), writeSlot(output, initial)];
}
/** Append `text` to the string the carrier slot `output` holds. */
export function appendText(b: ChainBuilders, instr: IrInstr, output: number, text: IrValueId): IrInstr[] {
  const [stored, previous, joined, carrier] = Array.from({ length: 4 }, b.fresh);
  return [
    readSlot(output, stored, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [stored], previous),
    b.concat(previous, text, joined),
    carried(joined, carrier),
    writeSlot(output, carrier),
  ];
}
