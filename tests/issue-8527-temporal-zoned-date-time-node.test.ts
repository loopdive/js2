// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — the test262 files of Temporal.ZonedDateTime against the library's source in node.
import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

/** `toZonedDateTime` is called on a PlainDateTime in every file that fails with it. */
const MISSING =
  /toZonedDateTime is not a function|PlainDateTime\.compare is not a function|PlainMonthDay is not a constructor/;

it.skipIf(!existsSync(new URL("../test262/harness/assert.js", import.meta.url)))(
  "passes every ZonedDateTime file but those that need methods of PlainDateTime or a PlainMonthDay",
  () => {
    const { count, failures } = failingTemporalFiles("ZonedDateTime");
    const causes = Object.values(failures);
    expect(count).toBe(901);
    expect(causes.length).toBe(19);
    expect(causes.filter((cause) => !MISSING.test(cause))).toEqual([]);
  },
  120_000,
);
