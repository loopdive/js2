// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm's accessor properties whose functions run in the program. */
import { ITERATOR_PROTOTYPE_ACCESSORS, iteratorAccessorId } from "../../shared/contracts/iterator-members.js";
import { accessorPairRows } from "./realm-catalog-rows.js";
import { ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";

/** Object.prototype's one accessor property (§20.1.3.8) and its functions' ids, held where a key names it. */
export const PROTO_KEY = "__proto__";
export const PROTO_GETTER_ID = `%get Object.prototype.${PROTO_KEY}%`;
export const PROTO_SETTER_ID = `%set Object.prototype.${PROTO_KEY}%`;

export const PROTO_ACCESSOR_ROWS = accessorPairRows(
  "Object.prototype",
  PROTO_KEY,
  {
    get: { id: PROTO_GETTER_ID, needs: ["ToObject", "GetPrototypeOf"] },
    set: { id: PROTO_SETTER_ID, needs: ["RequireObjectCoercible", "SetPrototypeOf"] },
  },
  true,
);

/**
 * (#8686) The accessor functions whose algorithms only the program can run, by half: a [[Get]] or [[Set]] of the realm
 * calls one through the program's dispatcher, whose built-in caller answers it.
 */
export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = {
  [ERROR_STACK_GETTER_ID]: "get",
  [ERROR_STACK_SETTER_ID]: "set",
  [PROTO_GETTER_ID]: "get",
  [PROTO_SETTER_ID]: "set",
  ...Object.fromEntries(
    ITERATOR_PROTOTYPE_ACCESSORS.map(([name]) => [iteratorAccessorId("set", name), "set" as const]),
  ),
};
