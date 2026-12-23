// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) Error.prototype's `stack` accessor in the realm catalog. The prototype's row leaves the property out: a key of
 * a catalog row counts in every program (`isRealmCatalogKey`), and this one only where the realm holds its functions.
 */
import { accessor, accessorFunction, type NativeRealmIntrinsic } from "./realm-catalog-rows.js";
import { ERROR_STACK, ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";

/** The accessor's functions, each held on its own. */
export const ERROR_STACK_ROWS: readonly NativeRealmIntrinsic[] = (
  [
    ["get", ERROR_STACK_GETTER_ID, "RequireObject"],
    ["set", ERROR_STACK_SETTER_ID, "SetterThatIgnoresPrototypeProperties"],
  ] as const
).map(([half, id, needs]) => ({
  ...accessorFunction(half, id, ERROR_STACK, `Error.prototype.${ERROR_STACK}`, [needs], "native"),
  heldWith: id,
}));

/** `row` with the accessor, where it is Error.prototype's and `holds` finds the accessor's functions. */
export function withErrorStack(row: NativeRealmIntrinsic, holds: (id: string) => boolean): NativeRealmIntrinsic {
  if (row.id !== "%Error.prototype%" || !holds(ERROR_STACK_GETTER_ID)) return row;
  const stack = accessor(ERROR_STACK, ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID);
  return { ...row, properties: [...row.properties, stack] };
}
