// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) The record and array types of a module, as the reader and the writer of its objects see them: every type is a
// list of slots with one type each.

import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT } from "../../../wasm/model/neutral-instructions.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

export interface Slot {
  readonly weakCollectionList?: number;
  readonly type: ValType;
  readonly mutable: boolean;
}
export interface ObjectType {
  readonly kind: "struct" | "array";
  /** An array has one slot here for all its elements. */
  readonly slots: readonly Slot[];
  /** Whether its references begin as null again, whatever the start put there. */
  readonly isCache: boolean;
  /** How many types it extends. */
  readonly depth: number;
}
export type ObjectTypes = ReadonlyMap<number, ObjectType>;

export function objectTypes(types: readonly TypeDef[]): ObjectTypes {
  const flat = indexPhysicalTypes(types).entries.map(({ definition }) => definition);
  const depth = (index: number): number => {
    const type = flat[index]!;
    const parent = type.kind === "sub" ? type.superType : type.kind === "struct" ? type.superTypeIdx : undefined;
    return parent === undefined || parent === null || parent < 0 ? 0 : 1 + depth(parent);
  };
  const found = new Map<number, ObjectType>();
  flat.forEach((definition, index) => {
    const type = definition.kind === "sub" ? definition.type : definition;
    if (type.kind !== "struct" && type.kind !== "array") return;
    const slots = type.kind === "struct" ? type.fields : [{ type: type.element, mutable: type.mutable }];
    found.set(index, { kind: type.kind, slots, isCache: type.role === "cache", depth: depth(index) });
  });
  return found;
}

export const slotAt = ({ kind, slots }: ObjectType, position: number): Slot => slots[kind === "array" ? 0 : position]!;

const NUMBER_BYTES: Partial<Record<ValType["kind"], number>> = { i8: 1, i16: 2, i32: 4, i64: 8, f64: 8 };
/** What a number takes in an array, or nothing for a reference. */
export const numberBytes = ({ kind }: ValType): number | undefined => NUMBER_BYTES[kind];

/** The null of a reference type, or nothing for a number. */
export function nullOf(type: ValType): Instr | undefined {
  switch (type.kind) {
    case "ref":
    case "ref_null":
      return { op: "ref.null", typeIdx: type.typeIdx };
    case "externref":
    case "ref_extern":
      return { op: "ref.null.extern" };
    case "funcref":
      return { op: "ref.null.func" };
    case "eqref":
      return { op: "ref.null.eq" };
    case "anyref":
      return { op: "ref.null", typeIdx: ANY_OBJECT };
    default:
      return undefined;
  }
}

/** Whether a slot can start as null and get its value later. */
export const canWait = ({ type, mutable }: Slot): boolean =>
  mutable && nullOf(type) !== undefined && type.kind !== "ref" && type.kind !== "ref_extern";
/** What is outside the hierarchy of the module's objects. */
export const isExternal = ({ kind }: ValType): boolean => kind === "externref" || kind === "ref_extern";
/** `code` for a reference to an object, for a slot of `type`. */
export const converted = (code: readonly Instr[], type: ValType): Instr[] =>
  isExternal(type) ? [...code, { op: "extern.convert_any" }] : [...code];
