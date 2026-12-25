// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9517 — the methods of Intl.Locale that tell what is usual where a locale is spoken. The files of test262 run in
// ./issue-8843-intl-test262.test.ts.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The answers of every method for a tag, as one text. */
const ANSWERS = `(tags) => tags.map((tag) => {
  const locale = new Intl.Locale(tag);
  const { firstDay, weekend } = locale.getWeekInfo();
  return [tag, locale.getCalendars(), locale.getCollations(), locale.getHourCycles(), locale.getNumberingSystems(),
    locale.getTextInfo().direction, firstDay + ":" + weekend].join(" ");
})`;

/** Tags and their answers, which are those of node 25 but for the collations and numbering systems of a keyword. */
const CASES: readonly (readonly [tag: string, answer: string])[] = [
  ["en", "gregory emoji,eor h12 latn ltr 7:6,7"],
  ["en-GB", "gregory emoji,eor h23 latn ltr 1:6,7"],
  ["fr-CA", "gregory emoji,eor h23 latn ltr 7:6,7"],
  ["he", "gregory,hebrew,islamic,islamic-civil,islamic-tbla emoji,eor h23 latn rtl 7:5,6"],
  ["uz-Arab", "persian,gregory,islamic,islamic-civil,islamic-tbla emoji,eor h23 latn rtl 6:4,5"],
  // The region of the keyword `rg` counts before that of the tag, and that of `sd` behind it.
  ["fa-JP-u-rg-afzzzz-sd-inka", "persian,gregory,islamic,islamic-civil,islamic-tbla emoji,eor h23 latn rtl 6:4,5"],
  ["fa-JP-u-sd-inka", "gregory,japanese emoji,eor h23 latn rtl 7:6,7"],
  ["fa-u-sd-inka", "gregory,indian emoji,eor h12 latn rtl 7:7"],
  // A keyword gives the answer itself.
  ["th-u-ca-gregory-co-phonebk-fw-tue-hc-h11-nu-thai", "gregory phonebk h11 thai ltr 2:6,7"],
];

const answersOf = (program: string, tags: readonly string[]): string[] =>
  runInNewContext(`${program}\n(${ANSWERS})`)(tags);
const LIBRARY = linkedIntlLibrary(["Locale"]);
const isCldr48 = process.versions.cldr?.startsWith("48.") ?? false;

describe("Intl.Locale", () => {
  const tags = CASES.map(([tag]) => tag);
  const expected = CASES.map(([tag, answer]) => `${tag} ${answer}`);

  it("tells what is usual for a locale", () => {
    expect(answersOf(LIBRARY, tags)).toEqual(expected);
  });

  it("knows the time zones of the region that the tag names", () => {
    const zonesOf = runInNewContext(`${LIBRARY}\n(tag) => new Intl.Locale(tag).getTimeZones()`);
    expect(zonesOf("en")).toBe(undefined);
    expect(zonesOf("und-ES").join()).toBe("Africa/Ceuta,Atlantic/Canary,Europe/Madrid");
    expect(zonesOf("ar-PS").join()).toBe("Asia/Gaza,Asia/Hebron");
    expect(zonesOf("und-ZZ").length).toBe(0);
  });

  it.runIf(isCldr48)(
    "has the calendars, hours, weeks and directions of node for every locale and region of CLDR",
    () => {
      const { availableLocales, regions } = JSON.parse(
        readFileSync(new URL("../assets/intl/generated/locale-data.json", import.meta.url), "utf8"),
      );
      const all = [
        ...availableLocales,
        ...Object.keys(regions.firstDay).flatMap((region) => [`en-${region}`, `und-${region}`]),
      ];
      // The library has the collator and the numbers of English alone (#9333).
      const comparable = (answer: string) => answer.split(" ").filter((_, index) => index !== 2 && index !== 4);
      const node = answersOf("", all);
      const own = answersOf(LIBRARY, all);
      expect(all.length).toBeGreaterThan(1000);
      // Node takes the twelve hours of the United States for the whole world, CLDR 24.
      expect(all.filter((_, index) => comparable(own[index]!).join() !== comparable(node[index]!).join())).toEqual([
        "und-001",
      ]);
    },
  );

  it("has the same answers compiled, standalone on the Prepared path", async () => {
    const program = `console.log((${ANSWERS})(${JSON.stringify(tags)}).join("\\n"));
console.log(new Intl.Locale("und-ES").getTimeZones().join());`;
    expect(await printedWithoutAborts(program, runnerOptions())).toEqual([
      ...expected,
      "Africa/Ceuta,Atlantic/Canary,Europe/Madrid",
    ]);
  }, 480_000);
});
