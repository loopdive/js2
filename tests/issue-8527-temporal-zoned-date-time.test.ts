// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — Temporal.ZonedDateTime: a date with a time that is rounded.
import { describe, expect, it } from "vitest";
import { roundISODateTime } from "../src/stdlib/temporal/iso-date-time.js";
import { isoDateTimeToString, AUTO_PRECISION } from "../src/stdlib/temporal/iso-format.js";
import type { RoundingMode } from "../src/stdlib/temporal/rounding.js";
import { MIDNIGHT, balanceTime } from "../src/stdlib/temporal/time-record.js";
import { NANOSECONDS_PER_DAY, type TimeUnit } from "../src/stdlib/temporal/units.js";
import { ZonedDateTime } from "../src/stdlib/temporal/zoned-date-time.js";

describe("a rounded date and time", () => {
  const round = (day: number, time: object, increment: number, unit: TimeUnit | "day", mode: RoundingMode) => {
    const rounded = roundISODateTime({ year: 2024, month: 2, day }, { ...MIDNIGHT, ...time }, increment, unit, mode);
    return isoDateTimeToString(rounded.isoDate, rounded.time, AUTO_PRECISION);
  };

  it("carries the time into the next day", () => {
    expect(round(29, { hour: 23, minute: 30 }, 1, "hour", "halfExpand")).toBe("2024-03-01T00:00:00");
    expect(round(28, { hour: 23, minute: 29 }, 1, "hour", "halfExpand")).toBe("2024-02-28T23:00:00");
    expect(round(29, { hour: 12 }, 1, "day", "halfExpand")).toBe("2024-03-01T00:00:00");
    expect(round(29, { hour: 23 }, 1, "day", "trunc")).toBe("2024-02-29T00:00:00");
  });

  it("sees the parity within the next larger unit", () => {
    expect(round(1, { hour: 1, minute: 2, second: 30 }, 1, "minute", "halfEven")).toBe("2024-02-01T01:02:00");
    expect(round(1, { hour: 1, minute: 3, second: 30 }, 1, "minute", "halfEven")).toBe("2024-02-01T01:04:00");
    expect(round(1, { hour: 1, minute: 7, second: 30 }, 5, "minute", "halfEven")).toBe("2024-02-01T01:10:00");
    expect(round(1, { hour: 12 }, 1, "day", "halfEven")).toBe("2024-02-01T00:00:00");
  });
});

describe("ZonedDateTime.prototype.round at the limits", () => {
  const first = -8640000000000000000000n;

  it("needs both ends of the day", () => {
    expect(new ZonedDateTime(first, "UTC").round("day").epochNanoseconds).toBe(first);
    expect(() => new ZonedDateTime(-first, "UTC").round("day")).toThrow(RangeError);
    expect(() => new ZonedDateTime(first, "+01:00").round("day")).toThrow(RangeError);
  });

  it("refuses a local date before the first day, unless nothing is rounded", () => {
    const zoned = new ZonedDateTime(first, "-01:00");
    expect(zoned.round("nanosecond").epochNanoseconds).toBe(first);
    expect(() => zoned.round("microsecond")).toThrow(RangeError);
  });
});

describe("a balanced time", () => {
  it("has no negative zero at the end of a day before 1970", () => {
    expect(balanceTime(-NANOSECONDS_PER_DAY)).toEqual(MIDNIGHT);
  });
});
