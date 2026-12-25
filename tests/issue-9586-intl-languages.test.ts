// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9586 — a program with Intl gets English and the languages whose tags its strings spell. The files of test262 run in
// ./issue-8873-intl-objects.test.ts.
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import type { MultiTypedAST } from "../src/checker/index.js";
import { intlLibrary } from "../src/compiler/intl-library.js";
import { ts } from "../src/ts-api.js";
import { packText } from "../third_party/formatjs/pack-text.mjs";
import { formatjsSources } from "../third_party/formatjs/sources.mjs";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The library that the program `code` gets. */
function libraryOf(code: string): string {
  const source = ts.createSourceFile("test.ts", code, ts.ScriptTarget.Latest, true);
  return intlLibrary({ sourceFiles: [source] } as unknown as MultiTypedAST, []).text.replace("export {};", "");
}
const answer = (code: string): unknown => runInNewContext(`${libraryOf(code)}\n${code}`, {});

describe("the languages a program gets", () => {
  const supported = (tags: string) => answer(`Intl.PluralRules.supportedLocalesOf(${tags}.concat("en")).join()`);

  it.each([
    [`["de", "fr"]`, "de,fr,en"],
    [`["de-CH", "PT-pt", "zh-Hant-MO"]`, "de-CH,pt-PT,zh-Hant-MO,en"],
    [`["ja-JP-u-ca-japanese"]`, "ja-JP-u-ca-japanese,en"],
    ['["de-u-nu-" + "latn", `fr-u-nu-${"latn"}`]', "de-u-nu-latn,fr-u-nu-latn,en"],
    [`["d" + "e"]`, "en"],
    [`["tlh", "german"]`, "en"],
  ])("%s", (tags, expected) => expect(supported(tags)).toBe(expected));

  it("adds nothing for a program without a tag", () => {
    const own = libraryOf("new Intl.NumberFormat()").length;
    expect(libraryOf("new Intl.NumberFormat('en-US')").length).toBe(own);
    expect(libraryOf("new Intl.NumberFormat('de')").length).toBeGreaterThan(own + 5_000);
  });
});

describe("the data of a language", () => {
  it.each([
    [`new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(1234.5)`, "1.234,50\u00a0€"],
    [`new Intl.DateTimeFormat("fr", { dateStyle: "full", timeZone: "UTC" }).format(0)`, "jeudi 1 janvier 1970"],
    [`["z", "ä", "a"].sort(new Intl.Collator("de").compare).join()`, "a,ä,z"],
    [`["张", "李", "王"].sort(new Intl.Collator("zh").compare).join()`, "李,王,张"],
    [`["張", "李", "王"].sort(new Intl.Collator("zh-TW").compare).join()`, "王,李,張"],
    [`new Intl.PluralRules("pl").select(3) + new Intl.PluralRules("ar").select(0)`, "fewzero"],
    [`new Intl.ListFormat("ja").format(["a", "b"])`, "a、b"],
    [`new Intl.RelativeTimeFormat("es", { numeric: "auto" }).format(-1, "day")`, "ayer"],
    [`new Intl.DisplayNames("ru", { type: "region" }).of("DE")`, "Германия"],
  ])("%s", (code, expected) => expect(answer(code)).toBe(expected));

  it("is the same in a compiled program", { timeout: 240_000 }, () =>
    agreesWithNode(
      `var out = [new Intl.NumberFormat("de").format(1234.5), new Intl.PluralRules("pl").select(3)].join("|");`,
      false,
      runnerOptions(),
      () => "1.234,5|few",
    ),
  );
});

describe("a packed text", () => {
  it.each([
    ["aaaaaaa"],
    ["ab".repeat(9)],
    [""],
    ["𠀀x𠀀x𠀀x𠀀x"],
    [JSON.stringify({ a: [1, 2, 1, 2, 1, 2], b: "Ä\n" })],
  ])("%s comes back", async (text) => {
    const { outputFiles } = await build({
      stdin: { contents: "export * from '#packages/ecma402-abstract/packed.js'", resolveDir: process.cwd() },
      bundle: true,
      write: false,
      format: "iife",
      globalName: "packed",
      plugins: [formatjsSources],
    });
    const unpacked = runInNewContext(`${outputFiles[0]!.text}\npacked.unpackText(${JSON.stringify(packText(text))})`);
    expect(unpacked).toBe(text);
  });

  it("cannot hold the characters that stand for the pairs", () => expect(() => packText("\ue000")).toThrow("private"));
});
