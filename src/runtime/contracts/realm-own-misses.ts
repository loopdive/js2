// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8812, #9158) Which string keys a constructor that a realm holds only in part (`identityOnly`) may own unseen. */
import {
  completeRow,
  modelledRow,
  NATIVE_OBJECT_PROTOTYPE_METHODS,
  NATIVE_PROTOTYPE_METHODS,
  NATIVE_REALM_CATALOG,
} from "./native-realm-catalog.js";
import type { NativeRealmIntrinsic } from "./realm-catalog-rows.js";

const ROWS: ReadonlyMap<string, NativeRealmIntrinsic> = new Map(
  NATIVE_REALM_CATALOG.intrinsics.map((row) => [row.id, row]),
);
/** The methods every constructor inherits from Object.prototype and Function.prototype. */
const INHERITED_METHODS: ReadonlySet<string> = new Set([
  ...NATIVE_OBJECT_PROTOTYPE_METHODS,
  ...NATIVE_PROTOTYPE_METHODS["Function.prototype"],
]);

const owns = (row: NativeRealmIntrinsic, name: string): boolean =>
  row.properties.some(({ key }) => key.kind === "string" && key.value === name);

/**
 * Whether the partly held constructor `id` is known not to own `name` initially: every own key of it is listed
 * (`completeRow`), or `name` is a method it inherits. A row that lists neither establishes nothing.
 */
export function lacksOwnKey(id: string, name: string): boolean {
  const complete = completeRow(id);
  return !owns(complete ?? ROWS.get(id)!, name) && (complete !== undefined || INHERITED_METHODS.has(name));
}

/**
 * (#9158) The own string keys of the partly held constructor `id` that a realm does not store, so that any key it neither
 * stores nor lists here is one the constructor does not own; `undefined` where its keys are not all known. A function's `length` and
 * `name` are the kernel's.
 */
export function unstoredOwnKeys(id: string, stores: (key: string) => boolean): readonly string[] | undefined {
  return completeRow(id)?.properties.flatMap(({ key }) =>
    key.kind !== "string" || key.value === "length" || key.value === "name" || stores(key.value) ? [] : [key.value],
  );
}

/**
 * Whether a lookup of `name` on the constructor `id` may meet a property the realm does not model, on it or a
 * constructor it inherits from (%TypedArray% for %Int8Array%), before one it models or %Function.prototype%.
 */
export function mayOwnUnmodelled(id: string, name: string): boolean {
  for (let row = ROWS.get(id); row?.callable && row.constructible; row = ROWS.get(row.prototype ?? "")) {
    if (owns(modelledRow(row), name)) return false;
    if (row.identityOnly && !lacksOwnKey(row.id, name)) return true;
  }
  return false;
}
