// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — Temporal.ZonedDateTime: rounding of a date with a time and of durations relative to a zone, and a program with
// the library in front on the standalone Prepared path.
import { describe, expect, it } from "vitest";
import { Duration } from "../src/stdlib/temporal/duration.js";
import { roundISODateTime } from "../src/stdlib/temporal/iso-date-time.js";
import { isoDateTimeToString, AUTO_PRECISION } from "../src/stdlib/temporal/iso-format.js";
import type { RoundingMode } from "../src/stdlib/temporal/rounding.js";
import { MIDNIGHT, balanceTime } from "../src/stdlib/temporal/time-record.js";
import { NANOSECONDS_PER_DAY, type TimeUnit } from "../src/stdlib/temporal/units.js";
import { ZonedDateTime } from "../src/stdlib/temporal/zoned-date-time.js";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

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
    // 10 minutes are half of the first third of the hour. Counted from midnight it would be the fourth.
    expect(round(1, { hour: 1, minute: 10 }, 20, "minute", "halfEven")).toBe("2024-02-01T01:00:00");
    expect(round(1, { hour: 12 }, 1, "day", "halfEven")).toBe("2024-02-01T00:00:00");
  });
});

describe("a balanced time", () => {
  it("has no negative zero at the end of a day before 1970", () => {
    expect(balanceTime(-NANOSECONDS_PER_DAY)).toEqual(MIDNIGHT);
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

describe("a duration relative to a zoned date-time", () => {
  const dayAndHours = Duration.from({ days: 1, hours: 4 });

  it("rounds the time within the day, not from the start", () => {
    // 4 hours are half of 8. Counted from the start they are 28 hours, 3.5 times the increment.
    const round = (relativeTo: string) =>
      dayAndHours.round({ smallestUnit: "hour", roundingIncrement: 8, roundingMode: "halfEven", relativeTo });
    expect(round("2020-01-01[UTC]").toString()).toBe("P1D");
    expect(round("2020-01-01").toString()).toBe("P1DT8H");
  });

  it("rounds a negative duration away from the start", () => {
    const relativeTo = "2020-01-01[UTC]";
    const round = (smallestUnit: string) =>
      dayAndHours.negated().round({ smallestUnit, roundingIncrement: 12, roundingMode: "expand", relativeTo });
    expect(round("hour").toString()).toBe("-P1DT12H");
    expect(Duration.from("-P1DT23H").round({ smallestUnit: "hour", roundingIncrement: 2, relativeTo }).toString()).toBe(
      "-P2D",
    );
  });

  it("needs the end of the day that it does not reach", () => {
    // The polyfill answers here, but only where the zone is called UTC.
    const last = new ZonedDateTime(8640000000000000000000n, "UTC");
    const early = last.subtract({ hours: 30 });
    expect(early.until(last, { largestUnit: "day" }).toString()).toBe("P1DT6H");
    expect(() => early.until(last, { largestUnit: "day", smallestUnit: "minute" })).toThrow(RangeError);
    expect(last.until(last, { smallestUnit: "year" }).toString()).toBe("PT0S");
    const sixHoursBefore = last.until(last.subtract({ hours: 6 }), { largestUnit: "day", smallestUnit: "minute" });
    expect(sixHoursBefore.toString()).toBe("-PT6H");
  });
});

describe("a sum without a date part", () => {
  it("does not ask the calendar, nor the local date", () => {
    const zoned = new ZonedDateTime(0n, "UTC", "gregory");
    expect(zoned.add("PT1H").epochNanoseconds).toBe(3600000000000n);
    expect(() => zoned.add("P1D")).toThrow(RangeError);
  });
});

describe("a property bag", () => {
  it("misses its time zone before it reads the year", () => {
    const bag = {
      month: 1,
      day: 1,
      get year() {
        throw new Error("year was read");
      },
    };
    expect(() => ZonedDateTime.from(bag)).toThrow(TypeError);
  });
});

describe("the offset of a string", () => {
  it("is that of UTC for its designator, whatever the option says", () => {
    const zoned = ZonedDateTime.from("2020-01-01T00:00Z[+05:30]", { offset: "ignore" });
    expect(zoned.toString()).toBe("2020-01-01T05:30:00+05:30[+05:30]");
  });

  it("gives no negative zero at midnight before 1970", () => {
    expect(new ZonedDateTime(-3680524800000000000n, "-08:00").nanosecond).toBe(0);
  });
});

/** One program: the library makes each compile expensive. The exact times are not BigInt literals (#8375). */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Zoned = Temporal.ZonedDateTime, Span = Temporal.Duration;
var leap = Zoned.from("2024-02-29T23:30:15.123456789+05:30[+05:30]"), utc = Zoned.from({ year: 2019, monthCode: "M01", day: 31, hour: 6, timeZone: "utc" });
var old = new Zoned(BigInt("-1"), "GMT"), last = new Zoned(BigInt("8640000000000000000000"), "UTC");
// creation
r.push(leap.toString(), utc.toString(), old.toString(), String(old.epochNanoseconds), old.epochMilliseconds, String(leap.epochNanoseconds));
r.push(attempt(() => new Zoned(BigInt("8640000000000000000001"), "UTC")), attempt(() => Zoned.from("2020-01-01T00:00")), attempt(() => Zoned.from({ year: 2020, month: 1, day: 1 })), attempt(() => Zoned.from("2020-01-01[No/Where]")));
r.push(attempt(() => Zoned.from("2020-01-01T00:00+01:00[UTC]")), Zoned.from("2020-01-01T00:00+01:00[UTC]", { offset: "use" }).toString(), Zoned.from("2020-01-01T00:00Z[-08:00]").toString(), attempt(() => Zoned.from(utc, { disambiguation: "x" })));
// fields
r.push(leap.calendarId, leap.timeZoneId, leap.year, leap.month, leap.monthCode, leap.day, leap.hour, leap.minute, leap.second, leap.millisecond, leap.microsecond, leap.nanosecond);
r.push(leap.dayOfWeek, leap.dayOfYear, leap.weekOfYear, leap.yearOfWeek, leap.hoursInDay, leap.daysInWeek, leap.daysInMonth, leap.daysInYear, leap.monthsInYear, leap.inLeapYear, leap.era, leap.eraYear, leap.offsetNanoseconds, leap.offset, attempt(() => last.hoursInDay), 1 / new Zoned(BigInt("-3680524800000000000"), "-08:00").nanosecond);
// changed copies
r.push(leap.with({ year: 2023, minute: 5 }).toString(), leap.with({ offset: "+01:00" }, { offset: "use" }).toString(), attempt(() => leap.with({ offset: "+01:00" }, { offset: "reject" })), attempt(() => leap.with({ timeZone: "UTC" })), attempt(() => leap.with({})));
r.push(leap.withPlainTime().toString(), leap.withPlainTime("12:00").toString(), leap.withTimeZone("UTC").toString(), leap.withCalendar("gregory").toString(), leap.startOfDay().toString());
// arithmetic, rounding and comparison
r.push(leap.add("P1Y").toString(), attempt(() => leap.add("P1Y", { overflow: "reject" })), utc.add({ months: 1, hours: 25 }).toString(), leap.subtract({ years: 4, nanoseconds: 1 }).toString(), attempt(() => last.add({ nanoseconds: 1 })));
r.push(leap.round("hour").toString(), leap.round({ smallestUnit: "day", roundingMode: "floor" }).toString(), leap.round({ smallestUnit: "minute", roundingIncrement: 15, roundingMode: "ceil" }).toString(), attempt(() => leap.round("week")), attempt(() => last.round("day")));
r.push(Zoned.compare(leap, utc), Zoned.compare(old, old), leap.equals(leap.withTimeZone("UTC")), old.equals(old.withTimeZone("UTC")), old.equals(old.withTimeZone("+00:00")), attempt(() => leap < utc));
// differences
var other = leap.withTimeZone("UTC");
r.push(utc.until(other).toString(), utc.until(other, { largestUnit: "year" }).toString(), utc.since(other, { largestUnit: "week" }).toString(), attempt(() => utc.until(leap, { largestUnit: "day" })), utc.until(leap, { largestUnit: "second" }).toString(), utc.until(utc, { smallestUnit: "year" }).toString());
r.push(utc.until(other, { largestUnit: "month", smallestUnit: "hour", roundingIncrement: 8, roundingMode: "halfEven" }).toString(), utc.since(other, { smallestUnit: "year", roundingMode: "ceil" }).toString(), utc.until(other, { smallestUnit: "minute" }).toString());
// strings and conversions
r.push(leap.toString({ smallestUnit: "minute", offset: "never", timeZoneName: "critical", calendarName: "always" }), leap.toString({ fractionalSecondDigits: 2, timeZoneName: "never", roundingMode: "ceil" }), leap.toJSON(), attempt(() => leap.toString({ smallestUnit: "hour" })));
r.push(leap.toInstant().toString(), leap.toPlainDate().toString(), leap.toPlainTime().toString(), leap.toPlainDateTime().minute, String(leap.getTimeZoneTransition("next")), attempt(() => leap.getTimeZoneTransition({})), attempt(() => leap.getTimeZoneTransition()));
// durations relative to a time zone
var mixed = Span.from("P1Y2M3W40DT30H");
r.push(mixed.round({ largestUnit: "year", relativeTo: utc }).toString(), mixed.round({ smallestUnit: "week", relativeTo: "2019-01-31[UTC]" }).toString(), mixed.round({ largestUnit: "hour", relativeTo: { year: 2019, month: 1, day: 31, timeZone: "+01:00", offset: "+01:00" } }).toString());
r.push(mixed.total({ unit: "day", relativeTo: utc }), mixed.total({ unit: "month", relativeTo: utc }), mixed.total({ unit: "hour", relativeTo: utc }), Span.compare("P1M", "P31D", { relativeTo: utc }), Span.compare("PT24H", "P1D", { relativeTo: utc }), attempt(() => Span.compare("P1M", "P31D", { relativeTo: "2019-01-31T00:00+01:00[UTC]" })));
// the offset of a property bag or a string that is not that of the zone
r.push(old.with({ offset: "+01:00" }).toString(), attempt(() => Span.compare("P1M", "P31D", { relativeTo: { year: 2020, month: 1, day: 1, offset: "+01:00", timeZone: "UTC" } })), Zoned.from("2020-01-01T00:00+00:00:30[UTC]", { offset: "use" }).toString());
// two calendars or zones, even at the same time, and a calendar without arithmetic
r.push(attempt(() => old.until(old.withTimeZone("+01:00"), { largestUnit: "day" })), attempt(() => utc.until(utc.withCalendar("gregory"), { largestUnit: Symbol() })), attempt(() => leap.withCalendar("gregory").daysInWeek), leap.withCalendar("gregory").hoursInDay, leap.toLocaleString());
var out = r.join();`;

/** The js-temporal polyfill 0.5.1 gives the same, but knows the calendar gregory and refuses toLocaleString for an offset. */
const ANSWER =
  "2024-02-29T23:30:15.123456789+05:30[+05:30],2019-01-31T06:00:00+00:00[UTC]," +
  "1969-12-31T23:59:59.999999999+00:00[GMT],-1,-1,1709229615123456789,RangeError,RangeError,TypeError," +
  "RangeError,RangeError,2019-12-31T23:00:00+00:00[UTC],2019-12-31T16:00:00-08:00[-08:00],RangeError,iso8601," +
  "+05:30,2024,2,M02,29,23,30,15,123,456,789,4,60,9,2024,24,7,29,366,12,true,,,19800000000000,+05:30," +
  "RangeError,Infinity,2023-02-28T23:05:15.123456789+05:30[+05:30],2024-03-01T04:00:15.123456789+05:30[+05:30]," +
  "RangeError,TypeError,TypeError,2024-02-29T00:00:00+05:30[+05:30],2024-02-29T12:00:00+05:30[+05:30]," +
  "2024-02-29T18:00:15.123456789+00:00[UTC],2024-02-29T23:30:15.123456789+05:30[+05:30][u-ca=gregory]," +
  "2024-02-29T00:00:00+05:30[+05:30],2025-02-28T23:30:15.123456789+05:30[+05:30],RangeError," +
  "2019-03-01T07:00:00+00:00[UTC],2020-02-29T23:30:15.123456788+05:30[+05:30],RangeError," +
  "2024-03-01T00:00:00+05:30[+05:30],2024-02-29T00:00:00+05:30[+05:30],2024-02-29T23:45:00+05:30[+05:30]," +
  "RangeError,RangeError,1,0,false,true,false,TypeError,PT44532H15.123456789S,P5Y29DT12H15.123456789S," +
  "-P265WT12H15.123456789S,RangeError,PT160315215.123456789S,PT0S,P60M29DT16H,-P5Y,PT44532H," +
  "2024-02-29T23:30[!+05:30][u-ca=iso8601],2024-02-29T23:30:15.13+05:30," +
  "2024-02-29T23:30:15.123456789+05:30[+05:30],RangeError,2024-02-29T18:00:15.123456789Z,2024-02-29," +
  "23:30:15.123456789,30,null,RangeError,TypeError,P1Y4M1DT6H,P1Y4M,PT11694H,487.25,16.041666666666668,11694," +
  "-1,0,RangeError,1969-12-31T23:59:59.999999999+00:00[GMT],RangeError,2019-12-31T23:59:30+00:00[UTC],RangeError," +
  "RangeError,RangeError,24,2024-02-29T23:30:15.123456789+05:30[+05:30]";

describe("with the library in front", () => {
  it("answers as the specification says, in node", () => {
    expect(nodeOut(PROGRAM)).toBe(ANSWER);
  });

  it("answers the same where the program replaced built-ins, in node", () => {
    expect(freshRealmOut(withReplacedBuiltIns(PROGRAM))).toBe(ANSWER);
  });

  it(
    "compiles every body and answers the same on the Prepared path",
    () => answersWithoutAborts(PROGRAM, ANSWER, runnerOptions()),
    SLOW,
  );
});
