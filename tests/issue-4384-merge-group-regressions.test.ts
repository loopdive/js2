// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#4384 merge-group regression coverage", () => {
  itAnswersAsNode([
    [
      "forwards remapped async-frame locals to nested declaration captures",
      `export async function test() {
  const expected = [0, 1, 2];
  async function* generateInput() { yield* expected; }
  const output = await Array.fromAsync(generateInput());
  return output.length === 3 && output[2] === 2 ? 42 : 0;
}`,
      { test: [] },
    ],
    [
      "keeps consumers of a rejected vector-capturing sibling on the same route",
      `const factory = function (): number {
  const values = [42];
  function wrapper(): number { return helper()[0]; }
  function helper(): number[] { return values; }
  const observed = helper;
  return wrapper();
};
export function test(): number { return factory(); }`,
      { test: [] },
    ],
  ]);
});

describe("#4384 a var with the name eval", () => {
  itCompletesAsNode({
    "calls the function stored in it": `var callCount = 0;
(function () {
  function f(n) {
    if (n === 0) { callCount += 1; return; }
    return eval(n - 1);
  }
  var eval = f;
  f(3);
}());
if (callCount !== 1) throw new Error("" + callCount);`,
  });
});
