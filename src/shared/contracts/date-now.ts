// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#7909) `Date.now`. The realm holds it as a function value, so a program can read, compare and pass it, but a
 * native program has no clock: its implementation stays "unavailable" in the catalog and its call aborts at run time.
 */
export const DATE_NOW_METHOD = "now";
export const DATE_NOW_ID = "%Date.now%";
