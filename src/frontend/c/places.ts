// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where a value of C lies: in a local of the function, or at an address. */
import type { IrValueId } from "../../ir/core/nodes.js";
import type { Code, CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import type { Node } from "./syntax.js";
import { accessOf, type CType, describe, isScalar, pointerTo, sizeOf } from "./types.js";

export type Place =
  | { readonly type: CType; readonly slot: number }
  /** The value lies `offset` bytes behind `address`. */
  | { readonly type: CType; readonly address: IrValueId; readonly offset: number };

export function addressOf(code: Code, place: Place, at: Node): IrValueId {
  if ("slot" in place) refuse("a value in a register has no address", at);
  const { address, offset } = place;
  return offset === 0 ? address : code.words("i32.add", address, code.word(offset));
}

export function read(code: Code, place: Place, at: Node): CValue {
  const { type } = place;
  if (type.kind === "array") return { type: pointerTo(type.of), id: addressOf(code, place, at) };
  if (type.kind === "struct") return { type, id: addressOf(code, place, at) };
  if (!isScalar(type)) refuse(`${describe(type)} has no value`, at);
  if ("slot" in place) return { type, id: code.builder.emitSlotRead(place.slot) };
  return { type, id: code.builder.emitMemoryLoad(accessOf(type), place.address, place.offset) };
}

/** Answers what the place holds then. */
export function write(code: Code, place: Place, given: CValue, at: Node): CValue {
  const { type } = place;
  if (type.kind === "array") refuse(`${describe(type)} cannot be assigned`, at);
  const value = code.converted(given, type, at);
  if (type.kind === "struct") {
    code.builder.emitMemoryBulk("copy", addressOf(code, place, at), value.id, code.word(sizeOf(type)!));
    return value;
  }
  if (!isScalar(type)) refuse(`${describe(type)} cannot be assigned`, at);
  if ("slot" in place) code.builder.emitSlotWrite(place.slot, value.id);
  else code.builder.emitMemoryStore(accessOf(type), place.address, value.id, place.offset);
  return value;
}
