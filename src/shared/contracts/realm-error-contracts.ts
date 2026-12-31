// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The realm contracts that build an error whose class the call does not choose. */

/** (#7844) A TypeError, which the front end also throws (`throw-type-error.ts`). */
export const REALM_TYPE_ERROR = "js.object.create-type-error";
export type RealmTypeErrorContract = typeof REALM_TYPE_ERROR;
/** A RangeError. */
export const REALM_RANGE_ERROR = "js.object.create-range-error";
/** (#10075) The error that JavaScript sees of another language's exception, from its name and message. */
export const REALM_RAISED_ERROR = "js.object.create-raised-error";
