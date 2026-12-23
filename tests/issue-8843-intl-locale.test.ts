// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8843 — the Intl library, first part: Intl.getCanonicalLocales, Intl.Locale and Intl.supportedValuesOf. One table of cases,
// for the library in node, for the Intl of node, and for the library compiled.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { builtInUses } from "./helpers/built-in-trace.js";
import { ANSWERS_SCRIPT, EXPECTED, namedAnswers } from "./helpers/intl-answer-table.js";
import { INTL_MODULES, linkedIntlLibrary } from "./helpers/intl-library.js";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { builtInPlaces } from "./helpers/temporal-built-in-scan.js";
import { REPLACEMENT } from "./helpers/temporal-replaced-built-ins.js";

const SLOW = 480_000;
const LIBRARY = linkedIntlLibrary();
const isCldr48 = process.versions.cldr?.startsWith("48.") ?? false;

/** What the Intl of node 25 answers in another way. */
const NODE_ANSWERS: Record<string, RegExp> = {
  // It has no `variants`, neither the property nor the option.
  '["SR-ME-fonipa-u-attr-kn-t-it-x-y"]': / ME - - /,
  '["de-Latn-DE-1996", { language: "iw", script: "hebr", region: "il", variants: "FONIPA-1994" }]': /^he-Hebr-IL-1996 /,
  '["en", { variants: "" }]': /^en /,
  '["en", { variants: "fonipa-" }]': /^en /,
  '["en", { variants: "fonipa-fonipa" }]': /^en /,
  // A keyword without a value: ECMA-402 gives the empty text (MakeLocaleRecord).
  '["en-u-ca-kf-kn"]': / en en - - - true - - - {2}true -$/,
};

/** The answers of `program`, which leaves the namespace object in the global `Intl`. */
function answersOf(program: string): Record<string, string | undefined> {
  return namedAnswers(runInNewContext(`${program}\n${ANSWERS_SCRIPT}\nanswers(Intl);`));
}

describe("the table", () => {
  it("has the answers of the library, also after the program replaced built-ins", () => {
    expect(answersOf(LIBRARY)).toEqual(EXPECTED);
    const replaced = `${LIBRARY}\n${ANSWERS_SCRIPT}\n${REPLACEMENT}\nanswers(Intl);`;
    expect(namedAnswers(runInNewContext(replaced))).toEqual(EXPECTED);
  });

  it.runIf(isCldr48)("has the answers of node, but for the ones that are named", () => {
    const answers = answersOf("");
    for (const [name, answer] of Object.entries(NODE_ANSWERS)) {
      expect(answers[name]).toMatch(answer);
      answers[name] = EXPECTED[name];
    }
    expect(answers).toEqual(EXPECTED);
  });
});

describe("the data", () => {
  it("is what the generator writes", () => {
    const script = fileURLToPath(new URL("../scripts/generate-intl-stdlib-data.mjs", import.meta.url));
    expect(spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" }).stderr).toBe("");
  });

  // Not the shortest tag of one without a language: node leaves some of them as they are (und-CW), against test262 (pap).
  it.runIf(isCldr48)("gives the tags of node for every alias and every likely subtag", () => {
    const data = readFileSync(new URL("../src/stdlib/intl/locale-data.ts", import.meta.url), "utf8");
    const keys = (table: string) =>
      new RegExp(`${table} =\\s*"(.*)"`)
        .exec(data)![1]!
        .replace(/=[^;]*;/g, "")
        .split(",")
        .filter(Boolean);
    const tags = [
      ...keys("LANGUAGE_ALIASES"),
      ...keys("SUBTAG_ALIASES").map((subtag) => `und-${subtag}`),
      ...keys("SUBTAG_ALIASES").map((subtag) => `sr-${subtag}`),
      ...keys("FIELD_ALIASES").map((field) => (/^[a-z]\d/.test(field) ? `en-t-${field}` : `en-u-${field}`)),
      ...keys("LIKELY_SUBTAGS"),
    ];
    const describeTags = `(tags) => tags.map((tag) => {
      const locale = new Intl.Locale(tag);
      const minimized = tag.startsWith("und-") ? "" : locale.minimize();
      return tag + " " + locale + " " + locale.maximize() + " " + minimized;
    })`;
    const own = runInNewContext(`${LIBRARY}\n(${describeTags})`)(tags) as string[];
    const node = runInNewContext(`(${describeTags})`)(tags) as string[];
    expect(tags.length).toBeGreaterThan(2500);
    // CLDR 48.2 has another language for this alias than the ICU of node.
    expect(own.filter((line, index) => line !== node[index]).map((line) => line.split(" ")[0])).toEqual(["sgn-NO"]);
  });
});

describe("the rule of issue 8579", () => {
  it("holds while the library runs: it reads no built-in and no public member of its types", () => {
    const library = `(() => { ${LIBRARY}\nreturn intl; })()`;
    // Not the cases with a number for an object: its properties come from the prototypes, as the specification demands.
    const cases = `locales = locales.filter((list) => typeof list[1] !== "number");
expressions = expressions.filter((call) => !String(call).includes("(5)"));`;
    const uses = builtInUses(library, (intl) => {
      const script = `${ANSWERS_SCRIPT}\n${cases}\nanswers(intl);`;
      expect(runInContext(script, createContext({ intl })).length).toBe(Object.keys(EXPECTED).length - 2);
    });
    expect(uses).toEqual([]);
  });

  it("holds in the source: only the modules `intrinsics` name a built-in", () => {
    const files = INTL_MODULES.filter((name) => !name.endsWith("intrinsics")).map((name) =>
      fileURLToPath(new URL(`../src/stdlib/temporal/${name}.ts`, import.meta.url)),
    );
    expect(builtInPlaces(files)).toEqual([]);
  }, 60_000);
});

describe("on the standalone Prepared path", () => {
  it(
    "compiles every body and has the same answers",
    async () => {
      // A program gets `Intl` from a library with #8373. Until then the binding of the library stands in for the global.
      const program = `${LIBRARY.replace(/defineMember\(globalThis.*\n$/, "")}${ANSWERS_SCRIPT}\nconsole.log(answers(intl).join("\\n"));`;
      expect(namedAnswers(await printedWithoutAborts(program, runnerOptions()))).toEqual(EXPECTED);
    },
    SLOW,
  );
});
