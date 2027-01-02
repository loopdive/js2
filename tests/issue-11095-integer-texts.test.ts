// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11095 — parseInt and the 0x, 0o and 0b forms of Number round once, to the nearest number, as in Node.
import { expect, it } from "vitest";
import { runOnIrPath } from "./helpers/ir-path-program.js";

const PREFIX: Record<number, string> = { 2: "0b", 8: "0O", 16: "0x" };
const KNOWN = [
  ..."|0|-0|+|-|0x|0X|0xg|0x1g|0b2|0b12|0o17|+0x10|-0x10| 0x1F |12px|z|1e3|0X0|0b0000".split("|"),
  "0x1000000000000081",
  "0x20000000000001",
  "0x3fffffffffffff",
  "0xFFFFFFFFFFFFFBFF",
  "0xFFFFFFFFFFFFFC00",
  "00000000000000000000000000000009007199254740993",
  `0x${"f".repeat(256)}`,
  `0x${"f".repeat(300)}`,
  "9".repeat(400),
];

/** Random texts, the same in every run, with the radix of `parseInt`. */
function randomTexts(count: number): [text: string, radix: number][] {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  return Array.from({ length: count }, (_, index) => {
    const radix = [2, 4, 8, 10, 16, 32][index % 6]!;
    const digits = Array.from({ length: 1 + random(index % 5 ? 70 : 340) }, () => random(radix).toString(radix));
    return [digits.join(""), radix];
  });
}

const CASES = [...KNOWN.flatMap((text) => [0, 10, 16, 32, 1].map((radix) => [text, radix])), ...randomTexts(600)];
const SOURCE = `
const PREFIX = ${JSON.stringify(PREFIX)};
for (const [text, radix] of ${JSON.stringify(CASES)}) {
  const whole = parseInt(text, radix);
  console.log(text.slice(0, 20) + " " + radix + " " + whole + " " + 1 / whole + " " + Number((PREFIX[radix] ?? "") + text));
}
`;

it("rounds the integer of a text once", { timeout: 300_000 }, async () => {
  const lines: string[] = [];
  new Function("console", SOURCE)({ log: (line: string) => lines.push(line) });
  const { printed, errors } = await runOnIrPath(SOURCE);
  expect(errors).toEqual([]);
  expect(printed.split("\n")).toEqual([...lines, ""]);
});
