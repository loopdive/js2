// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8535 — the test262 files of Temporal.PlainYearMonth against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

/** They create a PlainMonthDay, the first five in a function of the harness, or call `Temporal.PlainDateTime.from`. */
const NEED_OTHER_TYPES = [
  "compare/calendar-temporal-object.js",
  "from/calendar-temporal-object.js",
  "prototype/equals/calendar-temporal-object.js",
  "prototype/since/calendar-temporal-object.js",
  "prototype/until/calendar-temporal-object.js",
  "prototype/with/yearmonthlike-invalid.js",
];

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainYearMonth file but those that need missing types and methods",
  () => {
    const { count, failures } = failingTemporalFiles("PlainYearMonth");
    expect(count).toBe(509);
    expect(Object.keys(failures)).toEqual(NEED_OTHER_TYPES);
  },
  120_000,
);
