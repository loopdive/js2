// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4645 member-dispatch chains stay linear in the number of colliding shapes", () => {
  itAnswersAsNode([
    [
      "does not double the emitted binary per shape-stamped arm",
      `const o0 = { year: 0, f0a: 0, f0b: 0 };
const o1 = { year: 1, f1a: 1, f1b: 1 };
const o2 = { year: 2, f2a: 2, f2b: 2 };
const o3 = { year: 3, f3a: 3, f3b: 3 };
const all = [o0, o1, o2, o3];
let acc = 0;
for (const o of all) { acc += o.year; o.year = acc; }
export function main() { return acc; }`,
      { main: [] },
    ],
    [
      "does not double the emitted binary per shape-stamped arm (2)",
      `const o0 = { year: 0, f0a: 0, f0b: 0 };
const o1 = { year: 1, f1a: 1, f1b: 1 };
const o2 = { year: 2, f2a: 2, f2b: 2 };
const o3 = { year: 3, f3a: 3, f3b: 3 };
const o4 = { year: 4, f4a: 4, f4b: 4 };
const o5 = { year: 5, f5a: 5, f5b: 5 };
const o6 = { year: 6, f6a: 6, f6b: 6 };
const o7 = { year: 7, f7a: 7, f7b: 7 };
const all = [o0, o1, o2, o3, o4, o5, o6, o7];
let acc = 0;
for (const o of all) { acc += o.year; o.year = acc; }
export function main() { return acc; }`,
      { main: [] },
    ],
  ]);
});
