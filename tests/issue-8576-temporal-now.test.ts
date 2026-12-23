// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8576 — Temporal.Now: a program with the library in front on the standalone Prepared path. The clock there stands still at
// the epoch (#8154), so the program compares with Date.now and holds no time.
import { describe, expect, it } from "vitest";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Now = Temporal.Now;
function isNow(read) { var before = Date.now(), now = read(), after = Date.now(); return before <= now && now <= after; }
// the clock
r.push(isNow(() => Now.instant().epochMilliseconds), isNow(() => Now.zonedDateTimeISO().epochMilliseconds), isNow(() => Now.zonedDateTimeISO("+05:30").epochMilliseconds));
r.push(isNow(() => Now.plainDateISO().toZonedDateTime({ timeZone: "UTC", plainTime: Now.plainTimeISO() }).epochMilliseconds));
r.push(Now.instant() instanceof Temporal.Instant, Now.plainDateISO() instanceof Temporal.PlainDate, Now.plainTimeISO() instanceof Temporal.PlainTime, Now.plainDateTimeISO() instanceof Temporal.PlainDateTime);
// the time zone
r.push(Now.timeZoneId(), Now.zonedDateTimeISO().timeZoneId, Now.zonedDateTimeISO("+0530").timeZoneId, Now.zonedDateTimeISO("2020-01-01T00:00Z[-08:00]").timeZoneId, Now.zonedDateTimeISO().calendarId, Now.plainDateISO("GMT").calendarId);
r.push(attempt(() => Now.zonedDateTimeISO(null)), attempt(() => Now.plainDateISO("No/Where")), attempt(() => Now.plainTimeISO({})), attempt(() => Now.plainDateTimeISO("")));
// the time in a zone; midnight can lie between two times of day
function hoursTo(one, two) { return (one.until(two, { largestUnit: "hour", smallestUnit: "hour", roundingMode: "floor" }).hours + 24) % 24; }
r.push(Now.plainDateISO("+23:59").equals(Now.plainDateISO("-23:59")));
r.push(hoursTo(Now.plainDateTimeISO("UTC"), Now.plainDateTimeISO("+12:00")), hoursTo(Now.plainTimeISO("UTC"), Now.plainTimeISO("+01:00")));
// the objects
r.push(typeof Now, Object.keys(Now).length, Object.keys(Temporal).length, Object.getOwnPropertyNames(Now).join(" "), Now.plainDateISO.length, Now.instant.name, Now[Symbol.toStringTag], Temporal[Symbol.toStringTag]);
var out = r.join();`;

const ANSWER =
  "true,true,true,true,true,true,true,true,UTC,UTC,+05:30,-08:00,iso8601,iso8601,TypeError,RangeError,TypeError," +
  "RangeError,false,12,1,object,0,0,timeZoneId instant plainDateTimeISO zonedDateTimeISO plainDateISO plainTimeISO,0,instant," +
  "Temporal.Now,Temporal";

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
