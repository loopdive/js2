// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The type rules of the elements of vectors and number buffers. */
import type {
  IrInstrBufferGet,
  IrInstrBufferSet,
  IrInstrBufferValue,
  IrInstrVecGet,
  IrInstrVecSet,
  IrValueId,
} from "../core/nodes.js";
import { BUFFER_LAYOUTS, isUnpackedElement, typedArrayType } from "../core/number-buffers.js";
import { asVal, irTypeEquals, type IrType, irVal } from "../core/types.js";

/** A type in a message. */
export const describeKind = (type: IrType): string => asVal(type)?.kind ?? type.kind;

/**
 * The index is an i32, and the element read or stored has the type the array has them in. The value of a buffer is a
 * vector of its elements.
 */
export function elementAccessMismatches(
  instr: IrInstrVecGet | IrInstrVecSet | IrInstrBufferGet | IrInstrBufferSet | IrInstrBufferValue,
  typeOf: ReadonlyMap<IrValueId, IrType>,
): string[] {
  if (instr.kind === "buffer.value") {
    const isVector = instr.resultType && irTypeEquals(instr.resultType, typedArrayType(instr.buffer));
    return isVector ? [] : [`buffer.value of ${instr.buffer.name} is no vector of ${instr.buffer.element} elements`];
  }
  const mismatches: string[] = [];
  const index = typeOf.get(instr.index);
  const indexKind = index && asVal(index)?.kind;
  if (indexKind && indexKind !== "i32") mismatches.push(`${instr.kind} index must be i32, got ${indexKind}`);
  const arrayType = "vec" in instr ? typeOf.get(instr.vec) : undefined;
  const elementType =
    "buffer" in instr
      ? irVal({ kind: BUFFER_LAYOUTS[instr.buffer.element].value })
      : arrayType?.kind === "vec"
        ? arrayType.elementType
        : undefined;
  const [role, accessed] =
    "newValue" in instr ? ["value", typeOf.get(instr.newValue)] : ["result", instr.resultType ?? undefined];
  if (elementType && accessed && !irTypeEquals(accessed, elementType) && !isUnpackedElement(accessed, elementType))
    mismatches.push(
      `${instr.kind} ${role} type ${describeKind(accessed)} does not match element type ${describeKind(elementType)}`,
    );
  return mismatches;
}
