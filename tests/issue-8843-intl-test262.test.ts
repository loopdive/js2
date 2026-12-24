// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the test262 files of the Intl library in node: they check the library, not the compiler.
import { describe, expect, it } from "vitest";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { failingFiles } from "./helpers/temporal-test262.js";

const LIBRARY = linkedIntlLibrary();
const inDirectory = (name: string) =>
  failingFiles(LIBRARY, new URL(`../test262/test/intl402/${name}/`, import.meta.url));

describe("the files of test262 in node", () => {
  it("pass for the functions of Intl, but for those that need a type of a later part", () => {
    const { count, failures } = inDirectory("Intl");
    expect(count).toBeGreaterThan(60);
    expect(Object.keys(failures).filter((file) => !/-accepted-by-/.test(file))).toEqual([
      // Every calendar and zone in the list must work in Intl.DateTimeFormat, which does not exist yet.
      "supportedValuesOf/calendars-required-by-intl-era-monthcode.js",
      "supportedValuesOf/timeZones-include-non-continental.js",
    ]);
  });

  it("pass for Intl.Locale, but for the methods of Intl.Locale-info", () => {
    const { count, failures } = inDirectory("Locale");
    expect(count).toBeGreaterThan(160);
    expect(Object.keys(failures).filter((file) => !/^prototype\/get[A-Z]/.test(file))).toEqual([
      // Needs $262.createRealm.
      "proto-from-ctor-realm.js",
      // `aae` is one of the languages whose likely subtags the library leaves out (scripts/generate-intl-stdlib-data.mjs).
      "prototype/minimize/removing-likely-subtags-first-adds-likely-subtags.js",
    ]);
  });
});
