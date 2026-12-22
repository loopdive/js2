// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — the test262 files of Temporal.Duration against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

const NO_MONTH_DAY = "Temporal.PlainMonthDay is not a constructor";

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every Duration file but those for which the harness creates a PlainMonthDay",
  () => {
    expect(failingTemporalFiles("Duration")).toEqual({
      count: 540,
      failures: {
        "compare/calendar-temporal-object.js": NO_MONTH_DAY,
        "prototype/round/calendar-temporal-object.js": NO_MONTH_DAY,
        "prototype/total/calendar-temporal-object.js": NO_MONTH_DAY,
      },
    });
  },
  120_000,
);
