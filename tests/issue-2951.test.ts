// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2951: a generator yields its values, and gives its return value once with `done: true`.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const VALUES = "function* g() { yield 1; yield 2; return 3; }";
const COUNTER = "function* counter(n: number) { for (let i = 0; i < n; i++) yield i; return n; }";

const rows: [title: string, source: string, answer: string][] = [
  ["a spread leaves the return value out", `${VALUES} const answer = [...g()];`, "[1,2]"],
  [
    "the last step has the return value",
    `${VALUES} const steps = g(); const answer = [steps.next(), steps.next(), steps.next(), steps.next()];`,
    '[{"value":1,"done":false},{"value":2,"done":false},{"value":3,"done":true},{"done":true}]',
  ],
  ["a loop yields each round", `${COUNTER} const answer = [...counter(5)];`, "[0,1,2,3,4]"],
  [
    "a loop's generator ends with its return value",
    `${COUNTER} const steps = counter(2); steps.next(); steps.next(); const answer = steps.next();`,
    '{"value":2,"done":true}',
  ],
];

it.each(rows)("%s", async (_title, source, answer) => {
  const program = `${source} export function test(): string { return JSON.stringify(answer); }`;
  expect(await bothAnswers(program, "test")).toEqual({ js2: answer, node: answer });
});
