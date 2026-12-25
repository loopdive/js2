// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9594 — toLocaleString, localeCompare and their kin answer as the objects of Intl do, in a program that has one of these or
// calls such a method with a locale. A compiled program is in ./issue-9594-compiled-locale-methods.test.ts, because a test
// worker has not the memory for both.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { intlLibrary } from "../src/compiler/intl-library.js";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { temporalGlobalLibrary } from "./helpers/temporal-library.js";
import { failingFiles } from "./helpers/temporal-test262.js";

const SLOW = 600_000;
const supplyOf = (code: string, fileName = "test.js") =>
  intlLibrary(analyzeMultiSource({ [fileName]: code }, fileName, undefined, { allowJs: true }), []);
/** The prototypes whose methods the library for `code` replaces. */
function replaced(code: string, fileName?: string): string {
  const added = supplyOf(code, fileName).text.matchAll(/^definePrototype\((Number|BigInt|Array|Date|String), /gm);
  return [...new Set([...added].map(([, type]) => type))].join();
}

describe("a program gets the library for a call with a locale", () => {
  it.each([
    [`n.toLocaleString("de")`, "toLocaleString"],
    [`a.localeCompare(b, undefined, { numeric: true })`, "localeCompare"],
    [`s.toLocaleUpperCase("tr") + d.toLocaleDateString(tags)`, "toLocaleUpperCase,toLocaleDateString"],
    [`n.toLocaleString() + a.localeCompare(b) + s.toLocaleLowerCase(undefined)`, ""],
    [`Number.prototype.toLocaleString.call(n) + toLocaleString("de")`, ""],
  ])("%s", (code, methods) => expect(supplyOf(code).library.members.join()).toBe(methods));
});

describe("the methods a program gets", () => {
  it.each([
    [`typeof Intl; n.toLocaleString()`, ""],
    [`Intl.ListFormat; f(n.toLocaleString)`, "Number,BigInt,Array,Date"],
    [`Intl.ListFormat`, ""],
    [`a.localeCompare(b, "de"); n.toLocaleString()`, "String"],
    [`d.toLocaleTimeString("de")`, "Date"],
  ])("%s", (code, types) => expect(replaced(code)).toBe(types));

  it("follows the types of TypeScript", () => {
    expect(replaced(`declare const n: number; n.toLocaleString("de")`, "test.ts")).toBe("Number,BigInt");
    expect(replaced(`declare const d: Date; d.toLocaleString("de")`, "test.ts")).toBe("Date");
    expect(replaced(`declare const x: object; x.toLocaleString("de")`, "test.ts")).toBe("Number,BigInt,Array,Date");
    expect(replaced(`var n = 1; n.toLocaleString("de")`)).toBe("Number,BigInt,Array,Date");
  });
});

describe("test262 in node", () => {
  const library = `{ ${temporalGlobalLibrary()} }\n${linkedIntlLibrary()}`;
  /** Temporal's files that need another calendar than the Gregorian in DateTimeFormat (#9333, step 3). */
  const CALENDARS = /calendar-mismatch|dateStyle\.js/;
  /** They need a named time zone in Temporal (#9527). */
  const TIME_ZONES = / is not an available time zone/;
  const temporal = [
    "Duration",
    "Instant",
    "PlainDate",
    "PlainDateTime",
    "PlainMonthDay",
    "PlainTime",
    "PlainYearMonth",
    "ZonedDateTime",
  ].map((type) => `Temporal/${type}/prototype/toLocaleString`);
  it.each(["Array", "BigInt", "Date", "Number", "String", "TypedArray", ...temporal])(
    "%s",
    (name) => {
      const { count, failures } = failingFiles(library, new URL(`../test262/test/intl402/${name}/`, import.meta.url));
      expect(count).toBeGreaterThan(0);
      const unknown = Object.entries(failures).filter(
        ([file, text]) => !CALENDARS.test(file) && !TIME_ZONES.test(text),
      );
      expect(unknown).toEqual([]);
    },
    SLOW,
  );
});

describe("the letters of a language with rules of its own", () => {
  const answer = (code: string): unknown => runInNewContext(`${linkedIntlLibrary(["String.prototype.case"])}\n${code}`);
  it.each([
    [`"Iİ I\\u0307 ΑΣ".toLocaleLowerCase("tr")`, "ıi i ας"],
    [`"iı".toLocaleUpperCase("az-Latn")`, "İI"],
    [`"I\\u0300 J\\u0301 Ĩ I".toLocaleLowerCase("lt")`, "i\u0307\u0300 j\u0307\u0301 i\u0307\u0303 i"],
    [`"i\\u0307\\u0300 a\\u0307".toLocaleUpperCase("lt")`, "I\u0300 A\u0307"],
    [`"iI".toLocaleUpperCase("trv") + "I".toLocaleLowerCase(["de", "tr"])`, "IIi"],
  ])("%s", (code, expected) => expect(answer(code)).toBe(expected));
});
