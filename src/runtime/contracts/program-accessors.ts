// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The built-in accessor functions whose algorithms only the program can run, by half (#8686): a [[Get]] or [[Set]] of
 * the realm calls one through the program's dispatcher, whose built-in caller answers it. They are Error.prototype's
 * `stack`, (#8903) Object.prototype's Annex B `__proto__` (§B.2.2.1) and (#9215) the legacy statics of RegExp.
 */
import { ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";
import { REGEXP_LEGACY_ACCESSORS } from "./realm-regexp-legacy.js";

export const PROTO_KEY = "__proto__";
export const PROTO_GETTER_ID = `%get Object.prototype.${PROTO_KEY}%`;
export const PROTO_SETTER_ID = `%set Object.prototype.${PROTO_KEY}%`;

const PROGRAM_ACCESSORS: readonly { readonly get: string; readonly set?: string }[] = [
  { get: ERROR_STACK_GETTER_ID, set: ERROR_STACK_SETTER_ID },
  { get: PROTO_GETTER_ID, set: PROTO_SETTER_ID },
  ...REGEXP_LEGACY_ACCESSORS.values(),
];

export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = Object.fromEntries(
  PROGRAM_ACCESSORS.flatMap(({ get, set }) => [
    [get, "get"] as const,
    ...(set === undefined ? [] : [[set, "set"] as const]),
  ]),
);
