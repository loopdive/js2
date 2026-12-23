// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — the Temporal library does not notice what the program does to the built-ins. The test of each type also runs its
// program with replaced built-ins.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answersWithoutAborts, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { RULED_MODULES, programDependences } from "./helpers/temporal-built-in-scan.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

describe("the rule for the modules", () => {
  it("holds in every module but intrinsics.ts", () => {
    expect(programDependences(RULED_MODULES)).toEqual([]);
  }, 60_000);

  it.each([
    ["built-in indexOf", "export const f = (list: string[]) => list.indexOf('');"],
    ["built-in TypeError", "export const f = () => new TypeError('');"],
    ["array iterator", "export function f(list: number[]) { for (const x of list) if (x) return x; return 0; }"],
    ["array iterator", "export const f = (list: number[]) => { const [first] = list; return first; };"],
    ["array iterator", "export const f = (list: number[]) => [0, ...list];"],
    ["Symbol.hasInstance", "export const f = (x: object, C: { new (): object }) => x instanceof C;"],
    ["regular expression", "export const f = () => /a/;"],
    ["field that may be missing", "export interface Fields { readonly year?: number }"],
    ["field that may be missing", "export const f = () => ({}) as { year: number };"],
    ["element that may be missing", "export const f = (list: number[]) => { list[7] = 1; };"],
    ["public property of a type", "export class C { get x() { return 1; } }\nexport const f = (c: C) => c.x;"],
    ["public property of a type", "export class C { get x() { return 1; } }\nexport const f = ({ x }: C) => x;"],
  ])("finds a use of %s", (what, source) => {
    const directory = mkdtempSync(join(tmpdir(), "temporal-scan-"));
    try {
      const file = join(directory, "sample.ts");
      writeFileSync(file, source);
      expect(programDependences([file])).toEqual([`sample.ts: ${what}: ${source.split("\n").at(-1)}`]);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});

const LIBRARY = linkedTemporalLibrary();

describe("in node", () => {
  it("reads no absent field of its own records from Object.prototype", () => {
    const program = `${LIBRARY}
var bag = Object.assign(Object.create(null), { year: 2020, monthCode: "M02", day: 1, calendar: undefined });
var called = false;
Object.prototype.month = 7;
Object.defineProperty(Object.prototype, "year", { set: function () { called = true; }, configurable: true });
var out = Temporal.PlainDate.from(bag).toString() + called;`;
    expect(freshRealmOut(program)).toBe("2020-02-01false");
  });

  it("keeps the clock that it started with", () => {
    const program = `${LIBRARY}\nDate.now = () => 5;\nvar out = Temporal.Now.instant().epochMilliseconds === 5;`;
    expect(freshRealmOut(program)).toBe("false");
  });
});

/** One program for all types: the compile takes minutes. */
const PROGRAM = `${LIBRARY}
var start = Temporal.PlainDate.from({ year: 2024, monthCode: "M02", day: 29 });
var zoned = start.toZonedDateTime({ timeZone: "+05:30", plainTime: "12:30:15.5" });
var length = start.until("2025-03-01", { largestUnit: "month", smallestUnit: "week", roundingMode: "ceil" });
var out = [
  zoned.toString(), zoned.toInstant().toString(), zoned.add("P1M").round("hour").toString(), length.toString(),
  length.total({ unit: "days", relativeTo: start }), Temporal.PlainTime.from("T0930").with({ second: 7 }).toString(),
  Temporal.PlainDateTime.from("2024-02-29T23:59").round("hour").toString(),
  Temporal.PlainYearMonth.from("2024-02[u-ca=iso8601]").add({ months: 12 }).toString(),
  start.toPlainMonthDay().toPlainDate({ year: 2023 }).toString(), Temporal.Now.timeZoneId(),
  new Date(-1).toTemporalInstant().toString(),
].join();`;

/** The js-temporal polyfill 0.5.1 gives the same. */
const ANSWER =
  "2024-02-29T12:30:15.5+05:30[+05:30],2024-02-29T07:00:15.5Z,2024-03-29T13:00:00+05:30[+05:30],P12M1W,372," +
  "09:30:07,2024-03-01T00:00:00,2025-02,2023-02-28,UTC,1969-12-31T23:59:59.999Z";

describe("a program that replaced built-ins", () => {
  it("answers as the specification says, in node", () => {
    expect(freshRealmOut(withReplacedBuiltIns(PROGRAM))).toBe(ANSWER);
  });

  it(
    "answers the same on the Prepared path",
    () => answersWithoutAborts(withReplacedBuiltIns(PROGRAM), ANSWER, runnerOptions()),
    SLOW,
  );
});
