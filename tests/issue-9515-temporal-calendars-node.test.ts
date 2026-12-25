// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the test262 files on calendars in node, with the library as the global `Temporal`.
import { describe, expect, it } from "vitest";
import { failingTemporalFiles } from "./helpers/temporal-test262.js";

/** What the library still lacks: toLocaleString through Intl, and time zones with a name. */
function isOtherGap([file, message]: [file: string, message: string]): boolean {
  return (
    file.includes("toLocaleString") ||
    message.endsWith("is not an available time zone") ||
    // It expects a RangeError and gets that of its time zone.
    file === "prototype/toZonedDateTime/order-of-operations.js"
  );
}

describe("the files of intl402/Temporal in node", () => {
  it.each([
    ["PlainDate", 493],
    ["PlainDateTime", 483],
    ["PlainYearMonth", 327],
    ["PlainMonthDay", 90],
    ["ZonedDateTime", 583],
    ["Duration", 21],
  ])("pass for %s, but for time zones and toLocaleString", (type, count) => {
    const result = failingTemporalFiles(type, { recursive: true }, "intl402");
    const failures = Object.entries(result.failures).filter((failure) => !isOtherGap(failure));
    expect({ count: result.count, failures }).toEqual({ count, failures: [] });
  });
});
