// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8535 — Temporal.PlainYearMonth: a program with the library in front, in node and on the standalone Prepared path.
import { describe, expect, it } from "vitest";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Month = Temporal.PlainYearMonth, leap = new Month(2024, 2), late = Month.from("2030-11"), gregorian = new Month(2024, 5, "GREGORY", 6);
// creation
r.push(leap.toString(), late.toString(), attempt(() => new Month(2023, 13)), attempt(() => new Month(2023, 2, "iso8601", 29)), attempt(() => Month(2024, 1)));
r.push(attempt(() => new Month(-271821, 4)), attempt(() => new Month(-271821, 3)), attempt(() => new Month(275760, 9)), attempt(() => new Month(275760, 10)));
r.push(Month.from({ year: 2023, monthCode: "M02" }).toString(), Month.from({ year: 2023, month: 14 }).toString(), attempt(() => Month.from({ year: 2023, month: 14 }, { overflow: "reject" })));
r.push(attempt(() => Month.from({ year: 2023 })), attempt(() => Month.from({ month: 2 })), attempt(() => Month.from({ year: 2023, month: 3, monthCode: "M02" })));
r.push(Month.from("202402").toString(), Month.from("-000012-05[u-ca=iso8601]").toString(), Month.from("2024-02-29T10:00[Europe/Vienna]").toString({ calendarName: "always" }), Month.from(leap).toString());
r.push(attempt(() => Month.from("2024-02-29T10:00Z")), attempt(() => Month.from("2024-02[u-ca=gregory]")), attempt(() => Month.from("02-29")), attempt(() => Month.from("2024-13")), attempt(() => Month.from(202402)));
// fields
r.push(leap.calendarId, leap.year, leap.month, leap.monthCode, leap.era, leap.eraYear, leap.daysInYear, leap.daysInMonth, leap.monthsInYear, leap.inLeapYear, late.inLeapYear, late.daysInMonth);
r.push(gregorian.calendarId, gregorian.toString(), gregorian.toString({ calendarName: "never" }), leap.toString({ calendarName: "critical" }), leap.toJSON());
// arithmetic and comparison
r.push(leap.add("P1Y11M").toString(), leap.subtract({ years: 4, months: 2 }).toString(), attempt(() => leap.add({ days: 1 })), attempt(() => leap.add({ hours: 1 })), attempt(() => leap.add({ years: 300000 })));
r.push(attempt(() => new Month(-271821, 4).add({ months: 1 })), leap.with({ month: 12 }).toString(), leap.with({ year: 2000 }).toString(), attempt(() => leap.with({ day: 1 })), attempt(() => leap.with({ year: 1, calendar: "iso8601" })));
r.push(Month.compare(leap, late), Month.compare(late, "2030-11"), leap.equals("2024-02"), leap.equals(new Month(2024, 2, "gregory")), leap.equals(new Month(2024, 2, "iso8601", 2)), attempt(() => leap < late));
// differences
r.push(leap.until(late).toString(), leap.since(late).toString(), late.since(leap, { largestUnit: "months" }).toString(), leap.until(late, { smallestUnit: "year", roundingMode: "ceil" }).toString());
r.push(leap.since(late, { roundingIncrement: 5, roundingMode: "halfExpand", largestUnit: "month" }).toString(), leap.until(leap, { smallestUnit: "year" }).toString(), attempt(() => leap.until(late, { largestUnit: "week" })), attempt(() => leap.until(late, { smallestUnit: "day" })), attempt(() => leap.until(new Month(2024, 2, "gregory"))));
r.push(attempt(() => new Month(275760, 9).until(new Month(275760, 9, "iso8601", 2), { smallestUnit: "year" })));
// conversions
r.push(leap.toPlainDate({ day: 31 }).toString(), attempt(() => leap.toPlainDate({})), attempt(() => leap.toPlainDate(1)), new Temporal.PlainDate(2024, 2, 29).toPlainYearMonth().toString({ calendarName: "always" }));
var out = r.join();`;

/**
 * Not taken from the library: the js-temporal polyfill 0.5.1 gives the same, but for the sums with a day and with an hour.
 * There it has the older text, which drops them; now they are a RangeError.
 */
const ANSWER =
  "2024-02,2030-11,RangeError,RangeError,TypeError,-271821-04,RangeError,+275760-09,RangeError,2023-02,2023-12," +
  "RangeError,TypeError,TypeError,RangeError,2024-02,-000012-05,2024-02-01[u-ca=iso8601],2024-02,RangeError," +
  "RangeError,RangeError,RangeError,TypeError,iso8601,2024,2,M02,,,366,29,12,true,false,30,gregory," +
  "2024-05-06[u-ca=gregory],2024-05-06,2024-02-01[!u-ca=iso8601],2024-02,2026-01,2019-12,RangeError,RangeError," +
  "RangeError,RangeError,2024-12,2000-02,TypeError,TypeError,-1,0,true,false,false,TypeError,P6Y9M,-P6Y9M,P81M," +
  "P7Y,-P80M,PT0S,RangeError,RangeError,RangeError,RangeError,2024-02-29,TypeError,TypeError,2024-02-01[u-ca=iso8601]";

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
