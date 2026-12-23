// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the shared modules of the Temporal library and Temporal.PlainTime: how the modules link, the arithmetic that
// goes beyond 2^53, and a program with the library in front on the standalone Prepared path.
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { RoundingMode } from "../src/stdlib/temporal/rounding.js";
import { roundTimeDuration, timeDurationFromComponents } from "../src/stdlib/temporal/time-duration.js";
import type { TimeUnit } from "../src/stdlib/temporal/units.js";
import { ZonedDateTime } from "../src/stdlib/temporal/zoned-date-time.js";
import { answersWithoutAborts, freshRealmOut, nodeOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { linkedTemporalLibrary, TEMPORAL_MODULES } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;
const DIRECTORY = new URL("../src/stdlib/temporal/", import.meta.url);

describe("the modules link into one scope", () => {
  const sources = TEMPORAL_MODULES.map((name) =>
    ts.createSourceFile(name, readFileSync(new URL(`${name}.ts`, DIRECTORY), "utf8"), ts.ScriptTarget.ESNext),
  );

  it("lists every module of the directory", () => {
    expect(readdirSync(DIRECTORY).sort()).toEqual(TEMPORAL_MODULES.map((name) => `${name}.ts`).sort());
  });

  it("imports values only from modules above", () => {
    sources.forEach((source, index) => {
      const above = TEMPORAL_MODULES.slice(0, index).map((name) => `./${name}.js`);
      for (const statement of source.statements.filter(ts.isImportDeclaration)) {
        const clause = statement.importClause!;
        const elements = (clause.namedBindings as ts.NamedImports).elements;
        if (clause.isTypeOnly || elements.every((element) => element.isTypeOnly)) continue;
        expect(above, source.fileName).toContain((statement.moduleSpecifier as ts.StringLiteral).text);
      }
    });
  });

  it("declares no name twice", () => {
    const names = sources.flatMap((source) =>
      source.statements.flatMap((statement) => {
        if (ts.isVariableStatement(statement))
          return statement.declarationList.declarations.map((declaration) => (declaration.name as ts.Identifier).text);
        const isValue = ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement);
        return isValue ? [statement.name!.text] : [];
      }),
    );
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });
});

describe("time durations are exact beyond 2^53 nanoseconds", () => {
  const toBigInt = (duration: { seconds: number; nanoseconds: number }) =>
    BigInt(duration.seconds) * 1000000000n + BigInt(duration.nanoseconds);

  it("adds up components", () => {
    const zero = { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0 };
    const large = { ...zero, milliseconds: 9007199254740991000, microseconds: 0, nanoseconds: 0 };
    expect(toBigInt(timeDurationFromComponents(large))).toBe(BigInt(large.milliseconds) * 1000000n);
    // The js-temporal polyfill 0.5.1 is one second short here.
    const mixed = { ...zero, hours: 2501999792983, milliseconds: 0, microseconds: 2145687776, nanoseconds: 0 };
    expect(toBigInt(timeDurationFromComponents(mixed))).toBe(9007199254738800n * 1000000000n + 2145687776000n);
  });

  it.each<[seconds: number, nanoseconds: number, increment: number, TimeUnit, RoundingMode, expected: bigint]>([
    [9007199254740991, 500000000, 1, "second", "halfEven", 9007199254740992000000000n],
    [9007199254740990, 500000000, 1, "second", "halfEven", 9007199254740990000000000n],
    [-9007199254740991, -999999999, 1, "nanosecond", "trunc", -9007199254740991999999999n],
    [-9007199254740000, -1500, 1, "microsecond", "halfCeil", -9007199254740000000001000n],
    [9007199254740000, 1500, 1, "microsecond", "halfCeil", 9007199254740000000002000n],
  ])("rounds %d s %d ns to %d %s, %s", (seconds, nanoseconds, increment, unit, roundingMode, expected) => {
    expect(toBigInt(roundTimeDuration({ seconds, nanoseconds }, increment, unit, roundingMode))).toBe(expected);
  });
});

it("takes no Date as an exact time", () => {
  // Not in the program below: the Prepared path traps on the read of `date[Symbol.toPrimitive]`.
  expect(() => new ZonedDateTime(new Date(0), "UTC")).toThrow(TypeError);
});

