// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9961: a function expression as an element of a proven array is stored as its function value. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";

const PROGRAMS: readonly [name: string, body: string][] = [
  ["a loop over it", "let v = 3; for (const f of [(x) => x + 1, function (x) { return x * 2; }]) v = f(v); return v;"],
  ["`map`", "const fs = [(x) => x + 1, ((x) => x * 2)]; const all = fs.map((f) => f(5)); return all[0] + all[1];"],
  ["an index", "const fs = [(x) => x + 1, p, 2]; const f = fs[0]; return f(4) + fs.length + (fs[1] === p);"],
  [
    "a constant",
    "const g = (x) => x + 1; const fs = [g]; fs.push((x) => x * 2); const f = fs[0], h = fs[1]; return f(1) + h(4) + (f === g);",
  ],
  [
    "a pair",
    "let s = ''; for (const pair of [['a', (x) => x + 1], ['b', () => 7]]) { const f = pair[1]; s += pair[0] + f(1); } return s;",
  ],
  ["a copy", "let v = 3; for (const f of [(x) => x + 1].map((f) => f)) v = f(v); return v;"],
];

describe("#9961 functions in proven arrays", () => {
  it.each(PROGRAMS)("%s", async (_name, body) => {
    const source = `${POINT} var p = new P(1, 2); function test() { return p.who() + (() => { ${body} })(); }`;
    const { makers, wrong } = checkArrays(`${source}\ntest();`);
    expect(wrong).toEqual([]);
    expect(makers.length).toBeGreaterThan(0);
    for (const target of ["standalone", "linear"])
      expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });
});
