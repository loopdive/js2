// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8592 — Temporal.PlainMonthDay: a program with the library in front, in node and on the standalone Prepared path.
import { describe, expect, it } from "vitest";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Day = Temporal.PlainMonthDay, leap = new Day(2, 29), spring = Day.from("--05-06"), gregorian = new Day(5, 6, "GREGORY", 2024);
// creation
r.push(leap.toString(), spring.toString(), attempt(() => new Day(2, 30)), attempt(() => new Day(2, 29, "iso8601", 2023)), attempt(() => Day(1, 1)));
r.push(attempt(() => new Day(4, 18, "iso8601", -271821)), attempt(() => new Day(4, 19, "iso8601", -271821)), attempt(() => new Day(9, 14, "iso8601", 275760)));
r.push(Day.from({ monthCode: "M02", day: 31 }).toString(), Day.from({ year: 2023, month: 2, day: 29 }).toString(), attempt(() => Day.from({ year: 2023, month: 2, day: 29 }, { overflow: "reject" })));
r.push(Day.from({ year: 1e9, month: 2, day: 29 }).toString(), attempt(() => Day.from({ month: 2 })), attempt(() => Day.from({ day: 2 })), attempt(() => Day.from({ monthCode: "M13", day: 1 })), attempt(() => Day.from({ month: 3, monthCode: "M02", day: 1 })));
r.push(Day.from("0229").toString(), Day.from("2023-05-06T10:00[Europe/Vienna]").toString({ calendarName: "always" }), Day.from("05-06[u-ca=iso8601]").toString(), Day.from(gregorian).toString(), Day.from("-999999-02-28").toString());
r.push(attempt(() => Day.from("2024-02-29T10:00Z")), attempt(() => Day.from("02-29[u-ca=gregory]")), attempt(() => Day.from("2023-02-29")), attempt(() => Day.from("2024-02")), attempt(() => Day.from(229)));
// fields and strings
r.push(leap.calendarId, leap.monthCode, leap.day, leap.month, leap.year, gregorian.calendarId, attempt(() => gregorian.with({ day: 1 })));
r.push(gregorian.toString(), gregorian.toString({ calendarName: "never" }), leap.toString({ calendarName: "critical" }), leap.toJSON(), gregorian.toLocaleString());
// changes and comparison
r.push(leap.with({ day: 1 }).toString(), leap.with({ monthCode: "M12" }).toString(), leap.with({ year: 2023 }).toString(), attempt(() => leap.with({ year: 2023 }, { overflow: "reject" })), attempt(() => leap.with({})), attempt(() => leap.with({ day: 1, timeZone: "UTC" })));
r.push(leap.equals("02-29"), leap.equals(new Day(2, 29, "iso8601", 2024)), leap.equals(new Day(2, 29, "gregory")), leap.equals({ month: 2, day: 28 }), attempt(() => leap < spring));
// conversions, and the other types that share a changed module
r.push(leap.toPlainDate({ year: 2023 }).toString(), leap.toPlainDate({ year: 2024 }).toString(), attempt(() => leap.toPlainDate({})), attempt(() => leap.toPlainDate(2024)));
r.push(new Temporal.PlainDate(2024, 2, 29).toPlainMonthDay().toString({ calendarName: "always" }), Temporal.PlainYearMonth.from("2024-02").toString(), attempt(() => Temporal.PlainTime.from("1214")), Temporal.PlainTime.from("T1214").toString());
var out = r.join();`;

/**
 * Not taken from the library: the js-temporal polyfill 0.5.1 gives the same, but for two calls. It has arithmetic for `with`
 * in the calendar gregory, which this library refuses, and its toLocaleString uses Intl.
 */
const ANSWER =
  "02-29,05-06,RangeError,RangeError,TypeError,RangeError,04-19,RangeError,02-29,02-28,RangeError,02-29," +
  "TypeError,TypeError,RangeError,RangeError,02-29,1972-05-06[u-ca=iso8601],05-06,2024-05-06[u-ca=gregory]," +
  "02-28,RangeError,RangeError,RangeError,RangeError,TypeError,iso8601,M02,29,,,gregory," +
  "RangeError,2024-05-06[u-ca=gregory],2024-05-06,1972-02-29[!u-ca=iso8601],02-29,2024-05-06[u-ca=gregory],02-01,12-29," +
  "02-28,RangeError,TypeError,TypeError,true,false,false,false,TypeError,2023-02-28,2024-02-29,TypeError," +
  "TypeError,1972-02-29[u-ca=iso8601],2024-02,RangeError,12:14:00";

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
