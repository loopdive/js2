// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515, #9527 — the test262 files on calendars and time zones in node, with the library as the global `Temporal`.
import { describe, expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

/** What the library still lacks: toLocaleString through Intl. */
function isOtherGap([file]: [file: string, message: string]): boolean {
  return file.includes("toLocaleString");
}

describe("the files of intl402/Temporal in node", () => {
  it.each([
    ["PlainDate", 493],
    ["PlainDateTime", 483],
    ["PlainYearMonth", 327],
    ["PlainMonthDay", 90],
    ["ZonedDateTime", 583],
    ["Instant", 17],
    ["Now", 3],
    ["Duration", 21],
  ])("pass for %s, but for toLocaleString", (type, count) => {
    const result = failingTemporalFiles(type, { recursive: true }, "intl402");
    const failures = Object.entries(result.failures).filter((failure) => !isOtherGap(failure));
    expect({ count: result.count, failures }).toEqual({ count, failures: [] });
  });
});
