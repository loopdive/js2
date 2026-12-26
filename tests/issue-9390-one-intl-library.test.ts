// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9390 — the test262 runner compiles Temporal and Intl as one library, and a library that a caller brings takes the
// place of the compiler's own.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { wholeRealmLibraries } from "../scripts/test262-whole-library.mjs";
import { INTL_OTHER_LOCALES, wholeIntlLibraryText } from "../src/compiler/intl-library.js";
import { TEMPORAL_LIBRARY } from "../src/compiler/temporal-library.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("the library of a run with compiled libraries", () => {
  const evaluated = async (code: string) => {
    const [{ library, text }] = await wholeRealmLibraries({ TEMPORAL_LIBRARY, wholeIntlLibraryText });
    expect(library.globals).toEqual(["Temporal", "Intl"]);
    return runInNewContext(`${text.replace(/export \{\};\s*$/, "")}\n${code}`);
  };

  it("has both objects, though their texts declare the same names", async () => {
    const both = "[new Temporal.PlainDate(2020, 1, 2).toString(), new Intl.NumberFormat('en').format(1234.5)].join()";
    expect(await evaluated(both)).toBe("2020-01-02,1,234.5");
  });

  it("(#9586) has every language", async () => {
    const tags = JSON.stringify([...INTL_OTHER_LOCALES]);
    expect(
      await evaluated(`${tags}.filter((tag) => Intl.NumberFormat.supportedLocalesOf(tag).length === 0).join()`),
    ).toBe("");
  });

  it("(#9594) writes a date of Temporal and a number in a language", async () => {
    const texts = "[new Temporal.PlainDate(2020, 1, 2).toLocaleString('de'), (1234.5).toLocaleString('de')].join()";
    expect(await evaluated(texts)).toBe("2.1.2020,1.234,5");
  });

  it("(#9615) writes a date in another calendar", async () => {
    const options = `{ calendar: "japanese", dateStyle: "long", timeZone: "UTC" }`;
    expect(await evaluated(`new Intl.DateTimeFormat("en", ${options}).format(1e12)`)).toBe("September 9, 13 Heisei");
  });

  it("formats a range in the calendar iso8601 with that calendar's intervals", async () => {
    const options = `{ calendar: "iso8601", timeZone: "UTC", weekday: "long", hour: "2-digit", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit" }`;
    const range = `new Intl.DateTimeFormat("en", ${options}).formatRange(1e12, 1e12 + 36e5)`;
    expect(await evaluated(range)).toBe("2001-09-09, Sunday 01–02");
  });
});

it.each([
  ["names Intl", "if (Intl.own !== 1 || Intl.NumberFormat) throw 1;"],
  ["(#9594) only calls a method with a locale", 'if ("a".localeCompare("b", "de") !== 42) throw 1;'],
])(
  "a program that %s takes a library with that global in place of the compiler's own",
  async (_what, program) => {
    const text = `Object.defineProperty(globalThis, "Intl", { value: { own: 1 }, configurable: true });
String.prototype.localeCompare = function () { return 42; };\nexport {};\n`;
    const library = { name: "other", globals: ["Intl"], members: [] };
    const supplied = { ...runnerOptions(), realmLibraries: [{ library, kind: "source" as const, text }] };
    const { binary, errors } = await compile(program, supplied);
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
    (exports.__module_init as (() => void) | undefined)?.();
  },
  120_000,
);
