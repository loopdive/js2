// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — Temporal.Duration: totals and rounding where a single number is too short, and a program with the library in
// front on the standalone Prepared path.
import { describe, expect, it } from "vitest";
import { Duration } from "../src/stdlib/temporal/duration.js";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

const UNITS = { day: 86400000000000n, hour: 3600000000000n, second: 1000000000n, microsecond: 1000n, nanosecond: 1n };

/** `amount` / `divisor` as the nearest Number, ties to even, in BigInt arithmetic. */
function nearestNumber(amount: bigint, divisor: bigint): number {
  let exponent = 0;
  for (; amount / divisor < 2n ** 52n; exponent++) amount *= 2n;
  for (; amount / divisor >= 2n ** 53n; exponent--) divisor *= 2n;
  const quotient = amount / divisor;
  const rest = 2n * (amount % divisor);
  const isUp = rest > divisor || (rest === divisor && quotient % 2n === 1n);
  return Number(isUp ? quotient + 1n : quotient) * 2 ** -exponent;
}

describe("exact durations", () => {
  it("gives the nearest number as a total", () => {
    for (let seconds = 1; seconds < 2 ** 53; seconds = seconds * 3 + 1) {
      for (const nanoseconds of [1, 499999999, 500000000, 999999999]) {
        const amount = BigInt(seconds) * 1000000000n + BigInt(nanoseconds);
        for (const [unit, length] of Object.entries(UNITS)) {
          expect(new Duration(0, 0, 0, 0, 0, 0, seconds, 0, 0, nanoseconds).total(unit)).toBe(
            nearestNumber(amount, length),
          );
          expect(new Duration(0, 0, 0, 0, 0, 0, -seconds, 0, 0, -nanoseconds).total(unit)).toBe(
            -nearestNumber(amount, length),
          );
        }
      }
    }
  });

  it("sees one nanosecond after 10^10 days", () => {
    const duration = new Duration(0, 0, 0, 1e10, 0, 0, 0, 0, 0, 1);
    expect(duration.round({ smallestUnit: "day", roundingMode: "ceil" }).days).toBe(1e10 + 1);
    const half = new Duration(0, 0, 0, 1e10, 12, 0, 0, 0, 0, 1);
    expect(half.round({ smallestUnit: "day", roundingMode: "halfTrunc" }).days).toBe(1e10 + 1);
    expect(half.round({ smallestUnit: "day", roundingIncrement: 1e9 }).days).toBe(1e10);
  });

  it("ends below 2^53 seconds", () => {
    const longest = Duration.from({ seconds: 2 ** 53 - 1, nanoseconds: 999999999 });
    expect(() => longest.add({ nanoseconds: 1 })).toThrow(RangeError);
    expect(() => longest.round("second")).toThrow(RangeError);
    expect(() => longest.toString({ smallestUnit: "second", roundingMode: "ceil" })).toThrow(RangeError);
  });
});

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Span = Temporal.Duration, mixed = new Span(0, 0, 0, 1, 30, 70, 80, 90, 100, 11), past = Span.from("-P1Y2M3W4DT5H6M7.0080009S");
// creation, sign and conversion to a string
r.push(mixed.toString(), past.toString(), new Span().toString(), attempt(() => new Span(1, -1)), attempt(() => Span.from({})));
r.push(past.sign, mixed.sign, new Span().sign, new Span().blank, past.blank, past.abs().toString(), mixed.negated().toString());
r.push(mixed.with({ days: 0, minutes: "5" }).toString(), attempt(() => mixed.with({ hours: -1 })), attempt(() => mixed.with("PT1H")));
r.push(mixed.toString({ fractionalSecondDigits: 2, roundingMode: "ceil" }), mixed.toString({ smallestUnit: "second" }));
r.push(attempt(() => mixed.toString({ smallestUnit: "minute" })), mixed.toJSON(), attempt(() => mixed < mixed));
// arithmetic and comparison
r.push(mixed.add("PT20H").toString(), mixed.subtract({ days: 4, nanoseconds: 1 }).toString(), attempt(() => mixed.add("P1W")));
r.push(Span.compare("P1D", "PT24H"), Span.compare("PT1H", { hours: 1, nanoseconds: 1 }), Span.compare("P1Y", "P1Y"));
r.push(attempt(() => Span.compare("P1Y", "P12M")));
// rounding and totals
r.push(mixed.round("day").toString(), mixed.round({ largestUnit: "auto" }).toString(), attempt(() => mixed.round({})));
r.push(mixed.round({ largestUnit: "hour", smallestUnit: "minute", roundingIncrement: 15, roundingMode: "floor" }).toString());
r.push(Span.from("-PT36H").round({ smallestUnit: "day", roundingMode: "halfEven" }).days, attempt(() => past.round("hour")));
r.push(attempt(() => mixed.round({ largestUnit: "minute", smallestUnit: "hour" })), mixed.round({ largestUnit: "nanosecond" }).nanoseconds);
r.push(mixed.total("day"), mixed.total({ unit: "seconds" }), Span.from("PT0.1S").total("hour"), Span.from("-PT1M").total("hour"));
r.push(attempt(() => mixed.total("week")), attempt(() => mixed.total({})), attempt(() => mixed.total()));
// the fields, the durations before the options, an increment of a whole unit, a default mode, and the other method
r.push(past.years, past.months, past.weeks, past.days, past.hours, past.minutes, past.seconds, past.milliseconds, past.microseconds, past.nanoseconds);
r.push(attempt(() => Span.compare("P1D", "day", 5)), attempt(() => mixed.round({ smallestUnit: "minute", roundingIncrement: 60 })));
r.push(Span.from("PT30S").round("minute").toString(), mixed.toLocaleString());
var out = r.join();`;

/** Not taken from the library: the js-temporal polyfill 0.5.1 gives the same. */
const ANSWER =
  "P1DT30H70M80.090100011S,-P1Y2M3W4DT5H6M7.0080009S,PT0S,RangeError,TypeError,-1,1,0,true,false," +
  "P1Y2M3W4DT5H6M7.0080009S,-P1DT30H70M80.090100011S,PT30H5M80.090100011S,RangeError,TypeError," +
  "P2DT7H11M20.10S,P2DT7H11M20S,RangeError,P1DT30H70M80.090100011S,TypeError,P3DT3H11M20.090100011S," +
  "-P1DT16H48M39.90989999S,RangeError,0,-1,0,RangeError,P2D,P2DT7H11M20.090100011S,RangeError,PT55H,-2," +
  "RangeError,RangeError,198680090100011,2.2995380798612386,198680.090100011,0.00002777777777777778," +
  "-0.016666666666666666,RangeError,RangeError,TypeError,-1,-2,-3,-4,-5,-6,-7,-8,0,-900," +
  "RangeError,RangeError,PT1M,P1DT30H70M80.090100011S";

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
