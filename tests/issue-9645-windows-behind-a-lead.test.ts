// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9645 — a search skips places also where a pattern begins with units that any text is full of, as in `(^|[^\\])"...`.
import { describe, expect, it } from "vitest";
import { compileRegExpLiteralTable } from "../src/regexp-compiler/literal-table.js";
import { directPatternSteps, searchWindow } from "../src/runtime/wasmgc/values/regexp-direct/program-flow.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";

const window = (pattern: string) => {
  const table = compileRegExpLiteralTable([{ pattern, flags: "" }]);
  if (table.kind !== "compiled") throw new Error(`/${pattern}/ is not compiled`);
  return searchWindow(directPatternSteps(table.rows[0]!.program)!);
};

describe("#9645 windows behind the lead of a pattern", () => {
  it("rules out as many places as the window is longer than the lead", () => {
    expect(window('(^|[^\\\\])"@Date\\(')).toMatchObject({ size: 7, stride: 6 });
    expect(window("..@#%&")).toMatchObject({ size: 6, stride: 4 });
    expect(window("12-34")).toMatchObject({ size: 5, stride: 5 });
    // Too short behind the lead, and a lead that is too long.
    expect(window(".@#%")).toBeUndefined();
    expect(window(".....@#%&")).toBeUndefined();
  });

  it("finds what the interpreter finds, wherever the match lies", () => {
    const patterns = ["(^|[^x])@#%&", ".@#%&!", "..?@#%&", "(?:a|bc|)@#%&", "[^@]{1,3}@#%&", ".@@@@", "(^|.)(@#|#@)%&"];
    const searched = nativeRegExpSearches(patterns.map((pattern) => ({ pattern, flags: "" })));
    const matches = ["@#%&", "a@#%&!", "bc@#%&", "x@@@@", "@#@%&", "@#%", "@@@@@"];
    let found = 0;
    for (const { search, pattern } of searched)
      for (const match of matches)
        for (let before = 0; before < 14; before++)
          for (const sticky of [false, true]) {
            const text = "@#" + "xaxb".repeat(4).slice(0, before) + match + "ab&";
            for (const start of [0, 2, before]) {
              const options = { text, offset: 2, behind: 2, start, sticky };
              const expected = search("interpreter", options);
              expect(search("direct", options), `/${pattern}/ ${JSON.stringify(options)}`).toEqual(expected);
              if (Array.isArray(expected)) found++;
            }
          }
    expect(found).toBeGreaterThan(500);
  });
});
