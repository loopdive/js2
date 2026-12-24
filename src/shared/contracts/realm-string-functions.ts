// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8572) §19.2.6: the URI functions; a malformed string throws the realm's URIError. */
export const URI_FUNCTION_NAMES = ["decodeURI", "decodeURIComponent", "encodeURI", "encodeURIComponent"] as const;
/** (#8400, #8612) Annex B §B.2.1: the functions a realm may leave out. */
export const ANNEX_B_STRING_FUNCTION_NAMES = ["escape", "unescape"] as const;

/**
 * (#8572, #8612) The realm's global functions from a string to a string: such a function answers the dynamic value.
 */
export const TEXT_FUNCTION_NAMES = [...URI_FUNCTION_NAMES, ...ANNEX_B_STRING_FUNCTION_NAMES] as const;

/** (#8897) §19.2.2-5: the global functions that answer a number or a Boolean. */
export const NUMBER_FUNCTION_NAMES = ["isFinite", "isNaN", "parseFloat", "parseInt"] as const;

/**
 * (#8572, #8897) The realm's global functions: values the program reads, passes and calls, and properties of the global
 * object (`ir/program/global-function-algorithms.ts` calls each through its value). `eval` is not one: it runs code.
 */
export const GLOBAL_FUNCTION_NAMES = [...TEXT_FUNCTION_NAMES, ...NUMBER_FUNCTION_NAMES] as const;
export type GlobalFunctionName = (typeof GLOBAL_FUNCTION_NAMES)[number];

/**
 * (#7697, #8400) The realm's global functions of a string: ToString of the first argument, then the function. The
 * front end admits their source-bound direct calls (`frontend/builtins/prepare-number-conversion.ts`); the IR names
 * each one's contract (`ir/realm/realm-static-call.ts`). One list, so a name cannot be admitted without a contract or
 * given a contract without a plan.
 */
export const REALM_STRING_FUNCTION_NAMES = ["parseInt", "parseFloat", ...TEXT_FUNCTION_NAMES] as const;

export type RealmStringFunctionName = (typeof REALM_STRING_FUNCTION_NAMES)[number];

/** (#8826) Those `Number` holds too, under the same name and as the same function (§21.1.2.12-13). */
export type NumberStringFunctionName = Extract<RealmStringFunctionName, "parseInt" | "parseFloat">;
