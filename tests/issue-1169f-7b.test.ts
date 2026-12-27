// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1169f: generators that yield other values than numbers, nothing, or what another generator yields. What a
// generator returns is no part of what it yields.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const rows: [title: string, generators: string, yields: string][] = [
  [
    "booleans",
    "function* gen(): Generator<boolean> { yield true; yield false; yield true; return false; }",
    "true false true",
  ],
  ["strings", 'function* gen(): Generator<string> { yield "alpha"; yield "beta"; return "end"; }', "alpha beta"],
  ["nothing", "function* gen(): Generator<undefined> { yield; yield; return; }", "undefined undefined"],
  [
    "another generator",
    `function* inner(): Generator<number> { yield 1; yield 2; yield 3; return 0; }
    function* gen(): Generator<number> { yield 0; yield* inner(); yield 99; return -1; }`,
    "0 1 2 3 99",
  ],
  [
    "numbers and booleans",
    "function* gen(): Generator<number | boolean> { yield 42; yield true; yield 7; yield false; return 0; }",
    "42 true 7 false",
  ],
];

it.each(rows)("yields %s", async (_title, generators, yields) => {
  const source = `${generators}
    export function test(): string {
      const values: string[] = [];
      for (const value of gen()) values.push(String(value));
      return values.join(" ");
    }`;
  expect(await bothAnswers(source, "test")).toEqual({ js2: yields, node: yields });
});
