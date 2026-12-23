// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8845) Date.UTC is written in the library's JavaScript dialect and compiled by the compiler itself. A program must
// not see that: its values, its function object, and nothing a program overwrites reaches it.
import { expect, it } from "vitest";
import { libraryRow } from "../src/backend/wasmgc/resources/native-library-rows.js";
import { lowerLibraryFunction } from "../src/ir/self-hosted-ir.js";
import { DATE_UTC } from "../src/stdlib/date/calendar.js";
import type { LibraryFunction } from "../src/stdlib/library-function.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

/** The values whose steps differ: leap days, short years, both signs, the clip's edges. */
const VALUES = `
var calls = [
  [1970], [1970, 0], [2000, 1, 29], [1900, 1, 29], [2100, 2, 0], [2016, 3, 12, 13, 21, 23, 24],
  [0], [99, 11, 31], [100], [-1], [-0.5], [99.9], [-271821, 3, 20], [-271821, 3, 19, 23, 59, 59, 999],
  [275760, 8, 13], [275760, 8, 13, 0, 0, 0, 1], [2016, -1], [2016, -13, 31], [2016, 25, -400],
  [1970, 0, 1, -1, -1, -1, -1], [1.9, 2.9, 3.9, 4.9, 5.9, 6.9, 7.9], [1970, 0, 1, 0, 0, 0, -0.5],
  [1970, 1e300], [1e300], [NaN], [2016, NaN], [2016, 1, Infinity], [],
  [2016, 0, 1, 0, 0, 0, -Infinity], [275760, 0, 1e8, -24e8], [1970, 0, 1e9, 0, 0, -86400e9 + 1]
];
var parts = [];
for (var i = 0; i < calls.length; i++) {
  var v = Date.UTC.apply(null, calls[i]);
  parts.push(v === 0 ? "0" + (1 / v) : v);
}`;

it(
  "answers node's values at the calendar's and the clip's edges",
  () => agrees(`${VALUES}\nvar out = parts.join();`),
  SLOW,
);

it(
  "adds a month beyond V8's limit of 1e7 to the year, as MakeDay (§21.4.1.28) says",
  () =>
    agreesWithNode(
      `var out = [Date.UTC(-1e6, 12e6), Date.UTC(1e15, -12e15)].join();`,
      true,
      runnerOptions(),
      () => "-62167219200000,-62167219200000",
    ),
  SLOW,
);

it(
  "counts the years 0 to 99 from 1900 in Date.UTC and setYear, but in no other setter",
  () =>
    agrees(`var out = [Date.UTC(5), Date.UTC(99, 0, 1), new Date(0).setYear(5), new Date(0).setUTCFullYear(5),
  new Date(0).setUTCFullYear(99, 0, 1), new Date(0).setUTCFullYear(0, 1, 29)].join();`),
  SLOW,
);

it(
  "ignores what a program does to Math, Number and the prototypes",
  () =>
    agrees(`var untouched = Math.floor;
Math.floor = Math.trunc = Math.abs = function () { return 1; };
Number.prototype.valueOf = function () { return 2; };
Object.prototype.month = 3;
Date.prototype.getTime = function () { return 4; };
${VALUES}
var out = parts.join();`),
  SLOW,
);

it(
  "stays the built-in function object: name, length, descriptors, no own prototype, no constructor",
  () =>
    agrees(`var parts = [Date.UTC.name, Date.UTC.length, typeof Date.UTC, "prototype" in Date.UTC];
var names = ["name", "length"];
for (var i = 0; i < names.length; i++) {
  var d = Object.getOwnPropertyDescriptor(Date.UTC, names[i]);
  parts.push(d.writable, d.enumerable, d.configurable);
}
try { new Date.UTC(2000); parts.push("constructed"); } catch (e) { parts.push(e instanceof TypeError); }
var out = parts.join();`),
  SLOW,
);

it("refuses a source that calls a function it does not list", () => {
  const row = libraryRow({ ...DATE_UTC, callees: [] });
  if (!("body" in row)) throw new Error("a library row has a body");
  const lower = (_fn: LibraryFunction, calleeHandle: (name: string) => number) =>
    lowerLibraryFunction(DATE_UTC, calleeHandle);
  expect(() => row.body({} as never, {} as never, undefined, [], lower)).toThrow(
    "library function Date_utc does not list its callee Date_daysFromCivil",
  );
});

it("compiles a function once and gives every module its own body", () => {
  const callsOf = (body: object) =>
    [...JSON.stringify(body).matchAll(/"op":"call","funcIdx":(\d+)/g)].map(([, at]) => at);
  const first = lowerLibraryFunction(DATE_UTC, () => 7);
  const pristine = JSON.stringify(first.body);
  first.body.length = 1;
  const second = lowerLibraryFunction(DATE_UTC, () => 8);
  expect(callsOf(second.body)).toEqual(["8"]);
  expect(JSON.stringify(second.body)).toBe(pristine.replace('"funcIdx":7', '"funcIdx":8'));
});
