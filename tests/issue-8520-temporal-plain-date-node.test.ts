// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — the test262 files of Temporal.PlainDate against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

/** They call methods that Temporal.PlainDateTime and Temporal.ZonedDateTime do not have yet. */
const NEED_METHODS = [
  "prototype/toPlainDateTime/argument-propertybag-optional-properties.js",
  "prototype/toPlainDateTime/basic.js",
  "prototype/toZonedDateTime/argument-propertybag-optional-properties.js",
  "prototype/toZonedDateTime/basic.js",
  "prototype/toZonedDateTime/plaintime-argument-zoneddatetime-balance-negative-time-units.js",
  "prototype/with/plaindatelike-invalid.js",
];

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every PlainDate file but those that need missing methods",
  () => {
    const { count, failures } = failingTemporalFiles("PlainDate");
    expect(count).toBe(652);
    expect(Object.keys(failures)).toEqual(NEED_METHODS);
  },
  120_000,
);
