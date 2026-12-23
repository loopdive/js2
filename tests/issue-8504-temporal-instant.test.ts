// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8504 — Temporal.Instant: results that a single number cannot hold, the limits of the time line, and a program with
// the library in front on the standalone Prepared path.
import { describe, expect, it } from "vitest";
// The difference of two instants is a Duration, whose module enters its constructor.
import "../src/stdlib/temporal/duration.js";
import { balanceTimeDifference } from "../src/stdlib/temporal/duration-balance.js";
import { epochDaysToISODate, isoDateToEpochDays } from "../src/stdlib/temporal/iso-calendar.js";
import { Instant } from "../src/stdlib/temporal/instant.js";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;
const LIMIT = 8640000000000000000000n;
const HOUR = 3600000000000n;

describe("exact times", () => {
  it.each([0n, -1n, 999999999n, -1000000000n, 1234567890123456789n, LIMIT, -LIMIT])("keeps %d", (epoch) => {
    expect(new Instant(epoch).epochNanoseconds).toBe(epoch);
  });

  it("ends at the limits", () => {
    expect(() => new Instant(LIMIT + 1n)).toThrow(RangeError);
    expect(() => new Instant(-LIMIT).subtract({ nanoseconds: 1 })).toThrow(RangeError);
    expect(() => Instant.from("+275760-09-13T00:00:00.000000001Z")).toThrow(RangeError);
    expect(Instant.from("-271821-04-19T23:00-01:00").epochNanoseconds).toBe(-LIMIT);
  });

  it("refuses a second 60 in an offset", () => {
    expect(() => Instant.from("2020-01-01T00:00+00:00:60")).toThrow(RangeError);
  });

  // 8 hours go into a day an odd number of times: the quotient's parity depends on the day.
  it.each([
    [4n, 0n],
    [28n, 32n],
    [-4n, 0n],
    [-20n, -16n],
  ])("rounds %d h to the even multiple of 8 h", (hours, expected) => {
    const options = { smallestUnit: "hour", roundingIncrement: 8, roundingMode: "halfEven" };
    expect(new Instant(hours * HOUR).round(options).epochNanoseconds).toBe(expected * HOUR);
  });

  it("gives the nearest number for a component beyond 2^53", () => {
    const epoch = 8123456789012345678901n;
    const duration = new Instant(-LIMIT).until(new Instant(epoch), { largestUnit: "nanosecond" });
    expect(duration.nanoseconds).toBe(Number(epoch + LIMIT));
  });

  it("rounds once", () => {
    // 165036025767750215509751 ns: a product and a sum that are both rounded give 1.650360257677502e23.
    const duration = { seconds: 165036025767750, nanoseconds: 215509751 };
    const settings = { largestUnit: "nanosecond" };
    expect(balanceTimeDifference("until", duration, settings, "second").nanoseconds).toBe(1.6503602576775022e23);
  });

  it("converts days to dates and back", () => {
    for (let day = -100000001; day <= 100000000; day += 9973) {
      expect(isoDateToEpochDays(epochDaysToISODate(day))).toBe(day);
    }
    expect(epochDaysToISODate(-719162)).toEqual({ year: 1, month: 1, day: 1 });
    expect(epochDaysToISODate(11016)).toEqual({ year: 2000, month: 2, day: 29 });
  });
});

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var At = Temporal.Instant, moon = new At(BigInt("-14182916123456789"));
// creation, getters and comparison
r.push(moon.epochNanoseconds, moon.epochMilliseconds, moon.toString(), At.fromEpochMilliseconds(8.64e15).toString());
r.push(attempt(() => new At(1)), attempt(() => At.fromEpochMilliseconds(1.5)), attempt(() => moon < moon));
r.push(At.compare(moon, "1970-01-01T00:00Z"), moon.equals("1969-07-20T21:18:03.876543211+01:00"), moon instanceof At);
// strings
var texts = ["2020-02-29T23:59:60+01:30[UTC]", "19761118T152330.1Z", "2020-01-01T00:00+00:00:00.5", "2020-01-01",
  "2020-01-01T00:00", "2020-02-30T00:00Z", "2020-01-01T00:00Z[!foo=bar]"];
for (var i = 0; i < texts.length; i++) r.push(attempt(() => At.from(texts[i])));
r.push(attempt(() => At.from({ toString() { return "2020-01-01T00:00Z"; } })), attempt(() => At.from({})));
// arithmetic, differences and rounding
r.push(moon.add("PT12H").toString(), moon.subtract({ hours: 5, nanoseconds: 1 }).toString(), attempt(() => moon.add("P1D")));
var gap = moon.until("2024-03-01T00:00Z", { largestUnit: "hour", smallestUnit: "minute", roundingMode: "ceil" });
r.push(gap.hours, gap.minutes, gap.seconds, moon.since("2024-03-01T00:00Z").seconds);
r.push(moon.round({ smallestUnit: "hour", roundingIncrement: 8, roundingMode: "halfEven" }).toString());
r.push(moon.toString({ smallestUnit: "minute", timeZone: "-05:00" }), moon.toString({ fractionalSecondDigits: 2 }));
// the time zones of ISO strings
var zones = ["utc", "+0130", "2020-01-01T00:00-08:00", "2020-01-01T00:00Z", "12:30[-03:00]", "2020-01-01", "+01:30:00"];
for (i = 0; i < zones.length; i++) r.push(attempt(() => moon.toZonedDateTimeISO(zones[i]).timeZoneId));
r.push(moon.toZonedDateTimeISO("UTC").epochNanoseconds);
// the options before the difference and before the time zone, and the other methods
r.push(attempt(() => moon.until(moon, { largestUnit: "day" })), attempt(() => moon.toString({ smallestUnit: "hour", timeZone: 5 })));
r.push(At.fromEpochNanoseconds(BigInt("-1")).toJSON(), moon.toLocaleString());
var out = r.join();`;

const ANSWER =
  "-14182916123456789,-14182916124,1969-07-20T20:18:03.876543211Z,+275760-09-13T00:00:00Z,TypeError," +
  "RangeError,TypeError,-1,true,true,2020-02-29T22:29:59Z,1976-11-18T15:23:30.1Z," +
  "2019-12-31T23:59:59.5Z,RangeError,RangeError,RangeError,RangeError,2020-01-01T00:00:00Z,RangeError," +
  "1969-07-21T08:18:03.876543211Z,1969-07-20T15:18:03.87654321Z,RangeError,478731,42,0,-1723434116," +
  "1969-07-21T00:00:00Z,1969-07-20T15:18-05:00,1969-07-20T20:18:03.87Z,UTC,+01:30,-08:00,UTC,-03:00," +
  "RangeError,RangeError,-14182916123456789,RangeError,RangeError,1969-12-31T23:59:59.999999999Z," +
  "1969-07-20T20:18:03.876543211Z";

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
