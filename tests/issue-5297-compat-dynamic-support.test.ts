// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#5297 compatibility-lane dynamic support symbolization", () => {
  itAnswersAsNode([
    [
      "any number",
      `let a: any = 1;

export function test(): number {
  return (a as number) + 1;
}`,
      { test: [] },
    ],
    [
      "any string",
      `let a: any = "x";

export function test(): number {
  return (a as string).length;
}`,
      { test: [] },
    ],
  ]);
});
