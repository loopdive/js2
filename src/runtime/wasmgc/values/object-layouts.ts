// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeDeclaredType } from "./native-resource-declaration-types.js";

/** Canonical open-object fields, kept in the legacy storage order. */
export function createObjectPropertyEntryDeclaration(): NativeDeclaredType {
  return {
    kind: "struct",
    name: "$PropEntry",
    fields: [
      // Real keys are GC strings or symbols. Private sentinels and mapped argument cells use null.
      { name: "key", type: { kind: "eqref" }, mutable: false },
      { name: "value", type: { kind: "anyref" }, mutable: true },
      { name: "flags", type: { kind: "i32" }, mutable: true },
      { name: "seq", type: { kind: "i32" }, mutable: true },
      { name: "get", type: { kind: "anyref" }, mutable: true },
      { name: "set", type: { kind: "anyref" }, mutable: true },
    ],
  };
}

/** (#7354 O1) A `$PropEntry` field's index, by its name in {@link createObjectPropertyEntryDeclaration}. */
export const PROP_ENTRY_FIELD = Object.freeze({ key: 0, value: 1, flags: 2, seq: 3, get: 4, set: 5 } as const);

export function createObjectPropertyMapDeclaration(entryKey: string): NativeDeclaredType {
  return { kind: "array", name: "$PropMap", element: { kind: "ref_null", typeKey: entryKey }, mutable: true };
}

/** (#7354 A1) An `$Object` field's index, by its name in {@link createOpenObjectDeclaration}. */
export const OBJECT_FIELD = Object.freeze({
  proto: 0,
  props: 1,
  count: 2,
  tombstones: 3,
  flags: 4,
  nextSeq: 5,
} as const);

/** How many fields an ordinary object has without private elements ({@link OpenObjectTypeKeys}). */
export const OBJECT_FIELD_COUNT = Object.keys(OBJECT_FIELD).length;

/** The types an ordinary object's fields refer to. */
export interface OpenObjectTypeKeys {
  readonly object: string;
  readonly propMap: string;
  /** (#8385) Where the program has private elements: the type of an object's list of them, one more field. */
  readonly privateElements?: string;
}

/** Self is symbolic until the physical ledger issues this final, parentless type. */
export function createOpenObjectDeclaration({
  object: objectKey,
  propMap: mapKey,
  privateElements,
}: OpenObjectTypeKeys): NativeDeclaredType {
  return {
    kind: "struct",
    name: "$Object",
    fields: [
      { name: "proto", type: { kind: "ref_null", typeKey: objectKey }, mutable: true },
      { name: "props", type: { kind: "ref", typeKey: mapKey }, mutable: true },
      { name: "count", type: { kind: "i32" }, mutable: true },
      { name: "tombstones", type: { kind: "i32" }, mutable: true },
      { name: "flags", type: { kind: "i32" }, mutable: true },
      { name: "nextSeq", type: { kind: "i32" }, mutable: true },
      ...(privateElements === undefined
        ? []
        : [
            {
              name: "[[PrivateElements]]",
              type: { kind: "ref_null" as const, typeKey: privateElements },
              mutable: true,
            },
          ]),
    ],
  };
}

/** Explicit native-only opt-in for private-slot subtypes; the default layout stays final. */
export function createExtensibleOpenObjectDeclaration(keys: OpenObjectTypeKeys): NativeDeclaredType {
  const ordinary = createOpenObjectDeclaration(keys);
  if (ordinary.kind !== "struct") throw new Error("ordinary object declaration is not a struct");
  return { ...ordinary, parent: { kind: "root" }, final: false };
}

/** Extend the exact canonical object fields with a single native internal slot. */
export function createOpenObjectSubtypeDeclaration(
  name: string,
  keys: OpenObjectTypeKeys,
  slot: Extract<NativeDeclaredType, { readonly kind: "struct" }>["fields"][number],
): NativeDeclaredType {
  const ordinary = createOpenObjectDeclaration(keys);
  if (ordinary.kind !== "struct") throw new Error("ordinary object declaration is not a struct");
  return {
    kind: "struct",
    name,
    parent: { kind: "resource", typeKey: keys.object },
    final: true,
    fields: [...ordinary.fields, slot],
  };
}
