// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4206: a closure made inside `with` keeps the object, not a copy of its properties. A module is strict and has no
// `with`, so the bodies are sloppy functions of `Function`.
import { expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

async function expectAnswer(body: string, answer: number): Promise<void> {
  const source = `const run = Function(${JSON.stringify(body)});\nexport function test(): any { return run(); }`;
  expect(await bothAnswers(source, "test")).toEqual({ js2: answer, node: answer });
}

it.each<[title: string, body: string, answer: number]>([
  [
    "writes to the object, not to the outer variable",
    "var value = 1, o = { value: 2 }, f; with (o) { f = function () { value = 9; }; } f(); return o.value * 10 + value;",
    91,
  ],
  [
    "finds the closure's own variable first",
    "var o = { value: 2 }, f; with (o) { f = function () { var value = 9; return value; }; } return f() * 10 + o.value;",
    92,
  ],
])("%s", async (_title, body, answer) => expectAnswer(body, answer));

// #8896 gap: a closure inside `with` reads a name that only the object has.
it.fails.each<[title: string, body: string, answer: number]>([
  [
    "reads the object after the `with` has ended",
    "var o = { prop: 1 }, f; with (o) { f = function () { return prop; }; } o.prop = 8; return f();",
    8,
  ],
  [
    "looks through two objects from the inside out",
    "var outer = { a: 4 }, inner = { b: 2 }, f; with (outer) { with (inner) { f = function () { return a * 10 + b; }; } } return f();",
    42,
  ],
  [
    "reads the object in a callback of a built-in",
    'var seen = 0, o = { value: 7 }; with (o) { JSON.parse("0", function (k, v) { seen = value; return v; }); } return seen;',
    7,
  ],
])("%s", async (_title, body, answer) => expectAnswer(body, answer));
