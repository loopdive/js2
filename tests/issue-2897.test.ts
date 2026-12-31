// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2897: `arguments` as the target of an assignment. Only sloppy code may assign to it: the program is a script.
import { expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

const rows: [title: string, body: string, answer: string][] = [
  ["runs an assignment", "arguments = 1; return 1;", "1"],
  ["gives the assigned value", "return (arguments = 7);", "7"],
  ["reads the assigned value back", "arguments = 42; return arguments;", "42"],
  ["takes a string", 'arguments = "hello"; return arguments === "hello" ? 1 : 0;', "1"],
  ["leaves the parameter alone", "arguments = 99; return a;", "5"],
  ["maps an element to its parameter while nothing is assigned", "arguments[0] = 6; return a;", "6"],
];

it.each(rows)("%s", async (_title, body, answer) => {
  expect(String(new Function("a", body)(5))).toBe(answer);
  expect(await printedLines(`function fn(a) { ${body} } console.log(String(fn(5)));`)).toEqual([answer]);
});
