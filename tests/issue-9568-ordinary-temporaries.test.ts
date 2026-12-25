// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9568) The programs of #9205, and some more, where no constructor gets a struct because nearly all accesses are of
// other objects (#9445). On linear memory their ordinary objects are given back all the same.
import { describe, expect, it } from "vitest";
import { answers, type Case, engineAnswer, KEPT, PASSING, program } from "./helpers/temporary-objects.js";

/** `Object.keys` keeps `Other` from having a struct. The reads are more than four times all other ones in the cases. */
const reads = (cases: number): string => `function Other() { this.x = 1; } var one = new Other(); Object.keys(one);
function reads() { ${"one.x + one.x + one.x + one.x + one.x; ".repeat(12 * cases)} }`;

/** The program with a number behind every name that it declares, and behind the properties with such a name. */
function numbered(code: string, index: number): string {
  const source = program(code).replace("export ", "");
  const names = [...source.matchAll(/\b(?:function|var) (\w+)/g)].map(([, name]) => name);
  return source.replace(new RegExp(`\\b(?:${[...new Set(names)].join("|")})\\b`, "g"), `$&_${index}`);
}

/** One program, which is quicker to compile. Its calls run the cases in turn, again and again. */
const inOne = (cases: readonly Case[]): string => `${reads(cases.length)}
${cases.map(([, code], index) => numbered(code, index)).join("\n")}
var turn = 0;
export function run() {
  switch (turn++ % ${cases.length}) { ${cases.map((_, index) => `case ${index}: return run_${index}();`).join(" ")} }
}`;

const MORE: readonly Case[] = [
  [
    "more fields than the block holds",
    `function wide(n) { var d = new D(n, 1); d.c = 2; d.e = 3; d.f = 4; d.g = 5; d.h = 6; d.i = 7; d.j = n;
     return n ? wide(n - 1) + d.i + d.j : d.b; } function test() { return wide(9) + wide(5); }`,
  ],
  [
    "properties in a table",
    `function table(n) { var d = new D(n, 1); d.p1 = d.p2 = d.p3 = d.p4 = d.p5 = d.p6 = d.p7 = d.p8 = d.p9 = d.p10 = n;
     return n ? table(n - 1) + d.p10 : d.p3 + d.b; } function test() { return table(4) + sum(new D(1, 2)) + table(3); }`,
  ],
  [
    "a constructor that gives another object",
    `var shared = new D(5, 6); function E(n) { this.a = n; this.b = 1; if (n % 2) return shared; }
     function step(n) { var e = new E(n); return sum(e) + (n ? step(n - 1) : 0); }
     function test() { return step(6) + sum(new D(1, 2)) + sum(shared); }`,
  ],
  [
    "made on one of two ways",
    `function step(n) { if (n % 3) { var d = new D(n, 1); d.a += step(n - 1); return sum(d); } return n ? step(n - 1) : 1; }
     function test() { return step(8) % 9973; }`,
  ],
  [
    "a function that ends with an exception",
    `function step(n) { var d = new D(n, 1); if (n === 0) throw sum(d); step(n - 1); return sum(d); }
     function test() { var s = 0; try { step(5); } catch (e) { s = e; } return s + sum(new D(1, 2)); }`,
  ],
];

describe("#9568 ordinary objects that nothing keeps", { timeout: 120_000 }, () => {
  it.each([
    ["given back", PASSING, true],
    ["kept", KEPT, false],
    ["given back where they can be", MORE, true],
  ])("answers as an engine does with objects that are %s", async (_, cases, isAnyGivenBack) => {
    const { answers: found, reuses } = await answers(inOne(cases), 2 * cases.length);
    const wanted = cases.map(([name, code]) => [name, engineAnswer(program(code))]);
    expect([...found.keys()].map((run) => [cases[run % cases.length]![0], found[run]])).toEqual([...wanted, ...wanted]);
    expect(reuses).toBe(isAnyGivenBack);
  });

  it("reuses the memory of calls that have ended", async () => {
    const walk: Case = [
      "a recursion with an object in each call",
      `function walk(n) { var d = new D(n, 1); if (n > 0) { d.b += walk(n - 1); d.b += walk(n - 1); } return d.b; }
       function test() { return walk(20); }`,
    ];
    const { answers: found, megabytes } = await answers(inOne([walk]));
    const answer = engineAnswer(program(walk[1]));
    expect(found).toEqual([answer, answer]);
    expect(megabytes).toBeLessThan(2);
  });
});
