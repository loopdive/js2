// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — Temporal.PlainDate and durations relative to a date: rounding where a month lacks the day, and a program with
// the library in front on the standalone Prepared path.
import { describe, expect, it } from "vitest";
import { Duration } from "../src/stdlib/temporal/duration.js";
import { PlainDate } from "../src/stdlib/temporal/plain-date.js";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

describe("a day that the target month lacks", () => {
  // From January 31 the last day of February is no whole month, and one hour later the next month has begun.
  const monthAndHour = Duration.from({ months: 1, hours: 1 });
  const relativeTo = "2019-01-31";

  it("counts the part of the month that follows", () => {
    expect(monthAndHour.total({ unit: "month", relativeTo })).toBe(1 + 1 / (31 * 24));
    expect(monthAndHour.negated().total({ unit: "month", relativeTo: "2019-03-31" })).toBe(-(1 + 1 / (28 * 24)));
  });

  it("rounds within that month", () => {
    const round = (roundingMode: string) =>
      monthAndHour.round({ smallestUnit: "month", roundingMode, relativeTo }).toString();
    expect([round("trunc"), round("ceil")]).toEqual(["P1M", "P2M"]);
  });

  it("carries the month into the year", () => {
    const yearAndHour = Duration.from({ years: 1, hours: 1 });
    const options = { largestUnit: "year", smallestUnit: "month", roundingMode: "trunc", relativeTo: "2024-02-29" };
    expect(yearAndHour.round(options).toString()).toBe("P1Y");
  });

  it("is a whole month away on the last day of the next month", () => {
    expect(Duration.from({ days: 28 }).total({ unit: "month", relativeTo: "2021-01-31" })).toBe(1);
    expect(Duration.from({ days: 29 }).total({ unit: "month", relativeTo: "2020-01-31" })).toBe(1);
    expect(new PlainDate(2020, 1, 31).until("2020-02-29", { smallestUnit: "month" }).toString()).toBe("P1M");
    const options = { largestUnit: "month", smallestUnit: "hour", relativeTo: "2020-01-31" };
    expect(Duration.from({ months: 1 }).round(options).toString()).toBe("P29D");
  });
});

describe("weeks", () => {
  it("do not become a month", () => {
    const options = { largestUnit: "month", smallestUnit: "week", roundingMode: "ceil" };
    expect(new PlainDate(2023, 2, 1).until("2023-02-27", options).toString()).toBe("P4W");
  });

  it("round to the even multiple of 2", () => {
    const options = { largestUnit: "week", smallestUnit: "week", roundingIncrement: 2, roundingMode: "halfEven" };
    expect(new PlainDate(2020, 1, 1).until("2020-01-22", options).toString()).toBe("P4W");
  });
});

describe("the order of the checks", () => {
  /** Whether `use` reads the option `overflow` before it throws the RangeError. */
  function readsOverflow(use: (options: object) => unknown): boolean {
    let isRead = false;
    const options = {
      get overflow() {
        isRead = true;
        return "constrain";
      },
    };
    expect(() => use(options)).toThrow(RangeError);
    return isRead;
  }

  it("has the options before the range of the date", () => {
    expect(readsOverflow((options) => new PlainDate(275760, 9, 13).add("P1D", options))).toBe(true);
    expect(readsOverflow((options) => PlainDate.from("-271821-04-18", options))).toBe(true);
  });

  it("has the start before the comparison of equal durations", () => {
    expect(() => Duration.compare("P1D", "P1D", { relativeTo: "-271821-04-18" })).toThrow(RangeError);
  });

  it("has the type of the calendar before the date", () => {
    expect(() => new PlainDate(2020, 13, 1, 5)).toThrow(TypeError);
  });

  it("has the time zone before the time", () => {
    const item = {
      timeZone: "?",
      get plainTime() {
        throw new TypeError("plainTime was read");
      },
    };
    expect(() => new PlainDate(2020, 1, 1).toZonedDateTime(item)).toThrow(RangeError);
  });
});