/** One program: the library makes each compile expensive. */
const PROGRAM = `${linkedTemporalLibrary()}
var r = [];
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var Time = Temporal.PlainTime, noon = new Time(12, 34, 56, 987, 654, 321);
// constructor, getters, from and compare
r.push(noon.hour, noon.minute, noon.second, noon.millisecond, noon.microsecond, noon.nanosecond, noon);
r.push(attempt(() => new Time(24)), attempt(() => new Time(Infinity)), attempt(() => Time.from({})));
r.push(Time.from({ hour: 25, minute: "3" }), attempt(() => Time.from({ hour: 25 }, { overflow: "reject" })));
r.push(Time.compare("12:00", noon), Time.compare(noon, noon), noon.equals("12:34:56.987654321"));
r.push(attempt(() => noon < noon), noon instanceof Time);
// strings: offsets, annotations, ambiguity, and what has no time
var texts = ["1234", "T12:34:56.789", "2020-02-29T12:34:60+01:30[Europe/Paris][u-ca=iso8601]", "2021-12", "1214", "2021-02-29T00:00",
  "2020-01-01", "12:34Z", "12:34[!foo=bar]", "12:34[foo=bar]", "2020-01-01 23:59:59,123456789", "12:34:56-00:00"];
for (var i = 0; i < texts.length; i++) r.push(attempt(() => Time.from(texts[i])));
// arithmetic, differences and rounding
r.push(noon.add("PT12H0.1S"), noon.subtract({ hours: 13, nanoseconds: 322 }), noon.with({ minute: 5 }));
var gap = noon.until("23:59:59", { largestUnit: "minute", smallestUnit: "second", roundingMode: "ceil" });
r.push(gap.hours, gap.minutes, gap.seconds, noon.since("23:59:59").hours, gap instanceof Temporal.Duration);
r.push(noon.round("hour"), noon.round({ smallestUnit: "minutes", roundingIncrement: 15, roundingMode: "floor" }));
r.push(attempt(() => noon.round({ smallestUnit: "minute", roundingIncrement: 7 })), attempt(() => noon.round()));
r.push(noon.toString({ fractionalSecondDigits: 4 }), noon.toString({ smallestUnit: "minute", roundingMode: "ceil" }));
// half-even parity, the mode of since, ceil below zero, the order of reads, the tag
r.push(new Time(0, 0, 0, 1, 500).round({ smallestUnit: "millisecond", roundingMode: "halfEven" }));
r.push(new Time(0, 0, 0, 2, 500).round({ smallestUnit: "millisecond", roundingMode: "halfEven" }));
r.push(noon.since("12:00", { smallestUnit: "hour", roundingMode: "ceil" }).hours);
r.push(noon.until("11:00", { smallestUnit: "hour", roundingMode: "ceil" }).hours);
var log = [];
Time.from({ get microsecond() { log.push("microsecond"); return 1; }, get hour() { log.push("hour"); return 1; } });
r.push(log.join("+"), noon[Symbol.toStringTag]);
// conversion from the other types that have a time
r.push(Time.from(new Temporal.PlainDateTime(2000, 5, 2, 12, 30)));
r.push(Time.from(new Temporal.ZonedDateTime(BigInt("-13849764999999999"), "UTC")));
r.push(Time.from(new Temporal.ZonedDateTime(BigInt("3661001001001"), "-00:02")));
r.push(attempt(() => new Temporal.ZonedDateTime(1, "UTC")), attempt(() => new Temporal.PlainDateTime(2023, 2, 29)));
var epochs = [{ valueOf() { return 1; } }, { valueOf() { return "60000000000"; } }, { [Symbol.toPrimitive](hint) { return hint === "number"; } },
  {}, new Number(5)];
for (i = 0; i < epochs.length; i++) r.push(attempt(() => Time.from(new Temporal.ZonedDateTime(epochs[i], "UTC"))));
var out = r.join();`;

/** Not taken from the library: the js-temporal polyfill 0.5.1 gives the same, but accepts a Number as an exact time. */
const ANSWER =
  "12,34,56,987,654,321,12:34:56.987654321,RangeError,RangeError,TypeError,23:03:00,RangeError,-1,0," +
  "true,TypeError,true,12:34:00,12:34:56.789,12:34:59,RangeError,RangeError,RangeError,RangeError," +
  "RangeError,RangeError,12:34:00,23:59:59.123456789,12:34:56,00:34:57.087654321,23:34:56.987653999," +
  "12:05:56.987654321,0,685,3,-11,true,13:00:00,12:30:00,RangeError,TypeError,12:34:56.9876,12:35," +
  "00:00:00.002,00:00:00.002,1,-1,hour+microsecond,Temporal.PlainTime,12:30:00,16:50:35.000000001," +
  "00:59:01.001001001,TypeError,RangeError,TypeError,00:01:00,00:00:00.000000001,SyntaxError,TypeError";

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
