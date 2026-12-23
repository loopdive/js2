// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8594 — Temporal.PlainDateTime: a program with the library in front, in node and on the standalone Prepared path.
import { describe, expect, it } from "vitest";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var DateTime = Temporal.PlainDateTime, leap = new DateTime(2024, 2, 29, 12, 34, 56, 987, 654, 321), late = DateTime.from("2030-11-05T01:02:03"), gregorian = new DateTime(2024, 5, 6, 7, 8, 9, 0, 0, 0, "GREGORY");
// creation
r.push(leap.toString(), late.toString(), new DateTime(2024, 1, 1).toString(), attempt(() => new DateTime(2023, 2, 29)), attempt(() => new DateTime(2023, 2, 28, 24)), attempt(() => DateTime(2024, 1, 1)));
r.push(attempt(() => new DateTime(-271821, 4, 19)), attempt(() => new DateTime(-271821, 4, 19, 0, 0, 0, 0, 0, 1)), attempt(() => new DateTime(275760, 9, 13, 23, 59, 59, 999, 999, 999)), attempt(() => new DateTime(275760, 9, 14)));
r.push(DateTime.from({ year: 2023, monthCode: "M02", day: 31, hour: 25, minute: 7 }).toString(), attempt(() => DateTime.from({ year: 2023, month: 2, day: 31 }, { overflow: "reject" })), attempt(() => DateTime.from({ year: 2023, month: 2 })), attempt(() => DateTime.from({ year: 2023, month: 2, day: 1, hour: Infinity })));
r.push(DateTime.from("20240229t123456,5").toString(), DateTime.from("2024-02-29").toString(), DateTime.from("2016-12-31T23:59:60+01:00[Europe/Vienna][u-ca=gregory]").toString(), DateTime.from(new Temporal.PlainDate(2024, 2, 29)).toString(), DateTime.from(leap.toZonedDateTime("-05:30")).toString());
r.push(attempt(() => DateTime.from("2024-02-29T10:00Z")), attempt(() => DateTime.from("2024-02-30T10:00")), attempt(() => DateTime.from("12:34")), attempt(() => DateTime.from("-271821-04-19")), attempt(() => DateTime.from(new Temporal.PlainDate(-271821, 4, 19))), attempt(() => DateTime.from(20240229)));
// fields
r.push(leap.calendarId, leap.era, leap.eraYear, leap.year, leap.month, leap.monthCode, leap.day, leap.hour, leap.minute, leap.second, leap.millisecond, leap.microsecond, leap.nanosecond);
r.push(leap.dayOfWeek, leap.dayOfYear, leap.weekOfYear, leap.yearOfWeek, leap.daysInWeek, leap.daysInMonth, leap.daysInYear, leap.monthsInYear, leap.inLeapYear, gregorian.calendarId, gregorian.hour);
// strings
r.push(gregorian.toString(), gregorian.toString({ calendarName: "never" }), leap.toString({ calendarName: "critical", fractionalSecondDigits: 2 }), leap.toString({ smallestUnit: "minute", roundingMode: "ceil" }), leap.toJSON(), attempt(() => leap.toString({ smallestUnit: "hour" })));
r.push(attempt(() => new DateTime(275760, 9, 13, 23, 59, 59, 999).toString({ smallestUnit: "second", roundingMode: "ceil" })), new DateTime(2024, 12, 31, 23, 59, 59, 999).toString({ smallestUnit: "second", roundingMode: "ceil" }));
// arithmetic and comparison
r.push(leap.add("P1Y1M1DT12H").toString(), leap.subtract({ years: 4, months: 3, hours: 40, nanoseconds: 987654322 }).toString(), leap.subtract({ years: 1 }).toString(), attempt(() => leap.add({ years: 1 }, { overflow: "reject" })), attempt(() => leap.add({ years: 300000 })), attempt(() => leap.add({ hours: 1, days: -1 })));
r.push(leap.with({ month: 12, hour: 0 }).toString(), leap.with({ year: 2023 }).toString(), leap.with({ nanosecond: 5 }).toString(), attempt(() => leap.with({})), attempt(() => leap.with({ day: 1, timeZone: "UTC" })), attempt(() => leap.with({ second: 60 }, { overflow: "reject" })));
r.push(leap.withPlainTime().toString(), leap.withPlainTime("01:02").toString(), leap.withPlainTime({ hour: 3 }).toString(), leap.withCalendar("gregory").toString(), attempt(() => leap.withCalendar("x")));
r.push(DateTime.compare(leap, late), DateTime.compare(late, "2030-11-05T01:02:03"), DateTime.compare(leap, leap.withPlainTime()), leap.equals("2024-02-29T12:34:56.987654321"), leap.equals("2024-02-29"), leap.equals(leap.withCalendar("gregory")), attempt(() => leap < late));
// differences and rounding
r.push(leap.until(late).toString(), leap.since(late).toString(), late.since(leap, { largestUnit: "years" }).toString(), leap.until(late, { largestUnit: "month", smallestUnit: "hour", roundingIncrement: 6, roundingMode: "halfExpand" }).toString(), leap.until(late, { smallestUnit: "year", roundingMode: "ceil" }).toString());
r.push(leap.since(late, { largestUnit: "hour" }).toString(), leap.until(leap).toString(), leap.until("2024-03-01T01:00", { largestUnit: "week", smallestUnit: "second" }).toString(), attempt(() => leap.until(late, { smallestUnit: "hour", roundingIncrement: 24 })), attempt(() => leap.until(gregorian)));
r.push(leap.round("day").toString(), leap.round({ smallestUnit: "minute", roundingIncrement: 15, roundingMode: "floor" }).toString(), new DateTime(2024, 2, 29, 23, 59).round("hour").toString(), attempt(() => leap.round({ smallestUnit: "month" })), attempt(() => leap.round({ smallestUnit: "day", roundingIncrement: 2 })), attempt(() => leap.round()), attempt(() => new DateTime(275760, 9, 13, 23).round("day")));
r.push(new DateTime(2024, 1, 31).until("2024-02-29T12:00", { smallestUnit: "month" }).toString());
// conversions
r.push(leap.toPlainDate().toString(), leap.toPlainTime().toString(), leap.toZonedDateTime("+01:00").timeZoneId, leap.toZonedDateTime("utc", { disambiguation: "reject" }).timeZoneId, attempt(() => leap.toZonedDateTime("UTC", { disambiguation: "x" })), attempt(() => leap.toZonedDateTime()), attempt(() => new DateTime(-271821, 4, 19, 1).toZonedDateTime("UTC")));
// the other types that share a changed module
r.push(new Temporal.PlainDate(2024, 2, 29).toPlainDateTime("10:00").toString(), new Temporal.PlainDate(2024, 2, 29).toPlainDateTime().toString(), Temporal.Duration.from("P1M1DT30H").round({ largestUnit: "month", smallestUnit: "day", relativeTo: "2024-02-28" }).toString(), Temporal.Duration.from("PT36H").total({ unit: "day", relativeTo: "2024-02-28" }), new Temporal.PlainTime(23).add("PT2H").toString());
var out = r.join();`;

/**
 * Not taken from the library: the js-temporal polyfill 0.5.1 gives the same, but for the last difference, from January 31 to
 * the noon of February 29. The specification moves the rounding window on to P1M there, and the polyfill answers PT0S.
 */
const ANSWER =
  "2024-02-29T12:34:56.987654321,2030-11-05T01:02:03,2024-01-01T00:00:00,RangeError,RangeError,TypeError," +
  "RangeError,-271821-04-19T00:00:00.000000001,+275760-09-13T23:59:59.999999999,RangeError,2023-02-28T23:07:00," +
  "RangeError,TypeError,RangeError,2024-02-29T12:34:56.5,2024-02-29T00:00:00,2016-12-31T23:59:59[u-ca=gregory]," +
  "2024-02-29T00:00:00,2024-02-29T12:34:56.987654321,RangeError,RangeError,RangeError,RangeError,RangeError," +
  "TypeError,iso8601,,,2024,2,M02,29,12,34,56,987,654,321,4,60,9,2024,7,29,366,12,true,gregory,7," +
  "2024-05-06T07:08:09[u-ca=gregory],2024-05-06T07:08:09,2024-02-29T12:34:56.98[!u-ca=iso8601]," +
  "2024-02-29T12:35,2024-02-29T12:34:56.987654321,RangeError,RangeError,2025-01-01T00:00:00," +
  "2025-03-31T00:34:56.987654321,2019-11-27T20:34:55.999999999,2023-02-28T12:34:56.987654321,RangeError," +
  "RangeError,RangeError,2024-12-29T00:34:56.987654321,2023-02-28T12:34:56.987654321," +
  "2024-02-29T12:34:56.987654005,TypeError,TypeError,RangeError,2024-02-29T00:00:00,2024-02-29T01:02:00," +
  "2024-02-29T03:00:00,2024-02-29T12:34:56.987654321[u-ca=gregory],RangeError,-1,0,1,true,false,false," +
  "TypeError,P2440DT12H27M6.012345679S,-P2440DT12H27M6.012345679S,P6Y8M4DT12H27M6.012345679S,P80M6DT12H,P7Y," +
  "-PT58572H27M6.012345679S,PT0S,PT12H25M3S,RangeError,RangeError,2024-03-01T00:00:00,2024-02-29T12:30:00," +
  "2024-03-01T00:00:00,RangeError,RangeError,TypeError,RangeError,P1M,2024-02-29,12:34:56.987654321,+01:00,UTC," +
  "RangeError,TypeError,RangeError,2024-02-29T10:00:00,2024-02-29T00:00:00,P1M2D,1.5,01:00:00";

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
