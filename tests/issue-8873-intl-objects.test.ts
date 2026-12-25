// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8873 — a program that names `Intl` gets `src/stdlib/intl` and `third_party/formatjs`, with the constructors that it uses.
// The files of test262 run in node, so they check the library. The compiled programs are in
// ./issue-8873-compiled-*.test.ts, each in a file of its own: with all objects the compiler needs more memory than a test
// worker has.
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import { INTL_MEMBERS, intlLibrary } from "../src/compiler/intl-library.js";
import type { MultiTypedAST } from "../src/checker/index.js";
import { ts } from "../src/ts-api.js";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { failingFiles } from "./helpers/temporal-test262.js";

const SLOW = 600_000;

it("ships the library as its modules are", () => {
  execFileSync(process.execPath, ["scripts/build-intl-library.mjs", "--check"], { stdio: "pipe" });
});

describe("the members a program gets", () => {
  /** The constructors in the library for `code`. */
  function members(code: string, dynamicCode: readonly string[] = []): string {
    const source = ts.createSourceFile("test.ts", code, ts.ScriptTarget.Latest, true);
    const { text } = intlLibrary({ sourceFiles: [source] } as unknown as MultiTypedAST, dynamicCode);
    const added = [...text.matchAll(/^(?:defineType\("(\w+)"|defineMember\(intl, "(supportedValuesOf)")/gm)];
    return added.map(([, type, method]) => type ?? method).join();
  }
  const every = [...INTL_MEMBERS].sort().join();

  it.each([
    ["typeof Intl", ""],
    ["Intl.getCanonicalLocales('en')", ""],
    ["let format: Intl.NumberFormat; Intl.Collator", "Collator"],
    ["new Intl.ListFormat('en')", "ListFormat"],
    ["globalThis.Intl.PluralRules", "PluralRules"],
    ["Intl['Locale']", "Locale"],
    ["const { Collator, Locale: L } = Intl", "Collator,Locale"],
  ])("%s", (code, expected) => expect(members(code).split(",").sort().join()).toBe(expected));

  it.each([
    "const intl = Intl",
    "Intl[name]",
    "const { ...rest } = Intl",
    "globalThis['Intl']",
    "const { [key]: C } = Intl",
  ])("%s: all", (code) => expect(members(code).split(",").sort().join()).toBe(every));

  it("counts the code that the program runs from a text", () => {
    expect(members("eval('Intl.Collator')", ["Intl.Collator"])).toBe("Collator");
  });
});

/** Files that need another language, another calendar, Temporal or a second realm. */
const LATER =
  /emporal|calendar|related-year|lunisolar|proto-from-ctor-realm|locales-(valid|specific)|(es-es|pl-pl|pt-PT|de-DE|en-IN|ja-JP|ko-KR|zh-TW)/;
const OTHER_LATER: Record<string, readonly string[]> = {
  Collator: ["ignorePunctuation-default", "resolved-collation-unicode-extensions-and-options", "usage-de"],
  // The first compares with the Date of node, `to-…` needs Temporal, and the others need other languages and calendars.
  DateTimeFormat: [
    "date-time-options",
    "to-datetime-formattable-with-different-arg-kinds",
    "era",
    "hourCycle-default",
    "hourCycle-timeStyle",
    "hourCycle",
  ],
  PluralRules: ["plural-categories-order", "notation"],
};

describe("test262 in node, with English as the only language", () => {
  it.each([
    ["Collator", 65],
    ["DateTimeFormat", 244],
    ["DisplayNames", 57],
    ["DurationFormat", 110],
    ["ListFormat", 81],
    ["NumberFormat", 249],
    ["PluralRules", 53],
    ["RelativeTimeFormat", 80],
  ])(
    "%s",
    (name, files) => {
      const directory = new URL(`../test262/test/intl402/${name}/`, import.meta.url);
      const { count, failures } = failingFiles(linkedIntlLibrary(), directory);
      expect(count).toBeGreaterThanOrEqual(files);
      const isLater = (file: string) => LATER.test(file) || OTHER_LATER[name]?.includes(basename(file, ".js"));
      expect(Object.entries(failures).filter(([file]) => !isLater(file))).toEqual([]);
    },
    SLOW,
  );
});

it(
  "leaves the keys of Intl to the programs that name it",
  async () =>
    agreesWithNode(
      `var o = {};
var out = ["format" in o, "compare" in o, "resolvedOptions" in o, "supportedLocalesOf" in o, typeof o.format].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);
