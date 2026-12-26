// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9615 — DateTimeFormat in other calendars than the Gregorian. The files of test262 run in ./issue-8873-intl-objects.test.ts.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { MultiTypedAST } from "../src/checker/index.js";
import { intlLibrary } from "../src/compiler/intl-library.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The library that the program `code` gets. */
function libraryOf(code: string): string {
  const source = ts.createSourceFile("test.ts", code, ts.ScriptTarget.Latest, true);
  return intlLibrary({ sourceFiles: [source] } as unknown as MultiTypedAST, []).text.replace("export {};", "");
}
const dateIn = (locale: string, dateStyle: string, date: string): string =>
  `new Intl.DateTimeFormat("${locale}", { dateStyle: "${dateStyle}", timeZone: "UTC" }).format(${Date.parse(date)})`;

describe("a date", () => {
  it.each([
    ["en-u-ca-hebrew", "long", "2024-02-20", "11 Adar I 5784"],
    ["ja-u-ca-japanese", "long", "2024-02-20", "令和6年2月20日"],
    ["ja-u-ca-japanese", "full", "1989-01-07", "昭和64年1月7日土曜日"],
    ["en-u-ca-islamic-umalqura", "full", "2024-03-11", "Monday, Ramadan 1, 1445 AH"],
    ["ar-u-ca-islamic-civil", "medium", "2024-03-11", "1 رمضان 1445 هـ"],
    ["en-u-ca-chinese", "long", "1987-07-26", "Sixth Monthbis 1, 1987(ding-mao)"],
    ["en-u-ca-ethiopic", "long", "2024-09-11", "Meskerem 1, 2017 AM"],
    ["fr-u-ca-persian", "long", "2024-03-20", "1 farvardin 1403 A. P."],
    ["en-u-ca-roc", "medium", "1911-12-31", "Dec 31, 1 B.R.O.C."],
    ["th", "long", "2024-02-20", "20 กุมภาพันธ์ 2567"],
  ])("in %s, %s, %s", (locale, style, date, expected) => {
    const code = dateIn(locale, style, date);
    expect(runInNewContext(`${libraryOf(code)}\n${code}`, {})).toBe(expected);
  });

  it("is the same in a compiled program", { timeout: 240_000 }, () =>
    agreesWithNode(
      `var out = ${dateIn("en-u-ca-hebrew", "long", "2024-02-20")};`,
      false,
      runnerOptions(),
      () => "11 Adar I 5784",
    ),
  );
});

it("only a program that names a calendar gets the others", () => {
  const plain = libraryOf(`new Intl.DateTimeFormat("en").format()`).length;
  expect(libraryOf(`new Intl.DateTimeFormat("en", { calendar: "gregory" }).format()`).length).toBe(plain);
  expect(libraryOf(`new Intl.DateTimeFormat("en", { calendar: "Coptic" }).format()`).length).toBeGreaterThan(
    plain + 20_000,
  );
});
