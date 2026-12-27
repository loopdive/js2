// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Native strings are immutable values, so the general concat helper may return
// the other operand when either side is empty. This is intentionally NOT an
// optimization for __str_concat_owned: that helper needs private backing before
// a later append can mutate in place.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const SOURCE = `
function join(left: string, right: string): string {
  return left + right;
}

export function run(seed: number): number {
  const value = "value-" + seed;
  const empty = value.substring(0, 0);
  const long = join(value.repeat(8), value.repeat(8));
  const left = join(empty, value);
  const right = join(value, empty);
  const ropeLeft = join(empty, long);
  const ropeRight = join(long, empty);
  return left.length + right.length + ropeLeft.length + ropeRight.length
    + left.charCodeAt(0) + right.charCodeAt(right.length - 1);
}

export function build(count: number): number {
  let value = "";
  for (let index = 0; index < count; index++) value += "ab";
  return value.length;
}
`;

describe("a concatenation with an empty string", () => {
  it.each([0, 7, 42, -3])("gives the other one, flat or a rope, in both orders: %d", async (seed) => {
    const { js2, node } = await bothAnswers(SOURCE, "run", [seed]);
    expect(js2).toBe(node);
  });

  it("starts a string that a loop builds", async () => {
    expect(await bothAnswers(SOURCE, "build", [1000])).toEqual({ js2: 2000, node: 2000 });
  });
});
