// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the calendars of Temporal: known dates, dates far from the published years, and a program that changed the
// prototypes.
import { describe, expect, it } from "vitest";
import "../src/stdlib/temporal/duration.js";
import { PlainDate } from "../src/stdlib/temporal/plain-date.js";
import { builtInUses } from "./helpers/built-in-trace.js";
import { linkedTemporalLibrary } from "./helpers/temporal-library.js";

/** 2024-02-10, the first day of a Chinese and a Korean year, in each calendar. Not taken from the library: ICU 78 agrees. */
const NEW_YEAR = [
  ["gregory", 2024, "M02", 10, "ce", 2024],
  ["japanese", 2024, "M02", 10, "reiwa", 6],
  ["buddhist", 2567, "M02", 10, "be", 2567],
  ["roc", 113, "M02", 10, "roc", 113],
  ["coptic", 1740, "M06", 2, "am", 1740],
  ["ethiopic", 2016, "M06", 2, "am", 2016],
  ["ethioaa", 7516, "M06", 2, "aa", 7516],
  ["indian", 1945, "M11", 21, "shaka", 1945],
  ["persian", 1402, "M11", 21, "ap", 1402],
  ["hebrew", 5784, "M05L", 1, "am", 5784],
  ["islamic-civil", 1445, "M07", 30, "ah", 1445],
  ["islamic-tbla", 1445, "M08", 1, "ah", 1445],
  ["islamic-umalqura", 1445, "M07", 29, "ah", 1445],
  ["chinese", 2024, "M01", 1, undefined, undefined],
  ["dangi", 2024, "M01", 1, undefined, undefined],
] as const;

const CALENDARS = NEW_YEAR.map(([calendar]) => calendar);

describe("a date", () => {
  it.each(NEW_YEAR)("has its fields in %s", (calendar, ...fields) => {
    const date = new PlainDate(2024, 2, 10, calendar);
    expect([date.year, date.monthCode, date.day, date.era, date.eraYear]).toEqual(fields);
  });

  it.each(CALENDARS)("comes back from its fields and its differences in %s", (calendar) => {
    const start = new PlainDate(2024, 2, 10, calendar);
    for (const days of [-90000000, -700001, -20000, -31, 0, 29, 400, 20000, 700001, 90000000]) {
      const date = start.add({ days });
      const { year, monthCode, month, day } = date;
      expect(String(PlainDate.from({ calendar, year, monthCode, day }))).toBe(String(date));
      expect(String(PlainDate.from({ calendar, year, month, day }))).toBe(String(date));
      expect(String(start.add(start.until(date, { largestUnit: "year" })))).toBe(String(date));
    }
  });
});

describe("the running calendars", () => {
  it("read no built-in", () => {
    const library = `(() => { ${linkedTemporalLibrary()}\nreturn Temporal; })()`;
    const uses = builtInUses(library, ({ PlainDate: Day }) => {
      for (const calendar of CALENDARS) {
        for (const year of [-5000, 2023, 9000]) {
          const date = new Day(year, 2, 10, calendar);
          const { era, eraYear, monthCode, month, day } = date;
          expect(date.with({ day }).until(date.add({ years: 1, months: 14 }), { largestUnit: "year" }).sign).toBe(1);
          if (era !== undefined)
            expect(Day.from({ calendar, era, eraYear, monthCode, month, day }).equals(date)).toBe(true);
          expect(date.toPlainMonthDay().monthCode).toBe(monthCode);
        }
      }
    });
    expect(uses).toEqual([]);
  });
});
