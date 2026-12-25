// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { DATE_UTC_METHOD } from "./date-utc.js";

/** The static of Date that reads a time value from a string (§21.4.3.2). */
export const DATE_PARSE_METHOD = "parse";
/** The statics of Date that convert their arguments themselves. */
export const DATE_CONVERTING_STATICS: readonly string[] = [DATE_UTC_METHOD, DATE_PARSE_METHOD];
