// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8572) §19.2.6: the URI functions; a malformed string throws the realm's URIError. */
export const URI_FUNCTION_NAMES = ["decodeURI", "decodeURIComponent", "encodeURI", "encodeURIComponent"] as const;
/** (#8400, #8612) Annex B §B.2.1: the functions a realm may leave out. */
export const ANNEX_B_STRING_FUNCTION_NAMES = ["escape", "unescape"] as const;

/**
 * (#8572, #8612) The realm's global functions of a string it also holds as values: properties of its global object, read,
 * passed, constructed and called through a value (`heldStringFunction`, `ir/program/builtin-method-algorithms.ts`).
 */
export const HELD_STRING_FUNCTION_NAMES = [...URI_FUNCTION_NAMES, ...ANNEX_B_STRING_FUNCTION_NAMES] as const;
export type HeldStringFunctionName = (typeof HELD_STRING_FUNCTION_NAMES)[number];

/** (#8826) The global functions that read a number, which `Number` holds too: the same functions (§21.1.2.12-13). */
export const NUMBER_STRING_FUNCTION_NAMES = ["parseInt", "parseFloat"] as const;
export type NumberStringFunctionName = (typeof NUMBER_STRING_FUNCTION_NAMES)[number];

/**
 * (#7697, #8400) The realm's global functions of a string: ToString of the first argument, then the function. The
 * front end admits their source-bound direct calls (`frontend/builtins/prepare-number-conversion.ts`); the IR names
 * each one's contract (`ir/realm/realm-static-call.ts`). One list, so a name cannot be admitted without a contract or
 * given a contract without a plan.
 */
export const REALM_STRING_FUNCTION_NAMES = [...NUMBER_STRING_FUNCTION_NAMES, ...HELD_STRING_FUNCTION_NAMES] as const;

export type RealmStringFunctionName = (typeof REALM_STRING_FUNCTION_NAMES)[number];
