// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8812) Which string keys a constructor that a realm holds only in part (`identityOnly`) is known not to own. */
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
 * The partly held constructors a lookup of `name` on the constructor `id` passes without finding it (%TypedArray%
 * for %Int8Array%), up to the one whose modelled property it finds or to %Function.prototype%; `undefined` where one of
 * them may own the key without the realm modelling it.
 */
export function constructorOwnMisses(id: string, name: string): readonly string[] | undefined {
  const missed: string[] = [];
  for (let row = ROWS.get(id); row?.callable && row.constructible; row = ROWS.get(row.prototype ?? "")) {
    if (owns(modelledRow(row), name)) break;
    if (!row.identityOnly) continue;
    if (!lacksOwnKey(row.id, name)) return undefined;
    missed.push(row.id);
  }
  return missed;
}
