// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11089 — JSON.parse says what is wrong with a text and where, in V8's words: packages read the position.
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const KNOWN = [
  ...'NaN|Infinity|undefined|[object Object]||nul|tru|-|01|1.|1e|1 2|{"a":1,}|{"a" 1}|{a:1}|[1,]|[1 2]|[,'.split("|"),
  '"\\u12',
  '"\\u12zz"',
  '"\\x"',
  '"a',
  '"a\nb"',
  '{\n  "a": 1,\r\n  "b": oops\n}',
  `{"first": "${"long ".repeat(20)}", "second": wrong, "third": "${"text ".repeat(20)}"}`,
];
const PARTS = [
  "{",
  "}",
  "[",
  "]",
  ",",
  ":",
  '"',
  '"a"',
  "1",
  "-",
  "0",
  ".",
  "e",
  "true",
  "fals",
  "\n",
  "\r\n",
  "\\",
  "é",
];

/** Texts of random parts that JSON.parse refuses, the same in every run. */
function faulty(count: number): string[] {
  const texts: string[] = [];
  let state = 7;
  const below = (limit: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 16) % limit;
  };
  while (texts.length < count) {
    const text = Array.from({ length: 1 + below(12) }, () => PARTS[below(PARTS.length)]).join("");
    try {
      JSON.parse(text);
    } catch {
      texts.push(text);
    }
  }
  return texts;
}

const SOURCE = `
const say = (parse) => {
  try { return JSON.stringify(parse()); } catch (error) { return (error instanceof SyntaxError) + " " + error.message; }
};
for (const text of ${JSON.stringify([...KNOWN, ...faulty(200)])}) console.log(JSON.stringify(say(() => JSON.parse(text))));
// A part of a longer text has positions of its own.
const around = "[[ {\\"a\\": tru} ]]";
console.log(say(() => JSON.parse(around.slice(3, 13))), say(() => JSON.parse(around.slice(3, 13), (key, value) => value)));
console.log(say(() => JSON.parse('{"a":[1,{"b":null}]} ', (key, value) => (value === 1 ? 2 : value))));
`;

it("JSON.parse names the fault and its position as V8 does", { timeout: 300_000 }, async () => {
  const lines: string[] = [];
  new Function("console", SOURCE)({ log: (...values: string[]) => lines.push(values.join(" ")) });
  const { printed, errors } = await runOnIrPath(SOURCE);
  expect(errors).toEqual([]);
  expect(printed.split("\n")).toEqual([...lines, ""]);
});
