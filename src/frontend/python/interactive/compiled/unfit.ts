// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Why code stays interpreted. No command ends with these; `SessionHost.note` tells them. */

/** The code, or the values that it works on, cannot be compiled. */
export class Unfit extends Error {}

/** The compiled code is right for other values than those that are there now. */
export class Mismatch extends Error {}
