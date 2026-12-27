// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm's accessor properties whose functions run in the program. */
import { ITERATOR_PROTOTYPE_ACCESSORS, iteratorAccessorId } from "../../shared/contracts/iterator-members.js";
import { accessorPairRows } from "./realm-catalog-rows.js";
import { ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";
import { REGEXP_INPUT_SETTER_IDS } from "./realm-regexp-legacy.js";

/** Object.prototype's one accessor property (§20.1.3.8) and its functions' ids, held where a key names it or the program lists all own keys. */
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

const PROGRAM_ACCESSORS: readonly { readonly get?: string; readonly set?: string }[] = [
  { get: ERROR_STACK_GETTER_ID, set: ERROR_STACK_SETTER_ID },
  { get: PROTO_GETTER_ID, set: PROTO_SETTER_ID },
  ...REGEXP_INPUT_SETTER_IDS.map((set) => ({ set })),
  ...ITERATOR_PROTOTYPE_ACCESSORS.map(([name]) => ({ set: iteratorAccessorId("set", name) })),
];

/**
 * (#8686) The accessor functions whose algorithms only the program can run, by half: a [[Get]] or [[Set]] of the realm
 * calls one through the program's dispatcher, whose built-in caller answers it.
 */
export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = Object.fromEntries(
  PROGRAM_ACCESSORS.flatMap(Object.entries).map(([half, id]) => [id, half as "get" | "set"]),
);
