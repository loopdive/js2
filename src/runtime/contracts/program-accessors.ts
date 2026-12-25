// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ERROR_STACK_GETTER_ID, ERROR_STACK_SETTER_ID } from "./realm-error-family.js";
import { REGEXP_LEGACY_ACCESSORS } from "./realm-regexp-legacy.js";

/**
 * (#8686) The accessor functions whose algorithms only the program can run, by half: a [[Get]] or [[Set]] of the realm
 * calls one through the program's dispatcher, whose built-in caller answers it.
 */
export const PROGRAM_ACCESSOR_HALVES: Readonly<Record<string, "get" | "set">> = Object.fromEntries(
  [{ get: ERROR_STACK_GETTER_ID, set: ERROR_STACK_SETTER_ID }, ...REGEXP_LEGACY_ACCESSORS.values()].flatMap(
    ({ get, set }) => [[get, "get"] as const, ...(set === undefined ? [] : [[set, "set"] as const])],
  ),
);
