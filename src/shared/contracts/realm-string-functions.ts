// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8572) The realm's global functions of a string it also holds as values: properties of its global object, read,
 * passed, constructed and called through a value (`heldStringFunction`, `ir/program/builtin-method-algorithms.ts`).
 */
export const HELD_STRING_FUNCTION_NAMES = [
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
] as const;
export type HeldStringFunctionName = (typeof HELD_STRING_FUNCTION_NAMES)[number];

/**
 * (#7697, #8400) The realm's global functions of a string: ToString of the first argument, then the function. The
 * front end admits their source-bound direct calls (`frontend/builtins/prepare-number-conversion.ts`); the IR names
 * each one's contract (`ir/realm/realm-static-call.ts`). One list, so a name cannot be admitted without a contract or
 * given a contract without a plan.
 */
export const REALM_STRING_FUNCTION_NAMES = [
  "parseInt",
  "parseFloat",
  "escape",
  "unescape",
  ...HELD_STRING_FUNCTION_NAMES,
] as const;

export type RealmStringFunctionName = (typeof REALM_STRING_FUNCTION_NAMES)[number];
