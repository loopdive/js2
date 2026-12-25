// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Argument defaults in year, month, day, hour, minute, second, millisecond order. */
export const DATE_UTC_DEFAULTS = [NaN, 0, 1, 0, 0, 0, 0] as const;
export const DATE_UTC_METHOD = "UTC";
export const DATE_UTC_ID = "%Date.UTC%";
/** (#8154, #9214) `Date.parse`, held where the program's keys name it. */
export const DATE_PARSE_METHOD = "parse";
export const DATE_PARSE_ID = "%Date.parse%";
