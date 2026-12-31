// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";

const literals = (expressions: RegExp[]) => expressions.map(({ source: pattern, flags }) => ({ pattern, flags }));

describe("#9955 Unicode character runs in a direct matcher", () => {
  it("finds the same captures as Node and the VM, even beside broken UTF-16 and sliced delimiters", () => {
    const patterns = nativeRegExpSearches(literals([/\{\{([^{}]+)\}\}/gu, /"([^"]*)"/u, /x([^,]+),y([^;]*);/u]));
    for (const expression of patterns) {
      expect(expression.direct, expression.pattern).toBe(true);
      for (const fill of ["", "a", "🌍", "\ud800", "\udfff", "a\ud800b\udfff", "A😀🚀€", '{}"', "🌍".repeat(200)]) {
        const subject = "👋{{" + fill + '}} "' + fill + '" x' + fill + ",y" + fill + ";";
        for (const [offset, behind] of [
          [0, 0],
          [1, 1],
          [3, 2],
          [4, 4],
        ] as const) {
          const sliced = subject.slice(offset, subject.length - behind);
          for (const sticky of [true, false]) {
            const re = new RegExp(expression.pattern, sticky ? "duy" : "dug");
            const indices = re.exec(sliced)?.indices;
            const expected = indices ? indices.flatMap((span) => span ?? [-1, -1]) : "no match";
            const query = { text: subject, offset, behind, sticky };
            expect(expression.search("interpreter", query)).toEqual(expected);
            expect(expression.search("direct", query)).toEqual(expected);
          }
        }
      }
    }
  });

  it("starts a sticky capture after a pair and retries later candidates without leaking captures", () => {
    const [pattern] = nativeRegExpSearches(literals([/x([^,]+),/u]));
    expect(pattern!.direct).toBe(true);
    for (const engine of ["direct", "interpreter"] as const) {
      expect(pattern!.search(engine, { text: "👋x😀,", start: 2, sticky: true })).toEqual([2, 6, 3, 5]);
      expect(pattern!.search(engine, { text: "👋x,x😀,", start: 2, sticky: true })).toBe("no match");
      expect(pattern!.search(engine, { text: "👋x,x😀,", start: 2 })).toEqual([4, 8, 5, 7]);
    }
  });

  it("keeps cases where a code point boundary could be observed on the interpreter", () => {
    const patterns = nativeRegExpSearches(
      literals([
        /x([^😀]+),/u, // astral exclusion
        /x([^\ud800]+),/u, // a lone surrogate is different
        /x([^,]{2}),/u, // two points, not necessarily two units
        /x([^,]+?),/u, // lazy
        /x([^,]+)a/u, // overlapping exit
        /x([^,])+,+/u, // a capture at every step
        /x[^,]+$/u, // no proven consuming exit
        /[^,]+,/u, // may start on a surrogate
      ]),
    );
    for (const pattern of patterns) expect(pattern.direct, pattern.pattern).toBe(false);
  });
});
