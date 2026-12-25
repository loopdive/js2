// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9492) The `i` flag of a RegExp that is made at run time, for characters outside ASCII. */
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;

/** What `pattern` finds in `texts`, with the pattern put together where the compiler cannot see it. */
const finds = (rows: readonly (readonly [pattern: string, flags: string, ...texts: string[]])[]) => `
function find(pattern, flags, text) {
  var found = new RegExp(pattern, flags).exec(text);
  return found === null ? "-" : found.index + ":" + found[0];
}
var out = [${rows.flatMap(([pattern, flags, ...texts]) => texts.map((text) => `find(${[pattern, flags, text].map((s) => JSON.stringify(s)).join(", ")})`)).join(",\n")}].join("|");`;

/** Every character with case, as `\\u` escapes of its UTF-16 units. */
const cased = (lastCodePoint: number): string[] =>
  Array.from({ length: lastCodePoint + 1 }, (_, code) => String.fromCodePoint(code)).filter(
    (text) => text.toLowerCase() !== text || text.toUpperCase() !== text,
  );

/** For each of `texts` as a pattern: where it occurs in all of them together, folded into one number. */
const everyPair = (texts: readonly string[], flags: string) => `
var texts = ${JSON.stringify(texts)}, all = texts.join(""), hash = 0, found = 0;
for (var i = 0; i < texts.length; i++) {
  var pattern = new RegExp(texts[i], "g${flags}"), match;
  while ((match = pattern.exec(all)) !== null) {
    hash = (hash * 31 + match.index * 7 + i) % 1000000007;
    found++;
  }
}
var out = found + ":" + hash;`;

describe("#9492 the flag i of a RegExp made at run time", () => {
  it.each([
    [
      "letters",
      finds([
        ["ä", "i", "Ä", "ä", "a", "A"],
        ["σ", "i", "Σ", "ς", "σ"],
        ["привет", "i", "ПРИВЕТ, мир", "Привет"],
        ["K", "i", "k", "\u212a", "K"],
        ["s", "i", "S", "\u017f"],
        ["\u212a", "i", "k", "\u212a"],
        ["ß", "i", "ß", "ẞ", "SS"],
        ["中", "i", "中", "文"],
        ["1_ä?", "i", "1_Ä", "1_"],
        ["\\u00e4\\xe4\\344", "i", "ÄäÄ"],
        ["ä{3}|ö{2,}", "i", "äÄä", "ÖöÖ"],
        ["[😀ä]", "i", "Ä", "\ud83d"],
      ]),
    ],
    [
      "sets of characters",
      finds([
        ["[à-ý]+", "i", "ÀÉÝ÷", "×à", "abc"],
        ["[^à-ý]+", "i", "ÀÉb×Ý"],
        ["[\u0100-\u017f]+", "i", "\u0100\u0101\u017fs", "S"],
        ["[\u0101]", "i", "\u0100", "\u0102"],
        ["[\u0102-\u0104]+", "i", "\u0101\u0102\u0103\u0104\u0105\u0106"],
        ["[a-z\\u00A0-\\u05FF]+", "i", "1ÄÖÜ Straße ΑΒΓ", "\u0600"],
        ["[\\u0600-\\u06FF\\/]{1,4}(\\s*?[\\u0600-\\u06FF]{1,3}){1,2}", "i", "\u0627\u0644 \u0627"],
        ["[\\0-\\uffff]", "i", "\u017f"],
        ["[\\w-ä]+", "i", "Ä-k\u212a"],
      ]),
    ],
    [
      "code points",
      finds([
        ["ä", "iu", "Ä"],
        ["K", "iu", "\u212a", "k"],
        ["ß", "iu", "ẞ", "SS"],
        ["ω", "iu", "\u2126", "Ω"],
        ["𐐀", "iu", "𐐨", "𐐩", "\ud801"],
        ["[𐐀-𐐂]+", "iu", "𐐨𐐩𐐪𐐫"],
        ["[^𐐀-𐐂]+", "iu", "𐐨𐐫𐐁"],
        ["[\u017f]", "iu", "s", "S"],
        ["(?<=𐐀)x", "iu", "𐐨x"],
        ["[ä--b]", "iv", "Ä", "b"],
        ["[[ä-ü]&&[Ö]]", "iv", "ö", "ä"],
        ["\\ud801", "iu", "\ud801", "𐐀"],
      ]),
    ],
    [
      "parts of a pattern",
      finds([
        ["ä(?i:ö)", "", "äÖ", "ÄÖ"],
        ["ä(?-i:ö)", "i", "Äö", "ÄÖ"],
        ["(?<!ä)b", "i", "Äb", "öB"],
        ["(?=Ä)ä.", "i", "äx"],
        ["é|ü|k", "i", "Ü", "É", "K"],
      ]),
    ],
    ["every pair of code units", everyPair(cased(0xffff), "i")],
    ["every pair of code points", everyPair(cased(0x1ffff), "iu")],
  ])(
    "agrees with Node: %s",
    async (_, source) => {
      for (const lane of ["wasmgc", "linear"] as const)
        await agreesWithNode(source, true, { ...runnerOptions(), ...laneOptions(lane) }, freshRealmOut);
    },
    SLOW,
  );

  it(
    "compares a backreference by ASCII letters, and refuses one that would need more",
    async () => {
      await agreesWithNode(
        finds([
          ["(k|é)\\1", "", "kk", "éé"],
          ["(k)\\1", "i", "kK"],
        ]),
      );
      const refused = finds([["(k|é)\\1", "i", "Éé"]]);
      await abortsAtRunTime(refused, runnerOptions(), "RegExp pattern outside the run-time compiler", freshRealmOut);
    },
    SLOW,
  );
});
