// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8579 — the Temporal library does not notice what the program does to the built-ins. The test of each type also runs its
// program with replaced built-ins.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { builtInUses } from "./helpers/built-in-trace.js";
import { answersWithoutAborts, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { RULED_MODULES, builtInPlaces } from "./helpers/temporal-built-in-scan.js";
import { callEverything } from "./helpers/temporal-calls.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";
import { withReplacedBuiltIns } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;

const LIBRARY = linkedTemporalLibrary();

/** The lines that may read what a program can change: the two error classes, and the objects that a caller passes. */
const ALLOWED = [
  "return new RangeError(message);",
  "return new TypeError(message);",
  "const method = input[names[index]];",
  "const number = +argument;",
  "const value = bag[name];",
  "const value = options[property];",
  "const value = options.fractionalSecondDigits;",
  "const value = options.relativeTo;",
  "const value = options.roundingIncrement;",
  "const calendarLike = item.calendar;",
  "const timeZoneLike = isObject(item) ? item.timeZone : undefined;",
  "const timeZoneOption = resolved.timeZone;",
  "return value.calendar === undefined && value.timeZone === undefined;",
];

describe("the running library", () => {
  it("reads no built-in and no public member of its types", () => {
    const uses = builtInUses(`(() => { ${LIBRARY}\nreturn Temporal; })()`, callEverything);
    expect(uses.filter(({ line }) => !ALLOWED.includes(line))).toEqual([]);
    expect(new Set(uses.map(({ line }) => line))).toEqual(new Set(ALLOWED));
  });

  it.each([
    ["Array.prototype.indexOf", "const key = 'indexOf'; [1][key](1);"],
    ["Array.prototype.toString", "`${[1]}`;"],
    ["Array.prototype.Symbol(Symbol.iterator)", "let first; ({ a: [first] } = { a: [1] });"],
    ["Array.prototype.1", "const list = [1]; list[1] += 1;"],
    ["String.prototype.3", "'abc'[3];"],
    ["Function.prototype.call", "(() => 1).call();"],
    ["TypeError", "globalThis['Type' + 'Error'];"],
    ["Object.prototype.month", "({}).month;"],
    ["Object.prototype.month", "const fields = {}; fields.month = 1;"],
    ["C.prototype.year", "c.year;"],
    ["C.prototype.toString", "`${c}`;"],
  ])("is seen reading %s", (property, line) => {
    const library = `({ C: class { get year() { return 1; } toString() { return ""; } }, f(c) {\n${line}\n} })`;
    expect(builtInUses(library, ({ C, f }) => f(new C()))).toContainEqual({ line, property });
  });

  it("is not seen reading what it has", () => {
    expect(builtInUses("() => ({ month: 1 }).month + [1, 2][1] + 'abc'.length", (f) => f())).toEqual([]);
  });
});

describe("the source of the library", () => {
  it("names a built-in only in intrinsics.ts", () => {
    expect(builtInPlaces(RULED_MODULES)).toEqual([]);
  }, 60_000);

  it.each([
    ["indexOf", "(list: string[]) => list.indexOf('')"],
    ["indexOf", "(list?: string[]) => list?.['indexOf']('')"],
    ["indexOf", "(list: string[]) => { const { indexOf: find } = list; return find; }"],
    ["TypeError", "() => new TypeError('')"],
    ["TypeError", "() => ({ TypeError })"],
    ["array iterator", "(list: number[]) => { for (const x of list) return x; }"],
    ["array iterator", "(list: number[]) => { const [first] = list; return first; }"],
    ["array iterator", "(list: number[]) => [0, ...list]"],
    ["assignment pattern", "(list: number[], o: { x: number }) => { [o.x] = list; }"],
    ["inherited names", "(o: object) => 'year' in o"],
    ["Symbol.hasInstance", "(x: object, C: { new (): object }) => x instanceof C"],
    ["regular expression", "() => /a/"],
    ["promise", "async () => 1"],
  ])("is seen using %s", (what, source) => {
    const directory = mkdtempSync(join(tmpdir(), "temporal-scan-"));
    try {
      const file = join(directory, "sample.ts");
      writeFileSync(file, `export const f = ${source};`);
      expect(builtInPlaces([file])).toEqual([`sample.ts: ${what}: export const f = ${source};`]);
    } finally {
      rmSync(directory, { recursive: true });
    }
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
