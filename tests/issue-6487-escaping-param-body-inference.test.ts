// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6487: a function that is only calculated with where the file calls it, but is also a value: an unseen caller may
// give it a text.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const DOUBLE = "function f(v) { return v * 2; }";

describe("#6487 a function that calculates with its parameter and has unseen callers", () => {
  itAnswersAsNode([
    [
      "a text through an alias",
      {
        "main.js": `function verify(name, value) {
  if (value * 2 === 4) { return "numeric"; }
  return name + ":" + value;
}
export const alias = verify;
export function test() {
  const fn = alias;
  return fn("foo", "abcd");
}`,
      },
      { test: [] },
    ],
    [
      "an exported alias",
      { "main.js": `${DOUBLE}\nexport const g = f;\nexport function test() { return g("3") + g(true); }` },
      { test: [], g: ["4"] },
    ],
    ["an export of the function itself", { "main.js": `${DOUBLE}\nexport { f };` }, { f: ["5"] }],
  ]);
});
