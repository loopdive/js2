// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9519 — Intl.Segmenter. The files of test262 run in ./issue-8873-intl-objects.test.ts; most only ask that the segments
// give the text again. So the breaks are compared with those of node here.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { linkedIntlLibrary } from "./helpers/intl-library.js";
import { printedWithoutAborts, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** The segments of each text, with a star behind each that is like a word. */
const SEGMENTS = `(granularity, texts) => {
  const segmenter = new Intl.Segmenter("en", { granularity });
  return texts.map((text) => {
    let line = "";
    for (const { segment, isWordLike } of segmenter.segment(text)) line += "|" + segment + (isWordLike ? "*" : "");
    return line;
  });
}`;
type Segments = (granularity: string, texts: readonly string[]) => string[];

/** `U+0061 U+0301`, because the texts have marks and controls that a report does not show. */
const visible = (text: string) =>
  [...text].map((c) => `U+${c.codePointAt(0)!.toString(16).padStart(4, "0")}`).join(" ");

/** Characters that rules join or separate, and some of every class. */
const JOINING = [
  ..."aAb1 .,:;'\"!?_()\r\n\u200d\u0301\u05d0\u30a2\u00e9\u{1f469}\u{1f3fd}\u{1f1e9}\u0915\u094d\u0937\u00ad\u2028",
];
/**
 * Without what node decides in another way: words of Thai, Lao, Burmese, Khmer and their neighbours come from its dictionaries, and
 * Hangul and Katakana beside other letters, the marks for a repeated character (U+3005) and radicals too.
 */
const RANGES = [
  [0, 0x250, 1],
  [0x250, 0xe00, 7],
  [0xf00, 0x1000, 7],
  [0x10a0, 0x1780, 7],
  [0x1800, 0x1950, 7],
  [0x1b00, 0x2e80, 7],
  [0x3006, 0x303b, 5],
  [0x303c, 0x30a0, 5],
  [0x4e00, 0x9fff, 2000],
  [0xfe00, 0xff61, 7],
  [0xffe0, 0xffff, 7],
  [0x10000, 0x11700, 61],
  [0x1f1e6, 0x1f200, 1],
  [0x1f3f0, 0x1f600, 5],
] as const;

/** `count` texts of up to eight characters, the same in every run. */
function sampleTexts(count: number): string[] {
  const others = RANGES.flatMap(([first, end, step]) =>
    Array.from({ length: Math.ceil((end - first) / step) }, (_, index) => String.fromCodePoint(first + index * step)),
  );
  let state = 1;
  // Xorshift.
  const below = (limit: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
  const character = () => (below(2) ? JOINING[below(JOINING.length)]! : others[below(others.length)]!);
  return Array.from({ length: count }, () => Array.from({ length: 1 + below(8) }, character).join(""));
}

const LIBRARY = linkedIntlLibrary(["Segmenter"]);
const own: Segments = runInNewContext(`${LIBRARY}\n(${SEGMENTS})`);
const isUnicode17 = process.versions.unicode === "17.0";

const CASES: readonly (readonly [granularity: string, text: string, answer: string])[] = [
  [
    "grapheme",
    "e\u0301\u{1f469}\u{1f3fd}\u200d\u{1f4bb}\r\n\u{1f1e9}\u{1f1ea}\u{1f1eb}",
    "|e\u0301|\u{1f469}\u{1f3fd}\u200d\u{1f4bb}|\r\n|\u{1f1e9}\u{1f1ea}|\u{1f1eb}",
  ],
  ["grapheme", "\u0915\u094d\u0937\ud55c\u1112\u1161\u11ab", "|\u0915\u094d\u0937|\ud55c|\u1112\u1161\u11ab"],
  ["grapheme", "\u094d\u0915a", "|\u094d|\u0915|a"],
  ["word", "Can't pay $3.50, o.k.?  No_1", "|Can't*| |pay*| |$|3.50*|,| |o.k*|.|?|  |No_1*"],
  ["word", "\u5929\u6c17\u30ab\u30ca", "|\u5929*|\u6c17*|\u30ab\u30ca*"],
  ["sentence", "Hi! (Is it?) Version 2.0 is e.g. good. Yes", "|Hi! |(Is it?) |Version 2.0 is e.g. good. |Yes"],
];

describe("Intl.Segmenter", () => {
  it.each(CASES)("%s: %j", (granularity, text, answer) => expect(own(granularity, [text])).toEqual([answer]));

  it.runIf(isUnicode17).each(["grapheme", "word", "sentence"])(
    "has the breaks of node for texts of all classes: %s",
    (granularity) => {
      const texts = sampleTexts(20_000);
      const node: Segments = runInNewContext(`(${SEGMENTS})`);
      // Not compared: whether a segment is like a word. Node says no for some words that end in a mark.
      const breaks = (segments: Segments) => segments(granularity, texts).map((line) => line.replaceAll("*", ""));
      const answers = breaks(node);
      const different = breaks(own).flatMap((answer, index) =>
        answer === answers[index] ? [] : [visible(texts[index]!)],
      );
      expect(different).toEqual([]);
    },
    60_000,
  );

  it("has the same answers compiled, standalone on the Prepared path", async () => {
    const prints = CASES.map(([granularity, text]) => {
      const list = JSON.stringify([granularity, [text]]).slice(1, -1);
      return `console.log(JSON.stringify(segments(${list})[0]));`;
    });
    const program = `const segments = ${SEGMENTS};
${prints.join("\n")}
const found = new Intl.Segmenter("de-AT", { granularity: "word" });
console.log(found.resolvedOptions().locale, found.segment("ein Wort").containing(5).segment, found.segment("").containing(0));`;
    expect(await printedWithoutAborts(program, runnerOptions())).toEqual([
      ...CASES.map(([, , answer]) => JSON.stringify(answer)),
      "de Wort undefined",
    ]);
  }, 480_000);
});
