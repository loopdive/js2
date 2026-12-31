// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8988 — a RegExp literal's pattern is a Wasm function of its own. It finds what the interpreter finds, the captures
// included, wherever the searched string lies in its data.
import { describe, expect, it } from "vitest";
import { compileRegExpLiteralTable } from "../src/regexp-compiler/literal-table.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";

/** Numbers below `bound`, the same in every run (mulberry32). */
function numbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % bound;
  };
}

const ATOMS =
  "a b c A ab abc . \\w \\W \\s \\S \\d [ab] [^a] [^\\w] [a-c\\d] [\\u00e0-\\u00ff\\s] \\u00e9 \\n \\b \\B ^ $".split(
    " ",
  );
const UNREPEATED = new Set(["\\b", "\\B", "^", "$"]);
const REPEATS = ["", "", "", "*", "+", "?", "*?", "+?", "??", "{2}", "{1,3}", "{0,2}?"];

function randomPattern(next: (bound: number) => number, depth: number): string {
  const pick = <T>(from: readonly T[]): T => from[next(from.length)]!;
  const term = (): string => {
    const nested = depth > 0 && next(3) === 0;
    const atom = nested ? `(${pick(["", "?:"])}${randomPattern(next, depth - 1)})` : pick(ATOMS);
    return UNREPEATED.has(atom) ? atom : atom + pick(REPEATS);
  };
  const sequence = (): string => Array.from({ length: 1 + next(4) }, term).join("");
  return Array.from({ length: 1 + Math.max(0, next(5) - 2) }, sequence).join("|");
}

describe("#8988 direct matchers", () => {
  it("writes absent and empty capture bounds into zeroed storage (#10664)", () => {
    const [matcher] = nativeRegExpSearches([{ pattern: "(a)?(b*)", flags: "" }]);
    expect(matcher!.direct).toBe(true);
    for (const engine of ["direct", "interpreter"] as const) {
      for (const text of ["", "b"]) {
        expect(matcher!.search(engine, { text })).toEqual([0, text.length, -1, -1, 0, text.length]);
      }
    }
  });

  it.each([1, 2, 3])("find what the interpreter finds, random patterns %i", (seed) => {
    const next = numbers(seed);
    const literals: { pattern: string; flags: string }[] = [];
    while (literals.length < 60) {
      const literal = { pattern: randomPattern(next, 3), flags: ["", "", "i", "m", "im", "s"][next(6)]! };
      if (compileRegExpLiteralTable([literal]).kind === "compiled") literals.push(literal);
    }
    const searched = nativeRegExpSearches(literals);
    expect(searched.filter(({ direct }) => direct).length).toBeGreaterThan(45);
    const subject = (length: number) => Array.from({ length }, () => "aabbccAB1 2_\n\u00e9x\u2028"[next(16)]).join("");
    for (let round = 0; round < 20; round++) {
      const text = subject(next(30) + 5);
      const search = { text, offset: next(3), behind: next(3), start: next(text.length) - 1, sticky: next(4) === 0 };
      for (const pattern of searched) {
        const expected = pattern.search("interpreter", search);
        // The interpreter counts every step and gives up sooner than the function.
        if (expected === "unreachable") continue;
        expect(
          pattern.search("direct", search),
          `/${pattern.pattern}/${pattern.flags} ${JSON.stringify(search)}`,
        ).toEqual(expected);
      }
    }
  });

  it("compile plain backreferences but keep unsupported assertions and long patterns in the VM", () => {
    const patterns = ["(a)\\1", "a(?=b)", "(?<!a)b", "a".repeat(500), "a+b"];
    const searched = nativeRegExpSearches(patterns.map((pattern) => ({ pattern, flags: "" })));
    expect(searched.map(({ direct }) => direct)).toEqual([true, false, false, false, true]);
    expect(searched[1]!.search("direct", { text: "aab" })).toEqual([1, 2]);
  });

  it("are one function for a pattern whose flags come in another order", () => {
    const literals = ["gi", "ig"].map((flags) => ({ pattern: "abc", flags }));
    expect(compileRegExpLiteralTable(literals)).toMatchObject({ rows: { length: 1 }, selectors: [0, 0] });
  });

  it("grow the backtrack stack", () => {
    const [pattern] = nativeRegExpSearches([{ pattern: "(?:.|x)*b", flags: "" }]);
    const text = "a".repeat(20_000) + "b" + "a".repeat(20_000);
    expect(pattern!.search("direct", { text })).toEqual([0, 20_001]);
  });

  it("give up on a pattern that goes back without end", () => {
    const [pattern] = nativeRegExpSearches([{ pattern: "(?:a|a)*$", flags: "" }]);
    expect(pattern!.search("direct", { text: "a".repeat(40) + "b", sticky: true })).toBe("unreachable");
  });

  it("give up as soon where a loop over one set does the work", () => {
    const [pattern] = nativeRegExpSearches([{ pattern: "^[^]*?[^]*?a*b", flags: "" }]);
    const started = performance.now();
    expect(pattern!.search("direct", { text: "a".repeat(20_000) })).toBe("unreachable");
    // Without the units as work this takes 13 s.
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("do not give up where the interpreter answers: giving a capture back is no work", () => {
    const pattern = `^(?:${"(".repeat(16)}z|zz${")".repeat(16)})*$`;
    const [searched] = nativeRegExpSearches([{ pattern, flags: "" }]);
    const text = "z".repeat(22) + "!".repeat(50_000);
    expect(searched!.search("interpreter", { text })).toBe("no match");
    expect(searched!.search("direct", { text })).toBe("no match");
  });

  it("find nothing from a start behind the end, however large", () => {
    const searched = nativeRegExpSearches(["x*", "^", "x+", "\\b"].map((pattern) => ({ pattern, flags: "m" })));
    for (const pattern of searched)
      for (const start of [4, 0x7fff_ffff])
        expect(pattern.search("direct", { text: "xabc", offset: 1, start })).toBe("no match");
  });
});
