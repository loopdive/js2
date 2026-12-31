// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9888) Programs that name which of their arrays are proven ones, and answer as in Node on both backends.
import { describe, expect, it } from "vitest";
import { checkArrays } from "./array-claims.js";
import { engineAnswerOf, POINT, run } from "./sealed-programs.js";

export const TARGETS = ["standalone", "linear"] as const;

export const SHOW = `${POINT}
function show(v) { return v === null ? "null" : typeof v === "object" ? "object" : v === 0 && 1 / v < 0 ? "-0" : typeof v + v; }
function all(a) { var s = a.length + ":"; for (var i = 0; i <= a.length; i++) s += show(a[i]) + ","; return s; }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var p = new P(1, 2);
`;

/** The body of `result`, and the texts of exactly the arrays in it that are proven ones. */
export type Program = readonly [name: string, body: string, proven: readonly string[]];

export function describeArrays(title: string, programs: readonly Program[]): void {
  describe(title, { timeout: 120_000 }, () => {
    it.each(programs)("%s", async (_name, body, proven) => {
      const source = `${SHOW} function test() { return p.who() + (() => { ${body} })(); }`;
      const { makers, wrong } = checkArrays(`${source}\ntest();`);
      expect({ wrong, makers: [...makers].sort() }).toEqual({ wrong: [], makers: [...proven].sort() });
      for (const target of TARGETS) expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
    });
  });
}
