// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — the test262 files of Temporal.PlainDate against the library's source in node.
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

const FILES = new URL("../test262/test/built-ins/Temporal/PlainDate/", import.meta.url);

/** They call methods that Temporal.PlainDateTime and Temporal.ZonedDateTime do not have yet. */
const NEED_METHODS = [
  "prototype/toPlainDateTime/argument-propertybag-optional-properties.js",
  "prototype/toPlainDateTime/basic.js",
  "prototype/toZonedDateTime/argument-propertybag-optional-properties.js",
  "prototype/toZonedDateTime/basic.js",
  "prototype/toZonedDateTime/plaintime-argument-zoneddatetime-balance-negative-time-units.js",
];

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainDate file but those that need missing types and methods",
  () => {
    const { count, failures } = failingTemporalFiles("PlainDate");
    const failed = Object.keys(failures);
    expect(count).toBe(652);
    expect(failed.length).toBe(27);
    // In calendar-temporal-object.js a function of the harness creates the PlainMonthDay.
    const needed = /PlainMonthDay|PlainYearMonth|calendar-temporal-object/;
    const others = failed.filter((file) => !needed.test(file + readFileSync(new URL(file, FILES), "utf8")));
    expect(others).toEqual(NEED_METHODS);
  },
  120_000,
);