describe("the calendar", () => {
  it("agrees with Date on every day of 400 years", () => {
    const date = new Date(0);
    for (let day = 0; day < 146097; day++) {
      date.setTime(day * 86400000);
      const plain = new PlainDate(1970, 1, 1).add({ days: day });
      expect([plain.toString(), plain.dayOfWeek % 7]).toEqual([date.toISOString().slice(0, 10), date.getUTCDay()]);
    }
  });
});

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Day = Temporal.PlainDate, leap = new Day(2024, 2, 29), end = Day.from("2019-01-31"), gregorian = new Day(2024, 5, 6, "GREGORY");
// creation
r.push(leap.toString(), end.toString(), attempt(() => new Day(2023, 2, 29)), attempt(() => new Day(275760, 9, 14)), attempt(() => Day(2024, 1, 1)));
r.push(Day.from({ year: 2023, monthCode: "M02", day: 31 }).toString(), attempt(() => Day.from({ year: 2023, month: 2, day: 31 }, { overflow: "reject" })));
r.push(attempt(() => Day.from({ year: 2023, day: 1 })), attempt(() => Day.from({ year: 2023, month: 3, monthCode: "M02", day: 1 })), attempt(() => Day.from({ year: 2023, monthCode: "M02L", day: 1 })));
r.push(Day.from("20240229T10:00[Europe/Vienna][u-ca=iso8601]").toString(), attempt(() => Day.from("2024-02-29T10:00Z")), Day.from(leap.toPlainDateTime("10:30")).toString());
// fields
r.push(leap.calendarId, leap.year, leap.month, leap.monthCode, leap.day, leap.dayOfWeek, leap.dayOfYear, leap.era, leap.eraYear);
r.push(leap.daysInWeek, leap.daysInMonth, leap.daysInYear, leap.monthsInYear, leap.inLeapYear, end.inLeapYear, new Day(2021, 1, 3).weekOfYear, new Day(2021, 1, 3).yearOfWeek);
r.push(gregorian.calendarId, gregorian.toString({ calendarName: "never" }), gregorian.toString(), leap.withCalendar("gregory").toString(), leap.toString({ calendarName: "critical" }));
// arithmetic and comparison
r.push(leap.add("P1Y").toString(), attempt(() => leap.add("P1Y", { overflow: "reject" })), end.add({ months: 1, weeks: 1, hours: 25 }).toString(), leap.subtract({ years: 4, days: 60 }).toString());
r.push(attempt(() => leap.add({ years: 300000 })), leap.with({ day: 1 }).toString(), leap.with({ year: 2023, month: 12 }).toString(), attempt(() => leap.with({ calendar: "iso8601", day: 1 })), attempt(() => leap.with({})));
r.push(Day.compare(leap, end), Day.compare(end, "2019-02-01"), leap.equals("2024-02-29"), leap.equals(leap.withCalendar("gregory")), attempt(() => leap < end));
// differences
r.push(end.until(leap).toString(), end.until(leap, { largestUnit: "year" }).toString(), end.since(leap, { largestUnit: "week" }).toString(), leap.since(end, { largestUnit: "month" }).toString());
r.push(end.until(leap, { smallestUnit: "month", roundingMode: "ceil" }).toString(), end.since(leap, { largestUnit: "year", smallestUnit: "week", roundingIncrement: 3, roundingMode: "halfExpand" }).toString());
r.push(attempt(() => end.until(leap, { largestUnit: "hour" })), attempt(() => end.until(leap.withCalendar("gregory"))), end.until(end, { smallestUnit: "year" }).toString());
// conversions
r.push(String(leap.toPlainDateTime().hour), Day.from(leap.toZonedDateTime({ timeZone: "+05:30", plainTime: "01:00" })).toString(), attempt(() => leap.toZonedDateTime({})), leap.toJSON());
// durations relative to a date
var Span = Temporal.Duration, mixed = Span.from("P1Y2M3W40DT30H");
r.push(mixed.round({ largestUnit: "year", relativeTo: end }).toString(), mixed.round({ smallestUnit: "week", roundingIncrement: 1, relativeTo: "2019-01-31" }).toString(), attempt(() => mixed.round("day")));
r.push(mixed.total({ unit: "day", relativeTo: end }), mixed.total({ unit: "month", relativeTo: end }), Span.from("-P1Y").total({ unit: "week", relativeTo: leap }), Span.from({ hours: 36 }).total({ unit: "day", relativeTo: { year: 2019, month: 1, day: 1 } }));
r.push(Span.compare("P1M", "P30D", { relativeTo: end }), Span.compare("P1M", "P30D", { relativeTo: leap }), Span.compare("P12M", "P1Y", { relativeTo: end }), attempt(() => Span.compare("P1M", "P30D")));
r.push(attempt(() => Span.compare("P1M", "P30D", { relativeTo: "2019-01-31T00:00Z" })), Span.compare("P1M", "P30D", { relativeTo: { year: 2019, month: 2, day: 31 } }), attempt(() => Span.compare("P1D", "P1D", { relativeTo: 5 })));
// a calendar without arithmetic, and the order of the checks in a difference
var refused = 0;
var fields = ["era", "eraYear", "year", "month", "monthCode", "day", "dayOfWeek", "dayOfYear", "weekOfYear", "yearOfWeek", "daysInWeek", "daysInMonth", "daysInYear", "monthsInYear", "inLeapYear"];
for (var i = 0; i < fields.length; i++) if (attempt(() => gregorian[fields[i]]) === "RangeError") refused++;
r.push(refused, attempt(() => gregorian.with({ day: 1 })), attempt(() => gregorian.add("P1D")), attempt(() => gregorian.until(new Day(2024, 5, 7, "gregory"))), gregorian.until(gregorian).toString());
r.push(attempt(() => leap.until(leap.withCalendar("gregory"))), attempt(() => leap.until(gregorian, { largestUnit: Symbol() })), attempt(() => leap.until(leap, { largestUnit: "hour" })), leap.toLocaleString());
r.push(Span.compare({ days: 1 }, { hours: 23 }, { relativeTo: gregorian }), attempt(() => Span.compare({ weeks: 1 }, { hours: 23 }, { relativeTo: gregorian })));
var out = r.join();`;

/** The js-temporal polyfill 0.5.1 gives the same, but it knows the calendar gregory and writes toLocaleString its own way. */
const ANSWER =
  "2024-02-29,2019-01-31,RangeError,RangeError,TypeError,2023-02-28,RangeError,TypeError,RangeError," +
  "RangeError,2024-02-29,RangeError,2024-02-29,iso8601,2024,2,M02,29,4,60,,,7,29,366,12,true,false,53,2020," +
  "gregory,2024-05-06,2024-05-06[u-ca=gregory],2024-02-29[u-ca=gregory],2024-02-29[!u-ca=iso8601]," +
  "2025-02-28,RangeError,2019-03-08,2019-12-31,RangeError,2024-02-01,2023-12-29,TypeError,TypeError,1,-1," +
  "true,false,TypeError,P1855D,P5Y29D,-P265W,P60M28D,P61M,-P5Y3W,RangeError,RangeError,PT0S,0,2024-02-29," +
  "TypeError,2024-02-29,P1Y4M1DT6H,P1Y4M,RangeError,487.25,16.041666666666668,-52.285714285714285,1.5,-1," +
  "-1,0,RangeError,RangeError,-1,TypeError,15,RangeError,RangeError,RangeError,PT0S,RangeError," +
  "RangeError,RangeError,2024-02-29,1,RangeError";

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
