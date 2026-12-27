// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10197) A search skips by a window of a pattern also where the pattern begins with something that fits most units.
import { describe, expect, it } from "vitest";
import { compileRegExpLiteralTable } from "../src/regexp-compiler/literal-table.js";
import { directPatternSteps, searchWindow } from "../src/runtime/wasmgc/values/regexp-direct/program-flow.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";

const windowOf = (pattern: string) => {
  const table = compileRegExpLiteralTable([{ pattern, flags: "" }]);
  if (table.kind !== "compiled") throw new Error(`/${pattern}/ is not compiled`);
  return searchWindow(directPatternSteps(table.rows[0]!.program)!);
};

/** Numbers below `limit`, the same in every run. */
function numbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % limit;
  };
}

const LEADS = [
  "(^|[^\\\\])",
  "[^x]",
  ".",
  "[^]{3}",
  "(?:.|ab)",
  "\\w?",
  "(?:[^a]b?)?",
  "(?:^|b).",
  "\\b[^c]",
  "(.)(?=x|a)",
  ".{17}",
];
const TAILS = [
  "abcx",
  "x{4}",
  "ab(?:cx|xc)c",
  "(?:abc|xxabc)",
  "a.?bcxxa",
  "abcd?xx",
  "[ab]{4}c*",
  "x[^b]xabbaab",
  "abca$",
];
const PIECES = ["abcx", "xxxx", "abc", "bb", "a", "x", "X", "c", "\\", "\n"];

describe("#10197 — windows behind a lead", () => {
  it("begin where few units fit", () => {
    expect(windowOf(`(^|[^\\\\])"\\\\\\/Date\\((-?[0-9]+)\\)`)).toMatchObject({ lead: 1, size: 9 });
    expect(windowOf(".{3}abcd")).toMatchObject({ lead: 3, size: 4 });
    expect(windowOf("abcd")).toMatchObject({ lead: 0, size: 4 });
    expect(windowOf(".{3}abc")).toBeUndefined();
    expect(windowOf(".*abcdef")).toBeUndefined();
  });

  it("find what Node finds", () => {
    const next = numbers(7);
    const literals = LEADS.flatMap((lead) =>
      TAILS.flatMap((tail) => ["", "i", "m"].map((flags) => ({ pattern: lead + tail, flags }))),
    );
    const patterns = nativeRegExpSearches(literals);
    expect(patterns.filter(({ direct }) => direct).length).toBeGreaterThan(200);
    let found = 0;
    for (const { pattern, flags, search } of patterns)
      for (let round = 0; round < 40; round++) {
        const text = Array.from({ length: next(16) }, () => PIECES[next(PIECES.length)]).join("");
        const start = next(4);
        const sticky = next(8) === 0;
        const expected = new RegExp(pattern, flags + (sticky ? "y" : "g"));
        expected.lastIndex = start;
        const match = expected.exec(text);
        if (match) found++;
        const answer = search("direct", { text, start, sticky });
        const place = `/${pattern}/${flags} from ${start}${sticky ? " only" : ""} in ${JSON.stringify(text)}`;
        expect([place, ...(typeof answer === "string" ? [answer] : answer.slice(0, 2))]).toEqual(
          match ? [place, match.index, match.index + match[0].length] : [place, "no match"],
        );
      }
    expect(found).toBeGreaterThan(1_000);
  });
});
