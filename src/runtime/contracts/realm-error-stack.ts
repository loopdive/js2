// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) Error.prototype's `stack` accessor and (#8927) V8's own properties of Error in the realm catalog. The rows of
 * the two objects leave them out: a key of a catalog row counts in every program (`isRealmCatalogKey`), and these only
 * where the realm holds their functions.
 */
import {
  accessor,
  accessorFunction,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
} from "./realm-catalog-rows.js";
import {
  ERROR_CAPTURE_STACK_TRACE_ID,
  ERROR_STACK,
  ERROR_STACK_GETTER_ID,
  ERROR_STACK_SETTER_ID,
} from "./realm-error-family.js";
import { unlistedProperties } from "./realm-unlisted-members.js";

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

/** The properties that `row`, Error's or Error.prototype's, leaves out, by the function whose holder has them. */
const LEFT_OUT: Readonly<Record<string, { readonly by: string; readonly properties: readonly NativeRealmProperty[] }>> =
  {
    "%Error%": { by: ERROR_CAPTURE_STACK_TRACE_ID, properties: unlistedProperties("%Error%") },
    "%Error.prototype%": {
      by: ERROR_STACK_GETTER_ID,
      properties: [accessor(ERROR_STACK, ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID)],
    },
  };

/** `row` with the properties it leaves out, where `holds` finds their function. */
export function withErrorExtensions(row: NativeRealmIntrinsic, holds: (id: string) => boolean): NativeRealmIntrinsic {
  const leftOut = LEFT_OUT[row.id];
  return leftOut && holds(leftOut.by) ? { ...row, properties: [...row.properties, ...leftOut.properties] } : row;
}
