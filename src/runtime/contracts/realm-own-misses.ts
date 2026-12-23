// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8812) Which string keys a constructor that a realm holds only in part (`identityOnly`) is known not to own. */
import { completeRow, modelledRow, NATIVE_REALM_CATALOG, provesConstructorOwnMiss } from "./native-realm-catalog.js";
import type { NativeRealmIntrinsic } from "./realm-catalog-rows.js";

const ROWS: ReadonlyMap<string, NativeRealmIntrinsic> = new Map(
  NATIVE_REALM_CATALOG.intrinsics.map((row) => [row.id, row]),
);

const owns = (row: NativeRealmIntrinsic, name: string): boolean =>
  row.properties.some(({ key }) => key.kind === "string" && key.value === name);

/** Whether `row` is known not to own `name`: every own key of it is listed, or `name` is one it inherits. */
function lacksOwnKey(row: NativeRealmIntrinsic, name: string): boolean {
  const complete = completeRow(row.id);
  return (complete !== undefined && !owns(complete, name)) || provesConstructorOwnMiss(row.id, name);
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
    if (!lacksOwnKey(row, name)) return undefined;
    missed.push(row.id);
  }
  return missed;
}
