// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The built-in accessor functions whose algorithms only the program can run, by half (#8686): a [[Get]] or [[Set]] of
 * the realm calls one through the program's dispatcher, whose built-in caller answers it. They are Error.prototype's
 * `stack` and (#8903) Object.prototype's Annex B `__proto__` (§B.2.2.1).
 */
import { ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";

export const PROTO_KEY = "__proto__";
export const PROTO_GETTER_ID = `%get Object.prototype.${PROTO_KEY}%`;
export const PROTO_SETTER_ID = `%set Object.prototype.${PROTO_KEY}%`;

export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = {
  [ERROR_STACK_GETTER_ID]: "get",
  [ERROR_STACK_SETTER_ID]: "set",
  [PROTO_GETTER_ID]: "get",
  [PROTO_SETTER_ID]: "set",
};
