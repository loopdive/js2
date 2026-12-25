// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The variables of a module with what they hold at the start. */
import { type Layout, UnsupportedLlvmError } from "./layout.js";
import type { Instruction, LlvmType, Operand, Value } from "./syntax.js";
import { knownInteger } from "./values.js";

/** The address that a constant is, or the integer that LLVM would calculate while it links. */
export function linkedConstant(layout: Layout, { operand }: Value, addressOf: (name: string) => number): number {
  if (operand.kind === "global") return addressOf(operand.name);
  if (operand.kind === "integer") return Number(operand.value);
  if (operand.kind === "zero" || operand.kind === "undefined") return 0;
  if (operand.kind !== "constant") throw new UnsupportedLlvmError(`${operand.kind} as an address`);
  const { instruction } = operand;
  const of = (value: Value): number => linkedConstant(layout, value, addressOf);
  if (instruction.kind === "address") return of(instruction.base) + distanceOf(layout, instruction);
  if (instruction.kind === "cast") return of(instruction.value);
  if (instruction.kind === "binary" && instruction.operator === "sub")
    return of(instruction.left) - of(instruction.right);
  throw new UnsupportedLlvmError(`the constant ${instruction.kind}`);
}

/** How far the address of an element is behind the base, whose indexes are all known. */
export function distanceOf(layout: Layout, { of, indexes }: Extract<Instruction, { kind: "address" }>): number {
  const [first, ...others] = indexes.map((index) => {
    const known = knownInteger(index);
    if (known === undefined) throw new UnsupportedLlvmError("an index that is not known");
    return known;
  });
  let distance = first! * layout.sizeOf(of);
  let type = of;
  for (const index of others) {
    const part = layout.part(type, index);
    distance += part.offset;
    type = part.type;
  }
  return distance;
}

export function writeInitial(
  layout: Layout,
  to: DataView,
  { type, operand }: Value,
  addressOf: (name: string) => number,
  offset = 0,
): void {
  if (operand.kind === "zero" || operand.kind === "undefined") return;
  if (operand.kind === "bytes") {
    new Uint8Array(to.buffer, to.byteOffset + offset).set(operand.bytes);
    return;
  }
  if (operand.kind === "aggregate") {
    operand.items.forEach((item, index) =>
      writeInitial(layout, to, item, addressOf, offset + layout.part(type, index).offset),
    );
    return;
  }
  writeNumber(layout, to, type, operand, addressOf, offset);
}

function writeNumber(
  layout: Layout,
  to: DataView,
  type: LlvmType,
  operand: Operand,
  addressOf: (name: string) => number,
  offset: number,
): void {
  if (operand.kind === "floating") {
    if (layout.sizeOf(type) === 4) to.setFloat32(offset, operand.value, true);
    else to.setFloat64(offset, operand.value, true);
    return;
  }
  const value =
    operand.kind === "integer" ? operand.value : BigInt(linkedConstant(layout, { type, operand }, addressOf));
  for (let byte = 0; byte < layout.sizeOf(type); byte++)
    to.setUint8(offset + byte, Number((value >> BigInt(8 * byte)) & 0xffn));
}
