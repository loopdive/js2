// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10285: a search that starts at -0 answers 0, in every method that takes the index to start from. */
import { describe, expect, it } from "vitest";
import { describeArrays, SHOW, TARGETS, type Program } from "./helpers/array-programs.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const PROVEN: readonly Program[] = [
  [
    "numbers",
    "const a = [7, 8]; a.push(7); const from = p.x > 5 ? 1 : -0; return show(a.indexOf(7, -0)) + show(a.indexOf(7, from)) + show(a.indexOf(7, -0.5)) + show(a.includes(7, -0)) + all(a.slice(-0));",
    ["[7, 8]", "a.slice(-0)"],
  ],
  [
    "any values",
    "const a = [true, 'x']; a.push(null); return show(a.indexOf(true, -0)) + show(a.indexOf(true, -0.5)) + show(a.includes(true, -0));",
    ["[true, 'x']"],
  ],
];

describeArrays("#10285: proven arrays", PROVEN);

/** Receivers whose place 0 is the only one with the `wanted` value. */
const RECEIVERS: Readonly<Record<string, readonly [receiver: string, wanted: string]>> = {
  "a literal": ["[true]", "true"],
  "an array of unknown kind": ["JSON.parse('[4, 5]')", "4"],
  "an array with a hole": ["[4, , 5]", "4"],
  "an array-like object": [
    "{ 0: 4, length: 2, indexOf: [].indexOf, lastIndexOf: [].lastIndexOf, includes: [].includes }",
    "4",
  ],
  "a typed array": ["new Float64Array([4, 5])", "4"],
  "a typed array of integers": ["new Uint8Array([4, 5])", "4"],
  "a typed array of BigInts": ["new BigInt64Array([4n, 5n])", "4n"],
  "a text": ["'ab'", "'a'"],
};

describe("#10285: every receiver", { timeout: 120_000 }, () => {
  it.each(Object.entries(RECEIVERS))("%s", async (_name, [receiver, wanted]) => {
    const calls = ["-0", "-0.5", "from"].flatMap((from) =>
      ["indexOf", "lastIndexOf", "includes"].map((method) => `show(r.${method}(${wanted}, ${from}))`),
    );
    const source = `${SHOW} function test() { const r = ${receiver}; const from = p.x > 5 ? 1 : -0; return [${calls}].join(); }`;
    for (const target of TARGETS) expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });
});
