// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where a value of C lies: in a local of the function, or at an address. One that never changes is known by itself. */
import type { MemoryAccess } from "@loopdive/js2-core/ir/core/memory-access.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { Code, CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import type { Node } from "./syntax.js";
import { accessOf, type CType, describe, isScalar, pointerTo, sizeOf } from "./types.js";

export interface AddressedPlace {
  readonly type: CType;
  /** The value lies `offset` bytes behind it. */
  readonly address: IrValueId;
  readonly offset: number;
  /** In a union, whose members of different types lie at one address. */
  readonly shared?: boolean;
}
export type Place =
  | AddressedPlace
  | { readonly type: CType; readonly slot: number }
  | { readonly type: CType; readonly value: IrValueId };

/**
 * C lets a program read a number only with the type that it was written with, but for characters, which may be a part of
 * any number.
 */
const aliasOf = ({ shared }: AddressedPlace, access: MemoryAccess): "any" | "same" =>
  shared || access === "int8" || access === "uint8" ? "any" : "same";

export function addressOf(code: Code, place: Place, at: Node): IrValueId {
  if (!("address" in place)) refuse("a value in a register has no address", at);
  const { address, offset } = place;
  return offset === 0 ? address : code.words("i32.add", address, code.word(offset));
}

export function read(code: Code, place: Place, at: Node): CValue {
  const { type } = place;
  if (type.kind === "function") return { type: pointerTo(type), id: addressOf(code, place, at) };
  if (type.kind === "array") return { type: pointerTo(type.of), id: addressOf(code, place, at) };
  if (type.kind === "struct") return { type, id: addressOf(code, place, at) };
  if (!isScalar(type)) refuse(`${describe(type)} has no value`, at);
  if ("slot" in place) return { type, id: code.builder.emitSlotRead(place.slot) };
  if ("value" in place) return { type, id: place.value };
  const access = accessOf(type);
  return { type, id: code.builder.emitMemoryLoad(access, place.address, place.offset, aliasOf(place, access)) };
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
  else if ("value" in place) refuse("this value never changes", at);
  else {
    const access = accessOf(type);
    code.builder.emitMemoryStore(access, place.address, value.id, place.offset, aliasOf(place, access));
  }
  return value;
}
