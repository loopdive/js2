// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IDENTITY_HASH } from "../../../wasm/model/record-roles.js";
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

/**
 * The names of the fields an ordinary object has only in a program that needs them, after those of {@link OBJECT_FIELD}
 * and in this order. Each holds a reference and is null in a new object, so one rule makes the initial values of every
 * layout. That is why the identity's number is an i31 and not an i32: it has one bit less, and two objects that share a
 * number cost a comparison.
 */
export const OPTIONAL_OBJECT_FIELD = Object.freeze({
  privateElements: "[[PrivateElements]]",
  identityHash: IDENTITY_HASH,
} as const);
export type OptionalObjectField = keyof typeof OPTIONAL_OBJECT_FIELD;

/** How many fields an ordinary object has without the optional ones. */
export const OBJECT_FIELD_COUNT = Object.keys(OBJECT_FIELD).length;

/** The types an ordinary object's fields refer to, and which optional fields it has. */
export interface OpenObjectTypeKeys {
  readonly object: string;
  readonly propMap: string;
  /** (#8385) Where the program has private elements: the type of an object's list of them, one more field. */
  readonly privateElements?: string;
  /** (#8482) Where the program has keyed collections: the number that stands for the object's identity, an i31. */
  readonly identityHash?: true;
}

/** Self is symbolic until the physical ledger issues this final, parentless type. */
export function createOpenObjectDeclaration({
  object: objectKey,
  propMap: mapKey,
  privateElements,
  identityHash,
}: OpenObjectTypeKeys): NativeDeclaredType {
  return {
    kind: "struct",
    name: "$Object",
    role: "js-object",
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
              name: OPTIONAL_OBJECT_FIELD.privateElements,
              type: { kind: "ref_null" as const, typeKey: privateElements },
              mutable: true,
            },
          ]),
      ...(identityHash
        ? [{ name: OPTIONAL_OBJECT_FIELD.identityHash, type: { kind: "eqref" as const }, mutable: true }]
        : []),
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
